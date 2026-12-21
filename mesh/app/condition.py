"""Condition a TRELLIS surface for STL export and flag unresolved defects.

Modelled on ~/projects/CFDPlayground/app/condition, which is measured against
real TRELLIS2 hulls. The findings that shape this module, all from that work:

* The defect is non-manifold **structure**, not holes. Both real TRELLIS2 hulls
  arrive with 81 edges shared by four faces and 0-3 open edges, so a hole filler
  has nothing to close and hole-filling-first is the wrong instinct.
* Repair runs **per body**, before any join. A defect belongs to one body, and
  repairing several as one mesh hides which was broken and lets a good part pay
  for a bad one.
* `orient` is the rung that fixes inward-facing bodies **without moving a
  vertex**, where reconstruction "fixes" an 11,820-face appendage by resampling
  it to 219,040 faces.
* Every rung is graded, not trusted. A rung that returns a different number of
  bodies than it was given has not repaired the body; good rungs move volume by
  well under 0.5%.

This is deliberately a subset: the rungs that matter for TRELLIS output, with the
same acceptance rules. The heavier rungs (pymeshlab `repair_nonmanifold`,
ManifoldPlus) are not vendored here — when the ladder cannot reach a clean result
it says so in the report rather than pretending.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import time
from contextvars import ContextVar
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path

import numpy as np
import trimesh
from rtree.exceptions import RTreeError
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from .fidelity import MAX_PAIRS, Refusal, check_surface, check_time

PACKAGE_ROOT = Path(__file__).resolve().parents[1]
"""Directory containing the `app` package.

The mender child is launched as `python -m app.mend_child`, which resolves
against the child's working directory. Passing this explicitly means the ladder
works whatever the caller's cwd is, rather than only when it happens to match the
container's WORKDIR."""

# CFDPlayground pins trimesh exactly because its handling of the winding flip
# from a negative-determinant transform is undocumented and was measured, not
# assumed. Keep the pin in requirements.txt aligned with that.

MEND_MEMORY_BYTES = 4 * 2**30
"""RLIMIT_DATA for the mend child.

Must leave room for the PARENT inside the same cgroup. This was 8 GiB against a
12 GiB pod limit on the reasoning that the child would hit its own ceiling first
and report a refusal — which was wrong: the parent simultaneously holds the whole
mesh plus a copy of every body, so parent + child exceeded the limit and the
kubelet OOM-killed the service mid-job (exit 137, observed 2026-09-18).

4 GiB is still ~4x the largest op CFDPlayground measured on a TRELLIS hull (902 MB
data / 316 MB resident) and leaves ~8 GiB for the parent. The invariant to keep:

    pod memory limit  >  MEND_MEMORY_BYTES + parent peak

Parent peak measured 2026-09-18 on the 188,285-face / 186-body cable-guide
reconstruction: 2.32 GiB resident. So 4 + 2.32 = 6.3 GiB against a 12 GiB limit.
The previous 8 GiB child left only ~1.7 GiB of slack, which a larger single body
consumed.

A child that hits this limit dies with MemoryError, which `_mend` reports as a
failed rung — the whole point is that one body failing is survivable and an
OOM-killed service is not."""

MEND_TIMEOUT_S = 300
_PROPOSAL_FAILURES = (ValueError, RuntimeError, ArithmeticError, OSError, MemoryError, RTreeError, subprocess.SubprocessError)
_repair_deadline = ContextVar("repair_deadline", default=None)
VOLUME_DRIFT_TOLERANCE_PCT = 0.5

VOLUME_COLLAPSE_PCT = 25.0
"""How much volume an OPEN body may lose to the mender before it is refused.

Asymmetric on purpose. Closing a hole should ADD enclosed volume, or leave it
about the same — a 20mm box missing one face reports 3/4 of its true volume and
correctly gains 33% when capped. Losing volume means the opposite happened: the
mender collapsed the shell instead of capping it.

Measured on the live cluster 2026-09-18, with no such guard: a TRELLIS cable
guide came back with bodies at -91.4%, -90.7%, -88.4% and -95.0% of the volume
they were given, every one marked "applied". That is the same failure
CFDPlayground recorded for ManifoldPlus (-43.4%, -99.8%, -100.0%) — a watertight,
winding-consistent, positive-volume mesh of the wrong object."""

