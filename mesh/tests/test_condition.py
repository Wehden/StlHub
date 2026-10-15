"""Regression tests for the mesh conditioning ladder.

Every test here pins a bug that actually happened, with the measurement that
caught it. They use trimesh primitives rather than real TRELLIS output, so they
need no GPU, no network and no cluster — the whole suite runs in seconds.

Deliberately not covered: TRELLIS itself, the vision endpoints and the qwen pool.
Those need the LAN and do not belong in a test that must pass from a cold runner.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.condition import (  # noqa: E402
    MIN_BODY_VOLUME_FRACTION,
    component_labels,
    condition,
    count_components,
    load_mesh,
    rung_mend,
    rung_orient,
    rung_voxel_remesh,
    significant_bodies,
)


def _uv_seamed(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    """Rebuild a mesh the way a textured GLB stores it.

    One vertex per face corner, each carrying its own UV, so no two faces share a
    vertex index even where they share an edge.
    """
    vertices = mesh.vertices[mesh.faces].reshape(-1, 3)
    faces = np.arange(len(vertices)).reshape(-1, 3)
    seamed = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    seamed.visual = trimesh.visual.TextureVisuals(
        uv=np.random.default_rng(0).random((len(vertices), 2))
    )
    return seamed


def test_uv_seams_are_welded_on_load(tmp_path: Path) -> None:
    """The 250x bug.

    trimesh's merge_vertices() will not weld vertices that share a position but
    differ in UV, so a textured GLB reads as one body per UV island. Measured
    2026-09-19 on a real TRELLIS cable guide: 249 "components" before welding
    correctly, 1 after. Every fragmentation conclusion drawn from the unwelded
    counts was wrong.
    """
    sphere = trimesh.creation.icosphere(subdivisions=2, radius=10)
    seamed = _uv_seamed(sphere)
    assert count_components(seamed) == len(seamed.faces), "fixture should be fully split"

    path = tmp_path / "seamed.glb"
    seamed.export(path)

    loaded = load_mesh(path)
    assert count_components(loaded) == 1, (
        "load_mesh must weld UV/normal seams; without merge_tex/merge_norm this "
        "reports one body per face"
    )
    assert loaded.is_watertight


def test_count_components_matches_split_without_materialising() -> None:
    """count_components must agree with split(), which is the expensive way.

    split() builds a Trimesh per component and took the parent to 15.6 GiB on a
    mesh with thousands of components. Nothing in the ladder may call it to count.
    """
    a = trimesh.creation.box(extents=(10, 10, 10))
    b = trimesh.creation.box(extents=(4, 4, 4))
    b.apply_translation([40, 0, 0])
    combined = trimesh.util.concatenate([a, b])

    assert count_components(combined) == len(combined.split(only_watertight=False)) == 2
    assert component_labels(combined)[1] == 2


def test_orient_fixes_winding_without_moving_vertices() -> None:
    """The orient rung is exact: it re-winds faces and never moves a vertex."""
    box = trimesh.creation.box(extents=(20, 20, 20))
    box.invert()
    assert box.volume < 0

    before = box.vertices.copy()
    oriented, rung = rung_orient(box)

    assert rung.result == "applied"
    assert oriented.volume > 0
    assert np.allclose(
        np.sort(oriented.vertices, axis=0), np.sort(before, axis=0)
    ), "orient must not move geometry"


def test_open_body_is_mended_to_watertight() -> None:
    """pymeshfix closes a hole and the result keeps its true volume.

    Needs the mender child to be reachable; skipped rather than failed if the GPL
    sidecar is unavailable, since that is an environment gap not a regression.
    """
    box = trimesh.creation.box(extents=(20, 20, 20))
    box.update_faces(np.array([i for i in range(len(box.faces)) if i not in (0, 1)]))
    assert not box.is_watertight

    mended, rung = rung_mend(box)
    if rung.result == "failed":
        pytest.skip(f"mender unavailable: {rung.detail}")

    assert rung.result == "applied"
    assert mended.is_watertight
    assert mended.volume == pytest.approx(8000, rel=0.02), "a 20mm box encloses 8000mm3"


def test_volume_guard_is_asymmetric_for_open_bodies() -> None:
    """Closing a hole ADDS volume; that must not be refused as drift.

    An earlier guard applied a 0.5% tolerance to open inputs too, which refused
    the very repair it asked for: an open box reports 3/4 of its true volume, so
    capping it correctly "moves" volume by 33%.
    """
    box = trimesh.creation.box(extents=(20, 20, 20))
    box.update_faces(np.array([i for i in range(len(box.faces)) if i not in (0, 1)]))
    open_volume = abs(float(box.volume))

    assert open_volume == pytest.approx(6000, rel=0.02), (
        "an open box's divergence volume is not its true volume — which is why "
        "the drift tolerance cannot apply to it"
    )

    mended, rung = rung_mend(box)
    if rung.result == "failed":
        pytest.skip(f"mender unavailable: {rung.detail}")
    assert rung.result == "applied", "a volume GAIN on an open body is not drift"


def test_speckle_bodies_are_triaged_out() -> None:
    """Reconstruction specks are dropped; the real body survives."""
    big = trimesh.creation.box(extents=(20, 20, 20))
    speck = trimesh.creation.box(extents=(0.2, 0.2, 0.2))
    speck.apply_translation([50, 0, 0])
    combined = trimesh.util.concatenate([big, speck])

    kept, dropped = significant_bodies(combined)
    assert len(kept) == 1 and dropped == 1
    assert abs(float(kept[0].volume)) == pytest.approx(8000, rel=0.02)
    assert (0.2**3) / (20**3) < MIN_BODY_VOLUME_FRACTION


def test_voxel_remesh_closes_an_unmendable_mesh() -> None:
    """The last-resort rung returns a WATERTIGHT mesh, or refuses honestly.

    Watertight is the contract; a single body is not. Filling a torn shell can
    leave several closed pieces — measured here, a torn icosphere comes back as 12
    — and that is a legitimate result, which is why the rung reports the count it
    actually produced rather than assuming one.
    """
    sphere = trimesh.creation.icosphere(subdivisions=3, radius=30)
    sphere.update_faces(np.arange(len(sphere.faces))[:-40])  # tear a large hole
    assert not sphere.is_watertight

    remeshed, rung = rung_voxel_remesh(sphere, target_max_mm=60)
    if rung.result in {"failed", "refused"}:
        pytest.skip(f"voxel rung unavailable or refused: {rung.detail}")

    assert rung.result == "applied"
    assert remeshed.is_watertight, "the rung's whole purpose is closing the mesh"
    assert count_components(remeshed) <= count_components(sphere), (
        "remeshing must not fragment further than it found"
    )


def test_voxel_remesh_preserves_size_and_position() -> None:
    """The remesh comes back the size and place it went in.

    trimesh's marching cubes returns voxel INDEX space on the pinned 5.0.0
    (measured: a 60x40x20mm box comes back 171x114x57 at -0.5), so the rung
    scales by the pitch. Get that wrong in either direction — skip it, or apply
    it on top of a trimesh that already did — and a 60mm part ships at 21mm or
    at 10 metres. The torn-sphere test above cannot catch this: it skips when the
    rung refuses, before any dimension is looked at.

    A thick open box, placed off-origin: open so the rung runs, solid enough that
    filling it cannot fragment.
    """
    box = trimesh.creation.box(extents=(60, 40, 20))
    box.apply_translation([100, 200, 300])
    box.update_faces(np.array([i for i in range(len(box.faces)) if i not in (0, 1)]))
    assert not box.is_watertight

    remeshed, rung = rung_voxel_remesh(box, target_max_mm=60)
    if rung.result == "failed":
        pytest.skip(f"voxel rung unavailable: {rung.detail}")
    assert rung.result == "applied", rung.detail

    pitch = 60 / 170
    # Voxelising dilates by up to a cell per side; nothing more is acceptable.
    assert np.allclose(remeshed.extents, box.extents, atol=2 * pitch), (
        f"remesh changed the part's size: {remeshed.extents} from {box.extents}"
    )
    assert np.allclose(remeshed.bounds[0], box.bounds[0], atol=2 * pitch), (
        "remesh moved the part"
    )


def test_voxel_remesh_leaves_a_watertight_mesh_alone() -> None:
    """A mesh that is already closed is never rebuilt — it would only lose edges."""
    box = trimesh.creation.box(extents=(20, 20, 20))
    out, rung = rung_voxel_remesh(box, target_max_mm=60)
    assert rung.result == "not_needed"
    assert out is box


def test_condition_end_to_end_scales_and_closes(tmp_path: Path) -> None:
    """The whole ladder on a seamed, open mesh: one watertight body at print size."""
    box = trimesh.creation.box(extents=(10, 10, 10))
    box.update_faces(np.array([i for i in range(len(box.faces)) if i not in (0, 1)]))
    seamed = _uv_seamed(box)

    glb = tmp_path / "part.glb"
    seamed.export(glb)
    stl = tmp_path / "part.stl"

    report = condition(glb, stl, target_max_mm=60)
    assert stl.exists()

    result = trimesh.load(stl, force="mesh")
    assert max(result.extents) == pytest.approx(60, rel=0.01), "scaled to target size"
    assert report.diagnosis is not None
    assert report.diagnosis.startswith("coherent"), (
        "a welded single-surface mesh must not be diagnosed as fragmented"
    )


def test_failed_mend_rolls_back_instead_of_chaining_surface_loss(monkeypatch) -> None:
    import importlib
    module = importlib.import_module("app.condition")
    original = trimesh.creation.icosphere(subdivisions=2, radius=10)
    original.update_faces(np.arange(len(original.faces))[:-2])
    damaged = original.copy()
    damaged.update_faces(np.arange(len(damaged.faces))[:-10])
    monkeypatch.setattr(module, "_mend", lambda body: (damaged, "removed detail"))
    out, rung = rung_mend(original)
    assert rung.result == "failed"
    assert out is original
    assert len(out.faces) > len(damaged.faces)


@pytest.mark.parametrize("fragmented", [False, True])
def test_automatic_conditioning_never_voxelizes_failed_repairs(tmp_path, monkeypatch, fragmented) -> None:
    import importlib
    module = importlib.import_module("app.condition")
    shell = trimesh.creation.box(extents=(10, 10, 10))
    shell.update_faces(np.arange(len(shell.faces))[:-1])
    shells = []
    for i in range(10 if fragmented else 1):
        part = shell.copy()
        part.apply_translation([i * 12, 0, 0])
        shells.append(part)
    original = trimesh.util.concatenate(shells)
    monkeypatch.setattr(module, "load_mesh", lambda path: original.copy())
    monkeypatch.setattr(module, "rung_mend", lambda body: (body, module.Rung("pymeshfix", "failed", "still open")))
    def forbidden(*args):
        pytest.fail("automatic conditioning must not rebuild a failed repair as voxels")
    monkeypatch.setattr(module, "rung_voxel_remesh", forbidden)
    destination = tmp_path / "retained.stl"
    report = condition(tmp_path / "unused.glb", destination)
    assert not report.watertight
    assert report.refused
    assert report.faces_out == len(original.faces)
    assert any(r.name == "voxel remesh" and r.result == "refused" for r in report.rungs)
    assert destination.exists()


def test_voxel_rebuilding_requires_explicit_opt_in(tmp_path, monkeypatch) -> None:
    import importlib
    module = importlib.import_module("app.condition")
    shell = trimesh.creation.box(extents=(10, 10, 10))
    shell.update_faces(np.arange(len(shell.faces))[:-1])
    monkeypatch.setattr(module, "load_mesh", lambda path: shell.copy())
    monkeypatch.setattr(module, "rung_mend", lambda body: (body, module.Rung("pymeshfix", "failed")))
    called = []
    def voxel(surface, target):
        called.append(True)
        return trimesh.creation.box(extents=(60, 60, 60)), module.Rung("voxel remesh", "applied")
    monkeypatch.setattr(module, "rung_voxel_remesh", voxel)
    report = condition(tmp_path / "unused.glb", tmp_path / "opt-in.stl", allow_voxel_remesh=True)
    assert called == [True]
    assert report.watertight
