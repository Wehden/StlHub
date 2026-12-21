"""Synthetic regressions for automatic conditioning of generated surfaces."""
from pathlib import Path
import sys

import numpy as np
import pytest
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import condition as c


def open_box(size=10):
    box = trimesh.creation.box(extents=[size] * 3)
    box.update_faces(np.arange(11))
    return box


def run(tmp_path, source, **options):
    exported = tmp_path / "input.glb"
    source.export(exported)
    baseline = c.load_mesh(exported)
    out = tmp_path / "output.stl"
    report = c.condition(exported, out, target_max_mm=60, **options)
    c.scale_to_print(baseline, 60)
    final = c.load_mesh(out)
    assert report.faces_out == len(final.faces)
    assert report.bodies_out == c.count_components(final)
    assert report.quality["surface_components"] == report.bodies_out
    assert report.watertight == final.is_watertight
    return baseline, final, report


def assert_rollback(result):
    baseline, final, report = result
    np.testing.assert_allclose(final.triangles, baseline.triangles, atol=1e-5)
    assert report.refused and report.dropped_bodies == 0
    assert not any(r.result == "applied" for r in report.rungs)
    assert report.bodies_in == report.bodies_out
    assert report.volume_drift_pct is None
    assert report.largest_body_volume_pct is None
    assert "source" in report.refused.lower()


def test_selection_cannot_implicitly_repair_holes():
    pair = trimesh.util.concatenate([open_box(), open_box().apply_translation([20, 0, 0])])
    bodies, dropped = c.significant_bodies(pair)
    assert not dropped and len(bodies) == 2
    assert all(len(b.faces) == 11 and not b.is_watertight for b in bodies)


def test_assembly_rejects_large_cap_area_change(tmp_path, monkeypatch):
    a, b = open_box(), open_box().apply_translation([20, 0, 0])
    small = trimesh.creation.box(extents=[.01]*3).apply_translation([0, 6, 0])
    def mend(body):
        if body.centroid[0] < 10:
            return trimesh.creation.box(extents=[10]*3), "closed"
        return None, "failed"
    monkeypatch.setattr(c, "_mend", mend)
    assert_rollback(run(tmp_path, trimesh.util.concatenate([a, b, small])))


def test_refuse_discarding_thousands_of_fragments(tmp_path, monkeypatch):
    rng = np.random.default_rng(17)
    triangles = rng.normal(size=(3000, 3, 3))
    fragments = trimesh.Trimesh(vertices=triangles.reshape(-1, 3),
                                faces=np.arange(9000).reshape(-1, 3), process=False)
    monkeypatch.setattr(c, "_mend", lambda body: pytest.fail("too fragmented for individual repair"))
    assert_rollback(run(tmp_path, trimesh.util.concatenate([open_box(), fragments])))


def test_closed_mender_result_can_still_destroy_detail(tmp_path, monkeypatch):
    m = trimesh.creation.icosphere(subdivisions=3)
    m.update_faces(np.arange(len(m.faces) - 1))
    replacement = trimesh.creation.box(extents=[1.5]*3)
    monkeypatch.setattr(c, "_mend", lambda body: (replacement, "changed shape"))
    assert_rollback(run(tmp_path, m))


def test_repair_small_hole_survives_screen(tmp_path, monkeypatch):
    whole = trimesh.creation.icosphere(subdivisions=3)
    # Replace one face by a narrow rim around a tiny hole.
    a,b,d = whole.triangles[-1]
    center = (a+b+d)/3
    v = np.vstack([whole.vertices, center + (np.array([a,b,d])-center)*.02])
    i,j,k = whole.faces[-1]
    l,m,n = np.arange(len(whole.vertices),len(v))
    faces = np.vstack([whole.faces[:-1], [[i,j,m],[i,m,l],[j,k,n],[j,n,m],[k,i,l],[k,l,n]]])
    source = trimesh.Trimesh(vertices=v,faces=faces,process=False)
    monkeypatch.setattr(c, "_mend", lambda body: (whole.copy(), "tiny gap"))
    _, final, report = run(tmp_path, source)
    assert final.is_volume and not report.refused
    assert any(r.result == "applied" for r in report.rungs)


def test_failed_voxel_attempt_starts_from_full_source(tmp_path,monkeypatch):
    source = trimesh.util.concatenate([open_box(), open_box().apply_translation([20,0,0])])
    monkeypatch.setattr(c, "_mend", lambda body: (None, "no result"))
    seen = []
    def voxel(mesh, target):
        seen.append(len(mesh.faces))
        return mesh, c.Rung("voxel remesh","failed","unavailable")
    monkeypatch.setattr(c, "rung_voxel_remesh", voxel)
    assert_rollback(run(tmp_path,source,allow_voxel_remesh=True))
    assert seen == [22]