MAX_FACE_GROWTH = 4.0
"""Face-count ceiling for a repair, as a multiple of the input.

A rung that repairs a surface keeps roughly the face count it was given;
CFDPlayground measured a 462,104-face hull returning at 461,348. One that
resamples does not — they measured 3,320 faces becoming 144,786. Growth past this
means the body was rebuilt rather than mended, so the original is kept."""
"""Every measured *good* rung result landed within 0.5% of the volume it was
given; ManifoldPlus-style reconstruction leaked to -43%, -99.8% and -100%."""

MIN_BODY_VOLUME_FRACTION = 1e-4
"""One of several checks for a small, disjoint, closed speck."""

MAX_REPAIR_BODIES = 24
"""Ceiling on individually-repaired bodies.

The mender runs one forked process per body, so this is a wall-clock guard, not a
quality one. A well-formed reconstruction has a handful of bodies; if hundreds
survive triage something upstream is wrong (see the merge_vertices note in
`load_mesh`) and spawning hundreds of processes would turn a slow job into a
stuck one. Above the limit we retain the full input."""


@dataclass
class Rung:
    name: str
    result: str  # "passed" | "applied" | "not_needed" | "refused" | "failed"
    detail: str = ""

    def as_dict(self) -> dict:
        out = {"name": self.name, "result": self.result}
        if self.detail:
            out["detail"] = self.detail
        return out


@dataclass
class ConditionReport:
    watertight: bool = False
    bodies_in: int = 0
    bodies_out: int = 0
    faces_in: int = 0
    faces_out: int = 0
    volume_drift_pct: float | None = None
    scale_factor: float | None = None
    dropped_bodies: int = 0
    rungs: list[Rung] = field(default_factory=list)
    refused: str | None = None
    # Coherence of the reconstruction itself, as distinct from its defects.
    largest_body_volume_pct: float | None = None
    bodies_for_80pct_volume: int | None = None
    diagnosis: str | None = None
    quality: dict | None = None

    def as_dict(self) -> dict:
        return {
            "quality": self.quality,
            "watertight": self.watertight,
            "bodies_in": self.bodies_in,
            "bodies_out": self.bodies_out,
            "faces_in": self.faces_in,
            "faces_out": self.faces_out,
            "volume_drift_pct": self.volume_drift_pct,
            "scale_factor": self.scale_factor,
            "dropped_bodies": self.dropped_bodies,
            "rungs": [r.as_dict() for r in self.rungs],
            "refused": self.refused,
            "largest_body_volume_pct": self.largest_body_volume_pct,
            "bodies_for_80pct_volume": self.bodies_for_80pct_volume,
            "diagnosis": self.diagnosis,
        }


