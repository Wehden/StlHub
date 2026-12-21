"""Closed edges alone can hide multiple disconnected fans on one vertex."""
from pathlib import Path
import sys

import numpy as np
import pytest
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import operations, quality, thicken
from app.condition import load_mesh, count_components


def pinched_box(thickness=60):
    mesh = trimesh.creation.box(extents=(120, 60, thickness)).subdivide().subdivide()
    opposite = ((np.abs(mesh.vertices[:, 0]) == 30) & (mesh.vertices[:, 1] == 0)
                & (np.abs(mesh.vertices[:, 2]) == thickness / 2))
    mesh.vertices[opposite, 2] = 0
    mesh.merge_vertices()
    return mesh


def corners(z=10):
    left = trimesh.creation.box(extents=[10] * 3)
    right = left.copy().apply_translation([10, 10, z])
    result = trimesh.util.concatenate([left, right])
    result.merge_vertices()
    return result


def test_single_component_positive_volume_and_even_euler_still_pinch():
    model = pinched_box()
    before = model.vertices.copy()
    assert model.is_volume and model.euler_number == 0 and count_components(model) == 1
    report = quality.assess(model)
    assert report["boundary_edges"] == report["nonmanifold_edges"] == 0
    assert report["thin_region_screen"]["below_screening_distance"] == 0
    assert report["singular_vertices"] == 2
    assert report["status"] == "needs_review"
    assert np.array_equal(before, model.vertices)


def test_welded_points_and_unused_vertices():
    sample = corners()
    sample.vertices = np.vstack([sample.vertices, [33, 66, 92]])
    assert quality.assess(sample)["singular_vertices"] == 1
    assert quality.assess(corners(10.1))["singular_vertices"] == 0
    assert quality.assess(trimesh.creation.cylinder(1, 3, sections=512))["singular_vertices"] == 0
    assert quality.assess(trimesh.creation.torus(4, 1))["singular_vertices"] == 0


def test_only_the_exported_float32_corners_touch(tmp_path):
    almost = corners(10.0000001)
    assert quality.assess(almost)["singular_vertices"] == 0
    target = tmp_path / "touched.stl"
    almost.export(target)
    assert quality.assess(load_mesh(target))["singular_vertices"] == 1


def test_inapplicable_and_failed_check_are_unknown(monkeypatch):
    mesh = trimesh.creation.box()
    mesh.faces[1] = mesh.faces[1, ::-1]
    assert quality.assess(mesh)["singular_vertices"] is None
    mesh.update_faces(np.arange(11))
    assert quality.assess(mesh)["singular_vertices"] is None

    def failed(_):
        raise MemoryError()

    monkeypatch.setattr(quality, "_singular_vertices", failed)
    report = quality.assess(trimesh.creation.box())
    assert report["status"] == "needs_review"
    assert report["singular_vertices"] is None
    assert report["thin_region_screen"]["hits"] == 256


def test_repair_does_not_claim_it_fixed_a_point_contact(tmp_path):
    path = tmp_path / "input.stl"
    pinched_box().export(path)
    before = path.read_bytes()
    for operation in ["repair", "orient", "resize"]:
        output = tmp_path / (operation + ".stl")
        report = operations.operate(path, output, operation,
                                    rotation={"axis": "x", "degrees": 90} if operation == "orient" else None,
                                    target_longest_mm=60 if operation == "resize" else None)
        assert report["watertight"]
        assert report["quality"]["singular_vertices"] == 2
        assert report["can_save"] == (operation != "repair")
        assert quality.assess(load_mesh(output))["singular_vertices"] == 2
    assert before == path.read_bytes()


def test_thicken_refuses_before_allocating_grid(tmp_path, monkeypatch):
    monkeypatch.setattr(thicken, "_raster", lambda _: pytest.fail("unsafe raster"))
    with pytest.raises(thicken.ThicknessRefusal, match="touch at a point"):
        thicken.thicken(pinched_box(0.125), tmp_path / "out.stl")
    monkeypatch.setattr(quality, "_singular_vertices", lambda _: None)
    with pytest.raises(thicken.ThicknessRefusal, match="Could not check"):
        thicken.thicken(trimesh.creation.box(extents=[10, 10, .12]), tmp_path / "out.stl")


@pytest.mark.parametrize("bad", [None, 2, False])
@pytest.mark.parametrize("edit", ["solidify", "thicken", "repair"])
def test_edit_cannot_rely_on_missing_or_failed_check(tmp_path, monkeypatch, bad, edit):
    model = trimesh.creation.box(extents=[10] * 3)
    path = tmp_path / "input.stl"
    model.export(path)
    output = tmp_path / "out.stl"
    monkeypatch.setattr(quality, "_singular_vertices", lambda _: bad)
    monkeypatch.setattr(operations, "make_solid", lambda _: (model, []))
    monkeypatch.setattr(thicken, "thicken", lambda *_: (model, dict(restored_core_cells=0, removed_pinhole_cells=0)))
    if edit == "repair":
        assert not operations.operate(path, output, edit)["can_save"]
    else:
        with pytest.raises(operations.SurfaceRefusal, match="point contacts"):
            operations.operate(path, output, edit)


