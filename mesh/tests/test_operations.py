from pathlib import Path
import sys
import numpy as np
import trimesh
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.operations import operate, small_holes


def test_smoothing_is_optional_preserves_faces_and_original(tmp_path):
    mesh = trimesh.creation.icosphere(subdivisions=3, radius=10)
    rng = np.random.default_rng(42)
    mesh.vertices += mesh.vertex_normals * rng.uniform(
        -0.2, 0.2, (len(mesh.vertices), 1)
    )
    source = tmp_path / "input.stl"
    mesh.export(source)
    before = source.read_bytes()
    outputs = []
    for strength in ["light", "medium", "strong"]:
        destination = tmp_path / f"{strength}.stl"
        report = operate(source, destination, "smooth", strength)
        result = trimesh.load(destination, force="mesh")
        assert result.is_watertight
        assert len(result.faces) == len(mesh.faces)
        assert report["max_displacement_mm"] > 0
        assert report["can_save"]
        outputs.append(destination.read_bytes())
    assert len(set(outputs)) == 3
    assert source.read_bytes() == before


def test_repair_closes_small_hole_without_resampling(tmp_path):
    mesh = trimesh.creation.box(extents=(10, 10, 10))
    mesh.update_faces(np.arange(len(mesh.faces))[:-1])
    source = tmp_path / "open.stl"
    mesh.export(source)
    before = source.read_bytes()
    report = operate(source, tmp_path / "closed.stl", "repair")
    assert report["watertight"] and report["can_save"]
    assert report["faces_out"] == 12
    assert report["volume_change_pct"] is None
    assert source.read_bytes() == before


def test_smoothing_keeps_open_boundaries_and_does_not_claim_repair(tmp_path):
    mesh = trimesh.creation.box(extents=(10, 10, 10))
    mesh.update_faces(np.arange(10))
    source = tmp_path / "open.stl"
    mesh.export(source)
    report = operate(source, tmp_path / "smoothed.stl", "smooth")
    assert not report["watertight"]
    assert report["faces_in"] == report["faces_out"]
    assert report["volume_change_pct"] is None


def test_small_hole_cap_refuses_large_opening():
    mesh = trimesh.creation.box(extents=(10, 10, 10))
    mesh.update_faces(np.arange(10))
    result, count = small_holes(mesh)
    assert count == 0 and not result.is_watertight


def test_failed_surface_repair_cannot_be_saved(tmp_path, monkeypatch):
    import app.operations as operations

    mesh = trimesh.creation.icosphere(subdivisions=2, radius=10)
    mesh.update_faces(np.arange(len(mesh.faces))[:-40])
    source = tmp_path / "torn.stl"
    mesh.export(source)
    monkeypatch.setattr(operations, "_mend", lambda mesh: (None, "failed"))
    report = operate(source, tmp_path / "retained.stl", "repair")
    assert not report["can_save"]
    assert any("No voxel" in w for w in report["warnings"])


@pytest.mark.parametrize('axis', ['x', 'y', 'z'])
@pytest.mark.parametrize('degrees', [-90, 90, 180])
def test_orientation_preserves_shape_and_open_topology(tmp_path, axis, degrees):
    mesh = trimesh.creation.box(extents=(10, 20, 30))
    mesh.update_faces(np.arange(10))
    mesh.apply_translation([3, -8, 12])
    source = tmp_path / 'source.stl'
    mesh.export(source)
    before = source.read_bytes()
    report = operate(source, tmp_path / 'oriented.stl', 'orient', rotation={'axis': axis, 'degrees': degrees})
    result = trimesh.load(tmp_path / 'oriented.stl', force='mesh')
    assert report['can_save'] and not report['material_change']
    assert not report['watertight']
    assert report['faces_in'] == report['faces_out'] == 10
    assert result.bounds[0, 2] == pytest.approx(0)
    assert sorted(result.extents) == pytest.approx(sorted(mesh.extents))
    assert result.area == pytest.approx(mesh.area)
    assert source.read_bytes() == before


def test_destructive_watertight_repair_is_not_acceptable(tmp_path, monkeypatch):
    import app.operations as operations
    mesh = trimesh.creation.icosphere(subdivisions=2, radius=30)
    mesh.update_faces(np.arange(len(mesh.faces))[:-40])
    source = tmp_path / 'source.stl'
    mesh.export(source)
    monkeypatch.setattr(operations, '_mend', lambda mesh: (trimesh.creation.box(), 'collapsed shape'))
    report = operate(source, tmp_path / 'rejected.stl', 'repair')
    assert report['watertight']
    assert report['material_change']
    assert not report['can_save']


def test_orientation_requires_explicit_valid_transform(tmp_path):
    source = tmp_path / 'source.stl'
    trimesh.creation.box().export(source)
    for rotation in [None, {}, {'axis': 'q', 'degrees': 90}, {'axis': 'x', 'degrees': 45}]:
        with pytest.raises(ValueError):
            operate(source, tmp_path / 'output.stl', 'orient', rotation=rotation)