def load_mesh(path: Path | BytesIO) -> trimesh.Trimesh:
    """Load a GLB (or any trimesh-readable file) as one concatenated mesh.

    TRELLIS returns a textured GLB, which trimesh reads as a Scene. Printing wants
    geometry only, so the scene graph is flattened and materials discarded.
    """
    loaded = (trimesh.load(path, file_type="stl", process=False) if isinstance(path, BytesIO)
              else trimesh.load(str(path), process=False))
    if isinstance(loaded, trimesh.Scene):
        if len(loaded.geometry) == 0:
            raise ValueError("The reconstructed file contains no geometry.")
        # to_geometry applies each node's transform before concatenating.
        mesh = loaded.to_geometry() if hasattr(loaded, "to_geometry") else trimesh.util.concatenate(
            [g for g in loaded.dump()]
        )
    else:
        mesh = loaded
    if not isinstance(mesh, trimesh.Trimesh):
        raise ValueError(f"Expected a triangle mesh, got {type(mesh).__name__}.")
    if len(mesh.faces) == 0:
        raise ValueError("The reconstructed mesh has no faces.")

    # Weld coincident vertices. This is NOT cosmetic: a GLB stores a separate
    # vertex per face corner so each can carry its own UV and normal, and loading
    # with process=False preserves that. Faces that visibly share an edge are then
    # topologically disconnected, so `split` sees one body per face and nothing is
    # ever watertight.
    #
    # Measured on the live cluster 2026-09-18, before this call: a 187,369-face
    # TRELLIS reconstruction split into 13,208 bodies and the ladder could not
    # make any of them watertight. A 12-face cube reproduces it exactly — 12
    # faces, 12 bodies, not watertight; after merging, 1 body, watertight.
    #
    # merge_tex/merge_norm are REQUIRED, not tuning. Without them trimesh refuses
    # to weld vertices that share a position but differ in UV or normal, and a
    # textured GLB has a seam at every UV island — so `split` reports each side of
    # every seam as a separate body.
    #
    # Measured 2026-09-19 on the same TRELLIS cable guide: plain merge_vertices()
    # left 544,764 vertices and reported 249 components; with these flags it is
    # 94,131 vertices and **1 component**. The mesh was never fragmented. Every
    # earlier fragmentation measurement in this file's history was counting UV
    # seams.
    mesh.merge_vertices(merge_tex=True, merge_norm=True)
    return mesh


CANDIDATE_BODIES = 64
"""Maximum number of components to materialise for repair.

`trimesh.split()` builds a full Trimesh per component — arrays, caches, and a
`fill_holes()` call each. Measured 2026-09-18 on a 189,793-face TRELLIS owl with
2,027 components, that took the parent from 0.24 GiB to **15.60 GiB** resident and
OOM-killed the service before any mender ran.

Label components first. If they cannot all be examined within budget,
return the full surface without trying a partial repair."""


def component_labels(mesh: trimesh.Trimesh) -> tuple[np.ndarray, int]:
    """Label each face with its connected component, without building meshes.

    Face adjacency plus scipy's connected_components: two integer arrays instead
    of thousands of Trimesh objects.
    """
    faces = len(mesh.faces)
    adjacency = mesh.face_adjacency
    if len(adjacency) == 0:
        return np.arange(faces), faces
    graph = coo_matrix(
        (np.ones(len(adjacency)), (adjacency[:, 0], adjacency[:, 1])),
        shape=(faces, faces),
    )
    count, labels = connected_components(graph, directed=False)
    return labels, count


def count_components(mesh: trimesh.Trimesh) -> int:
    """Number of connected components, WITHOUT materialising them.

    Always use this instead of `len(mesh.split(...))`. Splitting builds a Trimesh
    per component and took the parent to 15.6 GiB on a 2,027-component mesh; this
    is a bincount over face labels.
    """
    return int(component_labels(mesh)[1])


def significant_bodies(mesh: trimesh.Trimesh) -> tuple[list[trimesh.Trimesh], int]:
    """Select candidates without implicitly closing any holes.

    The caller screens the full input against the joined result, including
    any omitted faces. A work cap never grants permission to delete patches.
    """
    labels, count = component_labels(mesh)
    if count <= 1:
        return [mesh.copy()], 0
    if count > CANDIDATE_BODIES:
        raise Refusal(f"{count} surface groups exceed the {CANDIDATE_BODIES}-group inspection limit")
    groups = [np.flatnonzero(labels == label) for label in range(count)]
    candidates = list(mesh.submesh(groups, only_watertight=False, append=False, repair=False))
    largest = max(candidates, key=lambda body: body.area)
    keep, omitted = [], []
    # The standalone closed-model selector may identify isolated specks.
    # Publication preserves closed assemblies verbatim and never removes a
    # positive-volume part to repair an open sibling.
    closed = mesh.is_watertight and mesh.is_winding_consistent
    for body in candidates:
        # Zero-volume, exactly coincident opposite pairs sometimes share
        # vertices with real faces. Never discard an arbitrary open patch.
        duplicate = (len(body.faces) == 2 and len(body.vertices) == 3
                     and body.is_watertight and body.is_winding_consistent)
        speck = (closed and largest.is_volume and body.is_volume
                 and body.volume < largest.volume * MIN_BODY_VOLUME_FRACTION
                 and all(np.any((body.bounds[1] < other.bounds[0]) | (body.bounds[0] > other.bounds[1]))
                         for other in candidates if other is not body))
        if (body is not largest and (duplicate or speck)
                and max(body.extents) <= 0.01 * max(largest.extents) * (1 + 1e-9)):
            omitted.append(body)
        else:
            keep.append(body)
    if sum(body.area for body in omitted) > 0.001 * largest.area:
        return candidates, 0
    return keep, len(omitted)


