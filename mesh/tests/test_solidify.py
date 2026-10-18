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
    with pytest.raises(ValueError, match='budget'):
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