def test_three_disjoint_fans_at_one_corner_count_as_one_contact():
    # Count vertices, not the two additional rings a kernel could split off.
    parts = [trimesh.creation.box(extents=[2] * 3).apply_translation(offset)
             for offset in ([1, 1, 1], [-1, -1, -1])]
    parts.append(trimesh.convex.convex_hull(np.array(
        [[0., 0., 0.], [1., -1., .1], [1., -1., -.1], [1., -2., 0.]])))
    mesh = trimesh.util.concatenate(parts)
    mesh.merge_vertices()
    assert mesh.is_watertight and mesh.is_winding_consistent
    assert quality._singular_vertices(mesh) == 1


def test_paired_collapsed_edges_do_not_get_a_clean_screen():
    # Even the zero-length edge 0->0 appears twice.
    mesh = trimesh.Trimesh(vertices=[[0, 0, 0], [1, 0, 0], [0, 1, 0]],
                           faces=[[0, 0, 1], [0, 0, 2]], process=False)
    assert mesh.is_watertight and mesh.is_winding_consistent
    with pytest.raises(ValueError):
        quality._singular_vertices(mesh)
    with np.errstate(invalid="ignore"):
        assert quality.assess(mesh)["singular_vertices"] is None


def test_bad_indices_and_incomplete_pairs_do_not_label_fans(monkeypatch):
    for index in (-1, 8):
        mesh = trimesh.creation.box()
        mesh.faces[0, 0] = index
        with pytest.raises(ValueError):
            quality._singular_vertices(mesh)
    mesh = trimesh.creation.box()
    pairs = trimesh.grouping.group_rows(mesh.edges_sorted, require_count=2)
    pairs[-1] = pairs[0]  # Right number of pairs, but two corners are unpaired.
    monkeypatch.setattr(trimesh.grouping, "group_rows", lambda *a, **kw: pairs)
    with pytest.raises(ValueError):
        quality._singular_vertices(mesh)


def test_repair_checks_serialized_result_even_after_in_memory_split(tmp_path, monkeypatch):
    # Replacing a shared vertex with two indices does not separate their STL positions.
    source = tmp_path / "source.stl"
    corners().export(source)
    split = trimesh.util.concatenate([
        trimesh.creation.box(extents=[10] * 3),
        trimesh.creation.box(extents=[10] * 3).apply_translation([10, 10, 10]),
    ])
    assert quality._singular_vertices(split) == 0
    monkeypatch.setattr(operations, "load_mesh",
                        lambda path: split if path == source else load_mesh(path))
    report = operations.operate(source, tmp_path / "out.stl", "repair")
    assert report["quality"]["singular_vertices"] == 1
    assert not report["can_save"]


def test_child_point_refusals_and_clean_followup(monkeypatch):
    from fastapi.testclient import TestClient
    monkeypatch.setenv("TRELLIS_URL", "http://127.0.0.1:9")
    from app import trellis

    monkeypatch.setattr(trellis, "reachable", lambda: False)
    monkeypatch.chdir(Path(__file__).resolve().parents[1])
    from app import main

    client = TestClient(main.app)

    def post(operation, model):
        return client.post("/operations", data={"operation": operation},
                           files={"mesh": ("input.stl", model.export(file_type="stl"))})

    for operation, model in [("repair", pinched_box()), ("thicken", pinched_box(.125))]:
        response = post(operation, model)
        assert response.status_code == 422
        body = response.json()
        assert set(body) == {"detail"}
        assert "point" in body["detail"] and "Original retained" in body["detail"]
        assert not main.jobs.surface_work_lock.locked()

    response = post("repair", trimesh.creation.box())
    assert response.status_code == 200
    report = response.json()["report"]
    assert report["can_save"] and report["quality"]["singular_vertices"] == 0


def test_zero_area_face_with_three_distinct_indices_is_not_repaired(tmp_path):
    model = trimesh.creation.box(extents=[10] * 3)
    model.vertices[0] = model.vertices[[1, 3]].mean(axis=0)
    path = tmp_path / "collapsed.stl"
    model.export(path)
    report = operations.operate(path, tmp_path / "out.stl", "repair")
    assert report["watertight"]
    assert report["quality"]["singular_vertices"] == 0
    assert report["quality"]["degenerate_faces"] == 1
    assert not report["can_save"]