def punctured_sphere(x=0, radius=1, subdivisions=3):
    mesh = trimesh.creation.icosphere(radius=radius, subdivisions=subdivisions)
    mesh.update_faces(np.arange(len(mesh.faces)-1))
    return mesh.apply_translation([x, 0, 0])


def opposite_pair(x):
    return trimesh.Trimesh(vertices=[[x, 0, 0], [x+.03, 0, 0], [x, .03, 0]],
                           faces=[[0, 1, 2], [0, 2, 1]], process=False)


def fill(body):
    repaired = body.copy()
    assert repaired.fill_holes()
    return repaired, "filled"


def test_secondary_cavity_retains_positive_island(tmp_path, monkeypatch):
    outer = trimesh.creation.box([5]*3).apply_translation([16, 0, 0])
    cavity = trimesh.creation.box([4.6]*3).apply_translation([16, 0, 0])
    cavity.invert()
    island = trimesh.creation.box([.05]*3).apply_translation([18.21, 0, 0])
    source = trimesh.util.concatenate([trimesh.creation.box([20]*3), outer, cavity, island, punctured_sphere(-13)])
    monkeypatch.setattr(c, "_mend", fill)
    _, result, report = run(tmp_path, source)
    assert report.dropped_bodies == 0 and not report.refused
    assert report.bodies_out == 5
    volumes = sorted(b.volume for b in result.split(only_watertight=False, repair=False))
    assert volumes[0] < 0 < volumes[1] < .01


def test_opposite_pair_far_from_retained_surface_requires_rollback(tmp_path, monkeypatch):
    source = trimesh.util.concatenate([trimesh.creation.icosphere(radius=10, subdivisions=5),
                                     opposite_pair(0), punctured_sphere(13, subdivisions=4)])
    assert len(source.faces) == 25601
    monkeypatch.setattr(c, "_mend", fill)
    assert_rollback(run(tmp_path, source))


def test_changed_vertex_missed_by_surface_samples(tmp_path, monkeypatch):
    source = punctured_sphere(radius=10, subdivisions=5)
    source.vertices[231] *= .965
    monkeypatch.setattr(c, "_mend", lambda _: (trimesh.creation.icosphere(radius=10, subdivisions=5), "filled"))
    assert_rollback(run(tmp_path, source))


def test_ambiguous_assembly_winding_cannot_reverse_cavity(tmp_path, monkeypatch):
    cavity = punctured_sphere()
    cavity.invert()
    cavity.faces[8] = cavity.faces[8][::-1]
    def reverse(body):
        repaired, detail = fill(body)
        repaired.invert()
        return repaired, detail
    monkeypatch.setattr(c, "_mend", reverse)
    assert_rollback(run(tmp_path, trimesh.util.concatenate([trimesh.creation.box([20]*3), cavity])))


@pytest.mark.parametrize("failure", [OSError, RuntimeError])
def test_second_mender_failure_rolls_back_first_mend_and_pending_pair(tmp_path, monkeypatch, failure):
    source = trimesh.util.concatenate([trimesh.creation.box([20]*3), punctured_sphere(13),
                                      punctured_sphere(16), opposite_pair(-10.05)])
    assert c.significant_bodies(source)[1] == 1
    calls = []
    def mend(body):
        calls.append(body.centroid[0])
        if len(calls) == 2:
            raise failure("private mender failure")
        return fill(body)
    monkeypatch.setattr(c, "_mend", mend)
    result = run(tmp_path, source)
    assert len(calls) == 2
    assert_rollback(result)
    assert "private" not in result[2].refused


@pytest.mark.parametrize("reverse", [False, True])
def test_missing_face_center_checked_even_when_vertices_survive(monkeypatch, reverse):
    from app import fidelity
    # All three corners remain. Isolate the changed-face test by making the
    # generic samples hit only shared points. The added cap is far from an edge.
    source = trimesh.creation.icosphere(radius=30, subdivisions=3)
    opened = source.copy()
    opened.update_faces(np.arange(len(opened.faces) - 1))
    monkeypatch.setattr(fidelity, "_sample", lambda mesh: mesh.vertices[:3])
    a, b = (source, opened) if reverse else (opened, source)
    with pytest.raises(c.Refusal, match="changed face"):
        c.check_surface(a, b, float("inf"), [c.MAX_PAIRS])


def test_expired_deadline_rejects_fast_vertex_match():
    from app import fidelity
    mesh = trimesh.creation.box()
    with pytest.raises(c.Refusal, match="time budget"):
        fidelity._within(mesh.vertices, mesh, .15, [c.MAX_PAIRS], 0)