def rung_orient(body: trimesh.Trimesh) -> tuple[trimesh.Trimesh, Rung]:
    """Rung 1 — consistent winding, and flip a closed body of negative volume.

    In process, exact, and moves no vertex. This is the only rung that repairs a
    mesh whose sole defect is winding, and it is the right rung for TRELLIS's
    inward-facing appendage bodies.
    """
    before_volume = float(body.volume)
    oriented = body.copy()
    oriented.fix_normals()

    flipped = False
    if oriented.is_watertight and float(oriented.volume) < 0:
        oriented.invert()
        flipped = True

    changed = flipped or not np.array_equal(oriented.faces, body.faces)
    if not changed:
        return body, Rung("orient", "not_needed")

    detail = "re-wound faces"
    if flipped:
        detail += "; flipped a negative-volume closed body"
    if body.is_watertight and body.is_winding_consistent:
        detail += f" (volume {before_volume:.6g} -> {float(oriented.volume):.6g})"
    return oriented, Rung("orient", "applied", detail)


def _mend(body: trimesh.Trimesh) -> tuple[trimesh.Trimesh | None, str]:
    """Run the GPL mender in a child process. Returns (mesh, detail)."""
    with tempfile.TemporaryDirectory(prefix="stlhub-mend-") as tmp:
        in_ply = Path(tmp) / "in.ply"
        out_ply = Path(tmp) / "out.ply"
        body.export(str(in_ply))

        deadline = _repair_deadline.get()
        timeout = MEND_TIMEOUT_S if deadline is None else min(MEND_TIMEOUT_S, deadline - time.monotonic())
        if timeout <= 0:
            raise Refusal("automatic repair exceeded its time budget")
        proc = subprocess.run(
            [
                sys.executable,
                "-m",
                "app.mend_child",
                str(in_ply),
                str(out_ply),
                str(MEND_MEMORY_BYTES),
            ],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
            cwd=PACKAGE_ROOT,
        )

        if proc.returncode != 0 or not out_ply.exists():
            reason = (proc.stderr or "").strip().splitlines()
            return None, reason[-1] if reason else f"mender exited {proc.returncode}"

        mended = trimesh.load(str(out_ply), process=False, force="mesh")
        try:
            counts = json.loads(proc.stdout or "{}")
            detail = f"{counts.get('faces_in')} -> {counts.get('faces_out')} faces"
        except json.JSONDecodeError:
            detail = f"{len(body.faces)} -> {len(mended.faces)} faces"
        return mended, detail


