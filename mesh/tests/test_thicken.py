from pathlib import Path
import sys
import numpy as np
import pytest
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import thicken
from app.operations import operate


def test_explicit_preview_preserves_source_and_keeps_bore_open(tmp_path):
    source = tmp_path / "ring.stl"
    output = tmp_path / "offset.stl"
    trimesh.creation.annulus(r_min=3, r_max=3.13, height=5, sections=48).export(source)
    before = source.read_bytes()
    report = operate(source, output, "thicken")
    assert source.read_bytes() == before
    assert report["material_change"] and report["can_save"]
    assert report["thicken"]["offset_mm"] == 0.45
    result = thicken.load_mesh(output)
    assert result.is_volume and report["quality"]["surface_components"] == 1
    assert report["quality"]["thin_region_screen"]["below_screening_distance"] == 0
    assert np.allclose(report["thicken"]["after_mm"], result.extents)
    angles = np.linspace(0, 2*np.pi, 48, endpoint=False)
    rings = np.array([[r*np.cos(a), r*np.sin(a), -10] for r in (0, 1, 2) for a in angles])
    assert not result.ray.intersects_any(rings, np.tile([0, 0, 1], (len(rings), 1))).any()


def test_offset_requires_closed_thin_single_stl(tmp_path):
    solid = trimesh.creation.box(extents=[4, 5, 6])
    opened = solid.copy()
    opened.update_faces(np.arange(11))
    plate = trimesh.creation.box(extents=[3, 4, .12])
    other = plate.copy().apply_translation([0, 0, 5])
    for m in (solid, opened, trimesh.util.concatenate([plate, other])):
        with pytest.raises(ValueError, match="single thin"):
            thicken.thicken(m, tmp_path / "no.stl")
    for name, turn in (("raw.glb", None), ("plate.stl", {"axis":"x","degrees":90})):
        with pytest.raises(ValueError, match="saved STL"):
            operate(tmp_path / name, tmp_path / "no.stl", "thicken", rotation=turn)
    assert not (tmp_path / "no.stl").exists()


def test_offset_refuses_before_allocating_dense_grids(monkeypatch):
    with pytest.raises(ValueError, match="grid budget"):
        thicken._raster(trimesh.creation.box(extents=[100, 100, 100]))
    monkeypatch.setattr(thicken, "MAX_CROSSINGS", 8)
    with pytest.raises(ValueError, match="reconstruction budget"):
        thicken._surface(np.indices((5, 5, 5)).sum(axis=0) % 2 == 0, np.zeros(3))


def test_offset_does_not_fill_a_large_sealed_chamber():
    hollow = np.zeros((31, 31, 31), dtype=bool)
    hollow[5:26, 5:26, 5:26] = True
    hollow[6:25, 6:25, 6:25] = False
    assert not thicken._expand(hollow)[15, 15, 15]


def test_complete_closure_is_reported(tmp_path):
    source, output = tmp_path / "tiny.stl", tmp_path / "after.stl"
    trimesh.creation.annulus(r_min=.5, r_max=.62, height=3, sections=40).export(source)
    report = operate(source, output, "thicken")
    assert report["thicken"]["genus_before"] == 1
    assert report["thicken"]["genus_after"] == 0
    assert report["material_change"]
    assert any("close" in warning for warning in report["warnings"])
    assert thicken.load_mesh(output).ray.intersects_any([[.013, .012, -10]], [[0, 0, 1]])[0]


def test_preserve_material_inside_a_thick_boss(tmp_path):
    plate = trimesh.creation.box(extents=[12, 12, .12])
    boss = trimesh.creation.cylinder(radius=1.1, height=2).apply_translation([0, 0, .99])
    source = trimesh.boolean.union([plate, boss], engine="manifold")
    result, report = thicken.thicken(source, tmp_path / "after.stl")
    assert report["genus_before"] == report["genus_after"] == 0
    assert report["restored_core_cells"] > 0
    assert result.contains([[0, 0, 1], [.3, .3, .9]]).all()


def test_offset_rejects_sealed_void_and_excess_work(monkeypatch):
    hollow = np.zeros((31, 31, 31), dtype=bool)
    hollow[4:27, 4:27, 4:27] = True
    hollow[11:20, 11:20, 11:20] = False
    with pytest.raises(ValueError, match="seal a cavity"):
        thicken._field(hollow)
    monkeypatch.setattr(thicken, "MAX_REGIONS", 1)
    with pytest.raises(ValueError, match="Ambiguous offset"):
        thicken._field(hollow)
    monkeypatch.setattr(thicken, "MAX_LEAVES", 10)
    with pytest.raises(ValueError, match="subdivision budget"):
        thicken._raster(trimesh.creation.box(extents=[2, 3, .1]))