@pytest.mark.parametrize("flip", [True, False])
def test_consistent_inward_cavity_requires_matching_winding(tmp_path, monkeypatch, flip):
    cavity = punctured_sphere()
    cavity.invert()
    def mend(body):
        repaired, detail = fill(body)
        if flip:
            repaired.invert()
        return repaired, detail
    monkeypatch.setattr(c, "_mend", mend)
    result = run(tmp_path, trimesh.util.concatenate([trimesh.creation.box([20]*3), cavity]))
    if flip:
        assert_rollback(result)
    else:
        _, final, report = result
        assert not report.refused
        assert min(body.volume for body in final.split(only_watertight=False, repair=False)) < 0


def test_serialization_requires_exact_float32_corners(tmp_path, monkeypatch):
    original_load = trimesh.load_mesh
    def corrupt(path, **kwargs):
        mesh = original_load(path, **kwargs)
        mesh.apply_translation([.0001, 0, 0])
        return mesh
    monkeypatch.setattr(trimesh, "load_mesh", corrupt)
    with pytest.raises(c.Refusal, match="coordinates"):
        c._serialize(trimesh.creation.box(), tmp_path / "changed.stl")


def test_publication_io_failure_does_not_replace_existing_output(tmp_path, monkeypatch):
    path = tmp_path / "output.stl"
    path.write_bytes(b"previous")
    source = tmp_path / "input.glb"
    trimesh.creation.box().export(source)
    def fail_replace(*args):
        raise OSError("publication failed")
    monkeypatch.setattr(Path, "replace", fail_replace)
    with pytest.raises(OSError, match="publication failed"):
        c.condition(source, path)
    assert path.read_bytes() == b"previous"


def test_proximity_failure_rolls_back_candidate(tmp_path, monkeypatch):
    from rtree.exceptions import RTreeError
    def unavailable(*args, **kwargs):
        raise RTreeError("local index error")
    monkeypatch.setattr(c, "_mend", fill)
    monkeypatch.setattr(c, "check_surface", unavailable)
    assert_rollback(run(tmp_path, punctured_sphere(subdivisions=4)))


def test_closed_assembly_keeps_disjoint_speck_verbatim(tmp_path):
    speck = trimesh.creation.box([.2]*3).apply_translation([50, 0, 0])
    source = trimesh.util.concatenate([trimesh.creation.box([20]*3), speck])
    original, result, report = run(tmp_path, source)
    assert report.bodies_out == 2 and not report.dropped_bodies
    np.testing.assert_array_equal(result.triangles, original.triangles.astype(np.float32))


def point_contacts():
    model = trimesh.creation.box(extents=(120, 60, 60)).subdivide().subdivide()
    corners = ((np.abs(model.vertices[:, 0]) == 30) & (model.vertices[:, 1] == 0)
               & (np.abs(model.vertices[:, 2]) == 30))
    model.vertices[corners, 2] = 0
    model.merge_vertices()
    assert model.is_volume and c.count_components(model) == 1
    return model


def test_closed_source_keeps_its_contacts_with_warning(tmp_path):
    baseline, final, report = run(tmp_path, point_contacts())
    assert np.array_equal(baseline.triangles, final.triangles)
    assert report.quality["singular_vertices"] == 2
    assert report.quality["status"] == "needs_review"
    assert not any(r.result == "applied" for r in report.rungs)


@pytest.mark.parametrize("voxel", [False, True])
def test_serialized_point_contacts_refuse_proposal_and_reassess_source(tmp_path, monkeypatch, voxel):
    model = point_contacts()
    source = model.copy()
    source.update_faces(np.arange(len(model.faces)-1))
    candidate = model.apply_scale(.5)
    monkeypatch.setattr(c, "_propose", lambda *args: candidate)
    monkeypatch.setattr(c, "check_surface", lambda *args: None)
    attempted = []
    def rebuild(*args):
        attempted.append(True)
        return candidate, c.Rung("voxel remesh", "applied", "rebuilt")
    monkeypatch.setattr(c, "rung_voxel_remesh", rebuild)
    result = run(tmp_path, source, allow_voxel_remesh=voxel)
    assert_rollback(result)
    assert bool(attempted) == voxel
    report = result[2]
    assert "touch only at a point" in report.refused
    assert report.quality["singular_vertices"] is None
    assert report.quality["boundary_edges"] == 3


@pytest.mark.parametrize("missing", [None, False, -1, "0"])
def test_unknown_contact_evidence_is_never_zero(monkeypatch, missing):
    from app import quality
    monkeypatch.setattr(quality, "assess", lambda _: dict(degenerate_faces=0, singular_vertices=missing))
    with pytest.raises(c.Refusal, match="point contacts"):
        c._check_candidate(trimesh.creation.box(), float("inf"))