def rung_mend(body: trimesh.Trimesh) -> tuple[trimesh.Trimesh, Rung]:
    """Rung 2 — MeshFix repairs the surface it was given rather than resampling it.

    Graded by the two acceptance rules that matter here: one body out for one body
    in, and volume survives. A rung that breaks either has not repaired the body,
    so the previous mesh is kept and the report says why.
    """
    if body.is_watertight and body.is_winding_consistent:
        return body, Rung("pymeshfix", "not_needed")

    # Whether volume is a usable baseline at all. trimesh integrates volume by
    # divergence, which is only meaningful on a closed surface: an open body's
    # figure is missing whatever the hole would have bounded. Measured
    # 2026-09-17 — a 20mm box with one face removed reports 3/4 of its true
    # volume, so closing that hole correctly moves "volume" by 33%, and a drift
    # guard applied there refuses the very repair it was asked for.
    #
    # Retain the conservative collapse veto on an open input, but do not
    # report its pseudo-volume as real volume or use it to prove fidelity.
    was_watertight = bool(body.is_watertight)
    before_volume = abs(float(body.volume))

    try:
        mended, detail = _mend(body)
    except subprocess.TimeoutExpired:
        return body, Rung("pymeshfix", "failed", "repair timed out")

    if mended is None:
        return body, Rung("pymeshfix", "failed", detail)

    out_bodies = count_components(mended)
    if out_bodies > 1:
        return body, Rung(
            "pymeshfix",
            "refused",
            f"returned {out_bodies} bodies for 1 body in",
        )

    growth = len(mended.faces) / max(len(body.faces), 1)
    if growth > MAX_FACE_GROWTH:
        return body, Rung(
            "pymeshfix",
            "refused",
            f"faces grew {growth:.1f}x ({len(body.faces)} -> {len(mended.faces)}); "
            "that is a rebuild, not a repair",
        )

    after_volume = abs(float(mended.volume))
    if before_volume > 0:
        change = (after_volume - before_volume) / before_volume * 100
        if was_watertight:
            if abs(change) > VOLUME_DRIFT_TOLERANCE_PCT:
                return body, Rung(
                    "pymeshfix",
                    "refused",
                    f"volume moved {change:.3f}% on a closed body, over the "
                    f"{VOLUME_DRIFT_TOLERANCE_PCT}% tolerance",
                )
            detail += f", volume moved {change:.4f}%"
        else:
            # Gaining volume is what capping a hole looks like. Losing it is the
            # shell collapsing, and is refused — see VOLUME_COLLAPSE_PCT.
            if change < -VOLUME_COLLAPSE_PCT:
                return body, Rung(
                    "pymeshfix",
                    "refused",
                    "closing an open surface triggered the estimated volume loss screen",
                )
            detail += ", closed an open input (source volume undefined)"

    # A failed repair is not evidence of better geometry. Sea Donkey lost
    # ~24k faces here while remaining open, then was voxelized again. Roll back.
    if not mended.is_watertight:
        return body, Rung(
            "pymeshfix",
            "failed",
            f"{detail}; body is still not watertight",
        )

    return mended, Rung("pymeshfix", "applied", detail)


VOXEL_TARGET_CELLS = 170
"""Voxels across the longest dimension for the remesh rung.

170 across a 60mm part is a ~0.35mm pitch. This can erase organic texture,
bridge gaps and thicken thin features. Stable volume or watertightness does not
prove surface fidelity; this rung requires explicit opt-in."""

VOXEL_FIDELITY_WARN_BODIES = 500
"""Component count above which a voxel remesh is watertight but probably a blob.

The rung fills the volume the shells enclose, so its fidelity depends on how far
apart they are. Measured 2026-09-18: a cable guide at 249 components remeshed into
a recognisable part with its channels and flange holes intact; an owl at 2,027
came back as a smooth mass with feet — watertight and printable, but not the
object asked for. Taubin smoothing changed nothing, because the surface is not
noisy, it is wrong.

So past this threshold the report says the geometry is untrustworthy rather than
just reporting success."""

VOXEL_MAX_CELLS = 400
"""Hard ceiling per axis. Voxel memory is cubic, so this bounds the grid at
400^3 regardless of part size."""


