from pathlib import Path
import sys
import pytest
import trimesh
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.operations import operate
from app.solidify import make_solid
from app.condition import load_mesh


def test_solidify_fills_cavity_and_requires_acknowledgement(tmp_path):
    outer = trimesh.creation.box(extents=[10, 10, 10])
    inner = trimesh.creation.box(extents=[9.76, 9.76, 9.76])
    inner.invert()
    source = tmp_path / 'hollow.stl'
    trimesh.util.concatenate([outer, inner]).export(source)
    before = source.read_bytes()
    report = operate(source, tmp_path / 'solid.stl', 'solidify')
    result = load_mesh(tmp_path / 'solid.stl')
    assert source.read_bytes() == before
    assert result.is_watertight and result.volume > 950
    assert np.allclose(result.extents, [10, 10, 10], atol=0.25)
    assert report['material_change'] and report['can_save']
    assert report['quality']['surface_components'] == 1
    assert report['quality']['thin_region_screen']['below_screening_distance'] == 0


def test_solidify_refuses_an_open_surface():
    mesh = trimesh.creation.box()
    mesh.update_faces(np.arange(11))
    with pytest.raises(ValueError, match='closed'):
        make_solid(mesh)


def test_solidify_does_not_silently_coarsen_large_parts():
    with pytest.raises(ValueError, match='too large to rebuild'):
        make_solid(trimesh.creation.box(extents=[200, 200, 200]))


def test_solidify_does_not_claim_separate_parts_form_one_solid():
    a = trimesh.creation.box(extents=[2, 2, 2])
    b = a.copy(); b.apply_translation([10, 0, 0])
    with pytest.raises(ValueError, match='one closed'):
        make_solid(trimesh.util.concatenate([a, b]))


def test_solidify_refuses_a_still_thin_plate(tmp_path):
    source = tmp_path / 'plate.stl'
    trimesh.creation.box(extents=[10, 10, .05]).export(source)
    with pytest.raises(ValueError, match='thin regions'):
        operate(source, tmp_path / 'out.stl', 'solidify')


def test_solidify_fills_low_poly_cavity_with_large_faces():
    # Each 40 mm square has just two triangles: their 56.6 mm diagonal
    # exceeded the old per-triangle subdivision limit at 0.1 mm pitch.
    outer = trimesh.creation.box(extents=[40, 40, 4])
    inner = trimesh.creation.box(extents=[39.76, 39.76, 3.76])
    inner.invert()
    source = trimesh.util.concatenate([outer, inner])
    vertices, faces = source.vertices.copy(), source.faces.copy()
    result, _ = make_solid(source)
    assert result.is_watertight and result.is_winding_consistent
    assert result.volume > 6200
    assert np.allclose(result.extents, [40, 40, 4], atol=0.25)
    assert len(result.faces) <= 1_000_000
    assert np.array_equal(source.vertices, vertices)
    assert np.array_equal(source.faces, faces)


def test_bounded_batches_preserve_oblique_surface_voxels(monkeypatch):
    import app.solidify as solidify

    # Force multiple splits cheaply, including at non-grid-aligned coordinates.
    monkeypatch.setattr(solidify, '_SUBDIVISION_BATCH_COST', 64)
    triangle = np.array([[[0.13, -0.27, 0.31], [2.13, 0.73, 1.31], [-0.87, 1.73, 0.81]]])
    pitch = 0.1
    reference = trimesh.Trimesh(vertices=triangle.reshape(-1, 3), faces=[[0, 1, 2]], process=False)
    expected = {tuple(p) for p in np.rint(reference.voxelized(pitch).points / pitch).astype(int)}
    actual = set()
    area = 0
    for batch in solidify._triangle_batches(triangle, pitch):
        longest = np.linalg.norm(batch - np.roll(batch, 1, axis=1), axis=2).max(axis=1)
        levels = np.maximum(0, np.ceil(np.log2(np.maximum(longest / (pitch / 2), 1)))).astype(int)
        assert sum(4 ** int(level) for level in levels) <= 64
        vertices = batch.reshape(-1, 3)
        part = trimesh.Trimesh(vertices=vertices, faces=np.arange(len(vertices)).reshape(-1, 3), process=False)
        assert np.all(part.face_normals @ reference.face_normals[0] > 0.999999)
        area += part.area
        actual.update(tuple(p) for p in np.rint(part.voxelized(pitch).points / pitch).astype(int))
    assert area == pytest.approx(reference.area)
    assert actual == expected
