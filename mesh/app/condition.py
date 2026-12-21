"""Turn a TRELLIS reconstruction into a printable, watertight STL.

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
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path

import numpy as np
import trimesh
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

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
"""Bodies below this share of the largest body's volume are reconstruction
speckle, not part of the model."""

MAX_REPAIR_BODIES = 24
"""Ceiling on individually-repaired bodies.

The mender runs one forked process per body, so this is a wall-clock guard, not a
quality one. A well-formed reconstruction has a handful of bodies; if hundreds
survive triage something upstream is wrong (see the merge_vertices note in
`load_mesh`) and spawning hundreds of processes would turn a slow job into a
stuck one. Bodies past the ceiling are kept as they are and the report says so."""


@dataclass
class Rung:
    name: str
    result: str  # "applied" | "not_needed" | "refused" | "failed"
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
"""How many components to materialise before ranking by volume.

`trimesh.split()` builds a full Trimesh per component — arrays, caches, and a
`fill_holes()` call each. Measured 2026-09-18 on a 189,793-face TRELLIS owl with
2,027 components, that took the parent from 0.24 GiB to **15.60 GiB** resident and
OOM-killed the service before any mender ran.

So components are labelled first and only the largest few are built. This is the
ceiling on that: comfortably above MAX_REPAIR_BODIES so volume ranking still has
choices, far below the thousands of specks a fragmented reconstruction produces."""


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
    """The bodies worth repairing, and how many were discarded.

    Two-stage on purpose, for the memory reason in CANDIDATE_BODIES:

    1. Label components and rank them by FACE COUNT, which is free — it is just a
       bincount over the labels. Take the largest `CANDIDATE_BODIES`.
    2. Materialise only those, then rank by volume, which is what actually decides
       significance but needs a real mesh to compute.

    Face count is a proxy in stage 1, so a physically large but coarsely
    tessellated body could in principle lose to a small dense one. On
    reconstruction output the two correlate closely, and the alternative is
    building every component to find out — which is the crash this avoids.
    """
    labels, count = component_labels(mesh)
    if count <= 1:
        return [mesh], 0

    face_counts = np.bincount(labels, minlength=count)
    ranked = np.argsort(-face_counts)[:CANDIDATE_BODIES]

    # append=False returns one mesh per face group rather than a single merge.
    groups = [np.flatnonzero(labels == label) for label in ranked]
    candidates = list(mesh.submesh(groups, only_watertight=False, append=False))

    volumes = [abs(float(b.volume)) for b in candidates]
    largest = max(volumes) if volumes else 0.0
    if largest <= 0:
        return candidates, count - len(candidates)

    keep = [b for b, v in zip(candidates, volumes) if v / largest >= MIN_BODY_VOLUME_FRACTION]
    if not keep:
        keep = [candidates[int(np.argmax(volumes))]]
    return keep, count - len(keep)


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
    detail += f" (volume {before_volume:.6g} -> {float(oriented.volume):.6g})"
    return oriented, Rung("orient", "applied", detail)


def _mend(body: trimesh.Trimesh) -> tuple[trimesh.Trimesh | None, str]:
    """Run the GPL mender in a child process. Returns (mesh, detail)."""
    with tempfile.TemporaryDirectory(prefix="stlhub-mend-") as tmp:
        in_ply = Path(tmp) / "in.ply"
        out_ply = Path(tmp) / "out.ply"
        body.export(str(in_ply))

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
            timeout=MEND_TIMEOUT_S,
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
    # So the guard runs ONLY when the input was already watertight (a structural
    # defect, which is the real TRELLIS case: 81 four-face edges, 0-3 open
    # edges). For a holed input, the acceptance rules are one-body-out-for-one-in
    # and watertight-after, and the volume change is reported, not judged.
    was_watertight = bool(body.is_watertight)
    before_volume = abs(float(body.volume))

    try:
        mended, detail = _mend(body)
    except subprocess.TimeoutExpired:
        return body, Rung("pymeshfix", "failed", f"timed out after {MEND_TIMEOUT_S}s")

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
                    f"volume collapsed {change:.1f}% closing an open body, past the "
                    f"-{VOLUME_COLLAPSE_PCT}% limit; the shell was not capped but crushed",
                )
            detail += f", volume {change:+.2f}% (input was open)"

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


def condition(
    glb_path: Path, stl_path: Path, target_max_mm: float = 60.0,
    *, allow_voxel_remesh: bool = False,
) -> ConditionReport:
    """Full pipeline: load, split, repair per body, join, scale, export STL."""
    from .quality import assess

    report = ConditionReport()

    def finish_surface(surface: trimesh.Trimesh) -> tuple[trimesh.Trimesh, Rung]:
        if surface.is_watertight:
            return surface, Rung("voxel remesh", "not_needed", "already watertight")
        if allow_voxel_remesh:
            return rung_voxel_remesh(surface, target_max_mm)
        return surface, Rung(
            "voxel remesh", "refused",
            "surface repair could not close the mesh; original surface detail retained. "
            "Voxel rebuilding can erase detail and bridge gaps and requires explicit opt-in",
        )

    mesh = load_mesh(glb_path)
    report.faces_in = len(mesh.faces)
    volume_in = abs(float(mesh.volume))
    # Only a closed input gives a meaningful volume to compare against; see the
    # note in rung_mend. For an open input the figure is reported as unavailable
    # rather than as a large fake drift.
    volume_baseline_valid = bool(mesh.is_watertight)

    # A closed multi-shell object can include intentionally inward-facing cavity
    # boundaries. Per-body orientation/drop-small-body triage destroys that meaning.
    if mesh.is_watertight and mesh.is_winding_consistent and count_components(mesh) > 1:
        report.bodies_in = report.bodies_out = count_components(mesh)
        report.faces_out = len(mesh.faces)
        report.watertight = True
        report.scale_factor = scale_to_print(mesh, target_max_mm)
        report.quality = assess(mesh)
        report.rungs.append(Rung("closed shells", "not_needed", "Preserved shell winding and geometry; cavity/overlap review required"))
        stl_path.parent.mkdir(parents=True, exist_ok=True)
        mesh.export(str(stl_path))
        return report

    bodies, dropped = significant_bodies(mesh)
    report.bodies_in = len(bodies)
    report.dropped_bodies = dropped
    # Kept + discarded: what the reconstruction actually produced, which is the
    # number the fidelity caveat turns on.
    total_components = len(bodies) + dropped

    # Is this a coherent object with defects, or a pile of fragments?
    #
    # The two need opposite responses and "not watertight" cannot tell them
    # apart. A coherent shell with holes is what a repair ladder is for; many
    # comparable shells cannot be joined by any rung.
    #
    # NB the counts this reads are only meaningful because `load_mesh` welds with
    # merge_tex/merge_norm. Without those it reports one body per UV island —
    # measured 2026-09-19, a TRELLIS cable guide read as 249 bodies when it is
    # actually 1, and every "fragmented reconstruction" conclusion drawn from
    # those numbers was wrong. In practice TRELLIS output so far has been
    # coherent: one dominant body that pymeshfix repairs to watertight.
    volumes = sorted((abs(float(b.volume)) for b in bodies), reverse=True)
    body_total = sum(volumes)
    if body_total > 0 and volumes:
        report.largest_body_volume_pct = volumes[0] / body_total * 100
        running = 0.0
        for rank, v in enumerate(volumes, start=1):
            running += v
            if running >= 0.8 * body_total:
                report.bodies_for_80pct_volume = rank
                break
        if report.largest_body_volume_pct < 50 and len(bodies) > 8:
            report.diagnosis = (
                f"fragmented reconstruction: {len(bodies)} comparable bodies, the largest "
                f"holding only {report.largest_body_volume_pct:.0f}% of the volume and "
                f"{report.bodies_for_80pct_volume} needed to reach 80%. No repair rung can "
                "reassemble this — the reconstruction itself did not converge on one solid. "
                "For a hard-edged mechanical part, the parametric method will give a "
                "watertight result by construction."
            )
        else:
            report.diagnosis = (
                f"coherent reconstruction: one dominant body holding "
                f"{report.largest_body_volume_pct:.0f}% of the volume. Defects here are the "
                "kind the repair ladder will attempt; inspect its result before printing."
            )
    if dropped:
        report.rungs.append(
            Rung("triage", "applied", f"dropped {dropped} speckle bodies below volume threshold")
        )

    # A fragmented reconstruction goes straight to the voxel rung on the FULL
    # mesh. Per-body repair exists to fix shells individually and cannot join
    # them, and the triage it needs discards hundreds of small patches that are
    # real surface — measured 2026-09-18, remeshing after triage enclosed
    # 3,244mm3 where remeshing the whole mesh gave 8,155mm3 of the same part.
    # When the plan is to rebuild the surface anyway, throwing surface away first
    # is exactly wrong.
    if report.diagnosis and report.diagnosis.startswith("fragmented"):
        report.rungs.append(
            Rung(
                "per-body repair",
                "not_needed",
                "skipped: fragmented reconstruction goes straight to the voxel rung, "
                "which needs all the surface, not a filtered subset",
            )
        )
        whole = mesh
        report.scale_factor = scale_to_print(whole, target_max_mm)
        whole, voxel_rung = finish_surface(whole)
        report.rungs.append(voxel_rung)
        report.bodies_out = count_components(whole)
        report.faces_out = len(whole.faces)
        report.watertight = bool(whole.is_watertight)
        if not report.watertight:
            report.refused = report.diagnosis
        elif total_components > VOXEL_FIDELITY_WARN_BODIES:
            report.refused = (
                f"watertight, but rebuilt by filling across {total_components} scattered "
                "shells — "
                "the surface is unlikely to match what you asked for, and printability is unverified. "
                "A part that can be described geometrically will come out far better "
                "from the parametric method."
            )
        stl_path.parent.mkdir(parents=True, exist_ok=True)
        report.quality = assess(whole)
        whole.export(str(stl_path))
        return report

    # Largest first, so the ceiling keeps what matters most.
    bodies.sort(key=lambda b: abs(float(b.volume)), reverse=True)
    over_cap = bodies[MAX_REPAIR_BODIES:]
    bodies = bodies[:MAX_REPAIR_BODIES]
    if over_cap:
        report.rungs.append(
            Rung(
                "repair ceiling",
                "refused",
                f"{len(over_cap)} further bodies kept unrepaired; only the largest "
                f"{MAX_REPAIR_BODIES} are mended (see MAX_REPAIR_BODIES)",
            )
        )

    # Consume `bodies` as we go rather than holding originals and repairs at the
    # same time: on a large reconstruction that doubling is what pushes the
    # parent's footprint into the mender's headroom (see MEND_MEMORY_BYTES).
    repaired: list[trimesh.Trimesh] = []
    total = len(bodies)
    for index in range(total):
        body = bodies[index]
        bodies[index] = None  # type: ignore[call-overload]
        prefix = f"body {index + 1}/{total}"

        body, rung = rung_orient(body)
        rung.name = f"{prefix}: {rung.name}"
        report.rungs.append(rung)

        body, rung = rung_mend(body)
        rung.name = f"{prefix}: {rung.name}"
        report.rungs.append(rung)

        repaired.append(body)

    repaired.extend(over_cap)
    joined = repaired[0] if len(repaired) == 1 else trimesh.util.concatenate(repaired)

    report.scale_factor = scale_to_print(joined, target_max_mm)

    # Final rung: close the topology if the per-body work could not.
    joined, voxel_rung = finish_surface(joined)
    report.rungs.append(voxel_rung)

    report.bodies_out = count_components(joined)
    report.faces_out = len(joined.faces)
    report.watertight = bool(joined.is_watertight)

    # Drift is measured against the PRE-scale input so the deliberate scaling
    # does not read as repair damage, and only when the input was closed enough
    # for its volume to mean anything.
    if volume_baseline_valid and volume_in > 0 and report.scale_factor:
        volume_out = abs(float(joined.volume)) / (report.scale_factor**3)
        report.volume_drift_pct = (volume_out - volume_in) / volume_in * 100
    elif not volume_baseline_valid:
        report.rungs.append(
            Rung(
                "volume baseline",
                "not_needed",
                "input was not watertight, so no volume drift could be measured",
            )
        )

    if not report.watertight:
        if report.diagnosis and report.diagnosis.startswith("fragmented"):
            # Say what actually went wrong. Blaming the missing heavy rungs here
            # would send someone off to vendor pymeshlab for a problem it cannot
            # solve.
            report.refused = report.diagnosis
        else:
            report.refused = (
                "surface repair could not make every body watertight. "
                "Automatic voxel rebuilding is disabled to preserve detail; "
                "this mesh needs further repair before printing"
            )

    stl_path.parent.mkdir(parents=True, exist_ok=True)
    report.quality = assess(joined)
    joined.export(str(stl_path))
    return report