def rung_voxel_remesh(mesh: trimesh.Trimesh, target_max_mm: float) -> tuple[trimesh.Trimesh, Rung]:
    """Last rung — rebuild the surface from a filled voxel grid.

    This is the right tool for what TRELLIS actually produces: a recognisable
    SHAPE with broken TOPOLOGY. The per-body rungs above try to repair each shell
    on its own terms and cannot join them; this discards the topology entirely,
    fills the volume the shells enclose, and marches a new closed surface over it.

    It is a LAST RESORT, not the normal path. Correctly welded TRELLIS output has
    so far been a single coherent surface that the mender closes on its own, with
    sharper edges than this rung can give. This exists for the case where that
    fails.

    The cost is sharpness: edges soften to the voxel pitch. That is why it runs
    LAST, only when the cheaper rungs have left the mesh open. A part that was
    already watertight is never touched.

    Uses scikit-image (BSD) through trimesh's marching cubes — no GPL, so no
    process boundary needed, unlike the mender.
    """
    if mesh.is_watertight:
        return mesh, Rung("voxel remesh", "not_needed", "already watertight")

    longest = float(max(mesh.extents)) if len(mesh.extents) else 0.0
    if longest <= 0:
        return mesh, Rung("voxel remesh", "failed", "mesh has no extent")

    cells = min(VOXEL_TARGET_CELLS, VOXEL_MAX_CELLS)
    pitch = longest / cells
    before_bodies = count_components(mesh)

    try:
        remeshed = mesh.voxelized(pitch=pitch).fill().marching_cubes
        remeshed.merge_vertices()
        # Which space did that come back in? Measured 2026-09-19 on the pinned
        # trimesh 5.0.0: INDEX space — a 60x40x20mm box returns 171x114x57 with
        # its corner at -0.5 — so it needs scaling by the pitch. A review claimed
        # the opposite, and a future trimesh may well apply the grid transform
        # itself, at which point scaling again would shrink a 60mm part to 21mm.
        # So test the assumption instead of trusting it: whichever reading lands
        # nearer the input's size is the space we are in.
        raw_longest = float(max(remeshed.extents))
        if abs(raw_longest * pitch - longest) < abs(raw_longest - longest):
            remeshed.apply_scale(pitch)
        # Either way the origin is the grid's, not the part's; put it back.
        remeshed.apply_translation(mesh.bounds[0] - remeshed.bounds[0])
    except Exception as exc:  # scikit-image missing, or a grid too large to fill
        return mesh, Rung("voxel remesh", "failed", str(exc)[:160])

    if not remeshed.is_watertight:
        return mesh, Rung("voxel remesh", "failed", "remesh was still not watertight")

    # It must not enclose more than the original could possibly occupy.
    hull = abs(float(mesh.convex_hull.volume))
    got = abs(float(remeshed.volume))
    if hull > 0 and got > hull * 1.02:
        return mesh, Rung(
            "voxel remesh",
            "refused",
            f"remesh volume {got:.0f} exceeds the convex hull {hull:.0f}; it filled space "
            "the part does not occupy",
        )

    after_bodies = count_components(remeshed)

    # Same acceptance rule the mender is held to: a rung that hands back more
    # bodies than it was given has not repaired anything. Measured on a torn
    # icosphere, filling a thin tattered shell marches out 12 closed fragments
    # from 1 coherent surface — watertight, and worse than the input.
    if after_bodies > before_bodies:
        return mesh, Rung(
            "voxel remesh",
            "refused",
            f"remesh returned {after_bodies} bodies for {before_bodies} in; "
            "filling a thin shell fragmented it rather than closing it",
        )

    detail = (
        f"{before_bodies} bodies -> {after_bodies} watertight at {pitch:.2f}mm pitch "
        f"({len(mesh.faces)} -> {len(remeshed.faces)} faces, {got:.0f}mm3); "
        "surface rebuilt: fine detail may be lost, thin features thickened, and gaps bridged. "
        "Watertightness does not establish fidelity"
    )
    if before_bodies > VOXEL_FIDELITY_WARN_BODIES:
        detail += (
            f"; WATERTIGHT BUT LOW FIDELITY — filling across {before_bodies} scattered "
            "shells bridges the gaps between them, so expect a smoothed mass rather "
            "than the shape asked for"
        )
    return remeshed, Rung("voxel remesh", "applied", detail)


def scale_to_print(mesh: trimesh.Trimesh, target_max_mm: float) -> float:
    """Scale the model in place so its longest dimension is `target_max_mm`.

    TRELLIS output is normalised and carries no real-world scale, so an unscaled
    export would come out roughly 1mm across. Uniform, so proportions survive.
    """
    extents = mesh.extents
    longest = float(max(extents)) if extents is not None and len(extents) else 0.0
    if longest <= 0:
        return 1.0
    factor = target_max_mm / longest
    mesh.apply_scale(factor)
    return factor


