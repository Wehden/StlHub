from pathlib import Path
import sys
import numpy as np
import pytest
import trimesh
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.quality import assess
from app.condition import condition, load_mesh
from app.operations import operate


def hollow():
    outer = trimesh.creation.box(extents=[10, 10, 10])
    inner = trimesh.creation.box(extents=[9.8, 9.8, 9.8])
    inner.invert()
    return trimesh.util.concatenate([outer, inner])


def test_closed_shell_is_not_a_printability_certificate():
    report = assess(trimesh.creation.box())
    assert report['status'] == 'basic_topology_passed'
    assert 'wall thickness' in report['unchecked']
    assert 'self-intersections' in report['unchecked']


def test_hollow_mesh_passes_watertight_but_requires_review():
    mesh = hollow()
    assert mesh.is_watertight
    report = assess(mesh)
    assert report['status'] == 'needs_review'
    assert report['surface_components'] == 2


def test_nonmanifold_edges_are_not_mistaken_for_holes():
    mesh = trimesh.creation.box()
    mesh.faces = np.vstack([mesh.faces, mesh.faces[:1]])
    report = assess(mesh)
    assert report['nonmanifold_edges'] == 3
    assert report['boundary_edges'] == 0
    assert report['status'] == 'needs_review'


def test_assessment_does_not_fill_missing_faces():
    mesh = trimesh.creation.box()
    mesh.update_faces(np.arange(11))
    before = mesh.faces.copy()
    assert assess(mesh)['boundary_edges'] == 3
    assert np.array_equal(mesh.faces, before)
    assert not mesh.is_watertight


@pytest.mark.parametrize('operation', ['repair', 'orient', 'smooth'])
def test_edits_keep_cavity_winding_and_warn(tmp_path, operation):
    source = tmp_path / 'hollow.stl'
    hollow().export(source)
    report = operate(source, tmp_path / 'edited.stl', operation, rotation={'axis':'x','degrees':90})
    result = load_mesh(tmp_path / 'edited.stl')
    assert result.volume == pytest.approx(hollow().volume, rel=1e-5)
    assert report['quality']['status'] == 'needs_review'
    assert any('surface components' in w for w in report['warnings'])
    assert report['can_save']  # A caveat is not a ban on intentional hollow parts.


def test_conditioning_keeps_inner_shell_instead_of_inverting_or_dropping_it(tmp_path):
    source = tmp_path / 'hollow.stl'
    hollow().export(source)
    report = condition(source, tmp_path / 'out.stl', target_max_mm=10)
    result = load_mesh(tmp_path / 'out.stl')
    assert result.volume == pytest.approx(hollow().volume, rel=1e-5)
    assert report.watertight
    assert report.quality['status'] == 'needs_review'
    assert report.as_dict()['quality']['surface_components'] == 2


def test_repair_still_orients_an_inverted_single_shell(tmp_path):
    mesh = trimesh.creation.box()
    mesh.invert()
    source = tmp_path / 'inverted.stl'
    mesh.export(source)
    report = operate(source, tmp_path / 'out.stl', 'repair')
    assert load_mesh(tmp_path / 'out.stl').volume > 0
    assert report['can_save']


def test_closed_thin_solid_is_flagged_without_needing_multiple_shells():
    mesh = trimesh.creation.box(extents=[20, 20, 0.12])
    report = assess(mesh)
    assert mesh.is_watertight
    assert report['surface_components'] == 1
    assert report['status'] == 'needs_review'
    assert report['thin_region_screen']['median_mm'] == pytest.approx(0.12)
    assert any('Thin-region warning' in w for w in report['warnings'])


def test_thickness_failure_is_reported_as_unverified(monkeypatch):
    def fail(*args, **kwargs):
        raise RuntimeError('unavailable')
    monkeypatch.setattr(trimesh.proximity, 'thickness', fail)
    report = assess(trimesh.creation.box())
    assert report['status'] == 'needs_review'
    assert report['thin_region_screen'] is None
    assert any('could not complete' in w for w in report['warnings'])
