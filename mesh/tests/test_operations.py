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


@pytest.mark.parametrize("target", [1, 15.25, 60, 2000])
def test_resize_uniform_saved_dimensions_and_volume(tmp_path, target):
    source, output = tmp_path / "in.stl", tmp_path / "out.stl"
    box = trimesh.creation.box(extents=(10, 20, 30))
    box.apply_translation([2, -7, 13])
    box.export(source)
    before = source.read_bytes()
    report = operate(source, output, "resize", target_longest_mm=target)
    result = trimesh.load(output, force="mesh")
    assert report["resize"]["before_mm"] == [10, 20, 30]
    assert report["resize"]["after_mm"] == result.extents.tolist()
    assert report["resize"]["factor"] == pytest.approx(target / 30)
    assert report["resize"]["target_longest_mm"] == target
    np.testing.assert_allclose(result.bounds, box.bounds * (target / 30), rtol=1e-5)
    assert report["volume_change_pct"] == pytest.approx(((target / 30) ** 3 - 1) * 100)
    assert report["can_save"] and report["material_change"] and report["watertight"]
    assert report["max_displacement_mm"] <= target * 1e-5
    assert not any("fidelity threshold" in w for w in report["warnings"])
    assert source.read_bytes() == before


def test_resize_preserves_cavity_and_rescreens_walls(tmp_path):
    outer = trimesh.creation.box(extents=[20] * 3)
    inner = trimesh.creation.box(extents=[18] * 3)
    inner.invert()
    source, output = tmp_path / "hollow.stl", tmp_path / "small.stl"
    (outer + inner).export(source)
    report = operate(source, output, "resize", target_longest_mm=4)
    assert report["quality"]["surface_components"] == 2
    assert report["quality"]["thin_region_screen"]["median_mm"] == pytest.approx(0.2)
    assert trimesh.load(output, force="mesh").volume == pytest.approx((20**3 - 18**3) / 125)


def test_resize_keeps_open_surfaces_and_part_spacing(tmp_path):
    left = trimesh.creation.box(extents=[4] * 3)
    left.update_faces(np.arange(10))
    right = left.copy()
    right.apply_translation([16, 0, 0])
    source, output = tmp_path / "open.stl", tmp_path / "scaled.stl"
    (left + right).export(source)
    report = operate(source, output, "resize", target_longest_mm=40)
    assert report["faces_in"] == report["faces_out"] == 20
    assert not report["watertight"] and report["volume_change_pct"] is None
    assert report["quality"]["surface_components"] == 2
    parts = trimesh.load(output, force="mesh").split(only_watertight=False)
    assert sorted(part.bounds[0, 0] for part in parts) == pytest.approx([-4, 28])


@pytest.mark.parametrize("target", [None, True, False, "60", 0, 0.99, 2001, np.nan, np.inf])
def test_resize_child_validates_before_loading(tmp_path, target):
    with pytest.raises(ValueError, match="longest side"):
        operate(tmp_path / "missing.stl", tmp_path / "out.stl", "resize", target_longest_mm=target)


def test_resize_rejects_original_rotation_or_other_operation(tmp_path):
    source, output = tmp_path / "in.stl", tmp_path / "out.stl"
    with pytest.raises(ValueError, match="saved STL"):
        operate(source.with_suffix(".glb"), output, "resize", target_longest_mm=5)
    with pytest.raises(ValueError, match="rotation"):
        operate(source, output, "resize", rotation={"axis": "x", "degrees": 90}, target_longest_mm=5)
    with pytest.raises(ValueError, match="only valid"):
        operate(source, output, "repair", target_longest_mm=5)


def test_resize_rejects_precision_loss_and_zero_size(tmp_path):
    source, output = tmp_path / "in.stl", tmp_path / "out.stl"
    # At this offset, binary STL cannot represent the requested scaled width.
    box = trimesh.creation.box(extents=[2, 1, 1])
    box.apply_translation([1e7, 0, 0])
    box.export(source)
    with pytest.raises(ValueError, match="precision"):
        operate(source, output, "resize", target_longest_mm=3)
    trimesh.Trimesh(vertices=np.zeros((3, 3)), faces=[[0, 1, 2]], process=False).export(source)
    with pytest.raises(ValueError, match="positive extent"):
        operate(source, output, "resize", target_longest_mm=3)