def _propose(source, report, deadline, factor, budget):
    bodies, dropped = significant_bodies(source)
    report.dropped_bodies = dropped
    if dropped:
        omitted_area = max(0.0, source.area - sum(body.area for body in bodies)) * factor**2
        report.rungs.append(Rung("triage", "applied",
                                 f"removed {dropped} small opposite-face pairs ({omitted_area:.6g} mm²)"))
    if sum(not b.is_watertight for b in bodies) > MAX_REPAIR_BODIES:
        raise Refusal("too many open surface groups to repair within the work limit")
    for index, body in enumerate(bodies):
        check_time(deadline)
        # Inward faces can bound a cavity. Never flip a closed component
        # of a multi-surface object just to give it positive volume.
        if len(bodies) > 1:
            if not body.is_winding_consistent:
                raise Refusal("could not determine winding on an assembly surface")
            if body.is_watertight:
                continue
        oriented, orientation = rung_orient(body)
        result, mend = rung_mend(oriented)
        for step in (orientation, mend):
            step.name = f"body {index+1}/{len(bodies)}: {step.name}"
            report.rungs.append(step)
        if not result.is_watertight or not result.is_winding_consistent:
            if mend.result == "refused" or mend.detail == "repair timed out":
                raise Refusal(mend.detail)
            raise Refusal("repair left open or inconsistently wound faces")
        if mend.result == "applied":
            check_surface(body.copy().apply_scale(factor), result.copy().apply_scale(factor),
                          deadline, budget, preserve_winding=len(bodies) > 1)
        bodies[index] = result
    joined = bodies[0] if len(bodies) == 1 else trimesh.util.concatenate(bodies)
    return joined.apply_scale(factor)


def _serialize(mesh, path):
    mesh.export(str(path))
    # Use the binary STL itself for all acceptance claims. The input loader
    # also handles GLB scenes and must not be invoked on the source again.
    result = trimesh.load_mesh(path, process=False)
    result.merge_vertices(merge_tex=True, merge_norm=True)
    if (not np.isfinite(result.vertices).all() or len(result.faces) != len(mesh.faces)
            or not np.allclose(result.bounds, mesh.bounds, rtol=0, atol=0.0005)):
        raise Refusal("STL rounding changed the mesh")
    # Guard float32 loss even in the middle of an open model. A conversion
    # that collapses distinct source vertices can change connectivity.
    if (len(result.vertices) != len(mesh.referenced_vertices.nonzero()[0])
            or result.is_watertight != mesh.is_watertight
            or result.is_winding_consistent != mesh.is_winding_consistent
            or not np.array_equal(result.triangles, mesh.triangles.astype(np.float32))
            or not np.allclose(result.triangles, mesh.triangles, atol=0.0005, rtol=0)):
        raise Refusal("STL rounding changed surface topology or coordinates")
    # A near-collinear triangle may turn over after rounding even when
    # all three corners and connectivity survive the conversion.
    active = np.any(mesh.face_normals != 0, axis=1)
    if np.any(np.einsum("ij,ij->i", result.face_normals, mesh.face_normals)[active] <= 0):
        raise Refusal("STL rounding changed triangle orientation")
    return result


def _check_candidate(mesh, deadline):
    """Screen the reloaded proposal. A refusal still permits the full baseline."""
    from .quality import assess

    check_time(deadline)
    if not mesh.is_volume:
        raise Refusal("the saved candidate failed topology checks")
    quality = assess(mesh)
    check_time(deadline)
    if quality["degenerate_faces"]:
        raise Refusal("the saved candidate has collapsed triangles")
    contacts = quality.get("singular_vertices")
    if type(contacts) is not int or contacts < 0:
        raise Refusal("could not check the saved candidate for point contacts")
    if contacts:
        raise Refusal("surfaces on the saved candidate touch only at a point")
    return quality


def condition(
    glb_path: Path, stl_path: Path, target_max_mm: float = 60.0,
    *, allow_voxel_remesh: bool = False,
) -> ConditionReport:
    """Publish one complete screened repair or the full scaled input."""
    from .quality import assess

    source = load_mesh(glb_path)
    if not np.isfinite(target_max_mm) or target_max_mm <= 0 or not np.isfinite(source.vertices).all():
        raise ValueError("Expected finite source geometry and a positive print size")
    source.remove_unreferenced_vertices()
    groups = count_components(source)
    report = ConditionReport(faces_in=len(source.faces), bodies_in=groups)
    report.diagnosis = ("coherent single surface group" if groups == 1
                        else f"{groups} face-connected surface groups before repair")
    # Use ONE factor for all comparisons and the final export. Scaling a
    # candidate independently could hide material loss or shift cavities.
    baseline = source.copy()
    report.scale_factor = scale_to_print(baseline, target_max_mm)
    if not np.isclose(max(baseline.extents), target_max_mm, atol=0.0005, rtol=0):
        raise ValueError("Could not scale the original surface")
    stl_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=stl_path.parent) as directory:
        path = Path(directory) / "candidate.stl"
        candidate_quality = None
        if source.is_watertight and source.is_winding_consistent and (groups > 1 or source.is_volume):
            result = _serialize(baseline, path)
            report.rungs.append(Rung("closed shells", "not_needed", "Preserved geometry and shell winding"))
        else:
            deadline = time.monotonic() + MEND_TIMEOUT_S
            token = _repair_deadline.set(deadline)
            try:
                budget = [MAX_PAIRS]
                candidate = _propose(source, report, deadline, report.scale_factor, budget)
                check_time(deadline)
                result = _serialize(candidate, path)
                if not result.is_volume or count_components(result) != groups - report.dropped_bodies:
                    raise Refusal("the saved candidate failed topology checks")
                check_surface(baseline, result, deadline, budget)
                candidate_quality = _check_candidate(result, deadline)
                report.rungs.append(Rung("surface comparison", "passed",
                    "Both directions passed 0.15 mm at 95% of samples and 0.5 mm maximum including changed-face centers and vertices"))
                report.rungs.append(Rung("voxel remesh", "not_needed", "already watertight"))
            except _PROPOSAL_FAILURES as error:
                reason = str(error) if isinstance(error, Refusal) else "automatic repair could not be verified"
                report.rungs = [Rung("surface repair", "refused", reason)]
                report.dropped_bodies = 0
                result = None
                voxel = Rung("voxel remesh", "refused", "Requires explicit opt-in")
                if allow_voxel_remesh and time.monotonic() >= deadline:
                    voxel = Rung("voxel remesh", "refused", "Repair time budget exhausted")
                elif allow_voxel_remesh:
                    try:
                        rebuilt, voxel = rung_voxel_remesh(baseline.copy(), target_max_mm)
                        if voxel.result == "applied":
                            rebuilt = _serialize(rebuilt, path)
                            candidate_quality = _check_candidate(rebuilt, deadline)
                            result = rebuilt
                    except _PROPOSAL_FAILURES:
                        voxel = Rung("voxel remesh", "failed", "Could not verify the rebuilt mesh")
                report.rungs.append(voxel)
                if result is None:
                    result = _serialize(baseline, path)
                    report.refused = f"{reason}. Exported the full scaled source for inspection"
                elif groups > VOXEL_FIDELITY_WARN_BODIES:
                    report.refused = f"Voxel rebuilding across {groups} surface groups may have bridged gaps"
            finally:
                _repair_deadline.reset(token)

        report.faces_out = len(result.faces)
        report.bodies_out = count_components(result)
        report.watertight = bool(result.is_watertight)
        if baseline.is_volume and result.is_volume and not report.refused:
            report.volume_drift_pct = float((result.volume / baseline.volume - 1) * 100)
        report.quality = candidate_quality if candidate_quality is not None else assess(result)
        path.replace(stl_path)
    return report
