"""Read-only inspection contract, through the real surface worker where possible."""
import hashlib
import json
from pathlib import Path
import signal
import struct
import subprocess
import sys

import pytest
import trimesh

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.inspection import inspect_stl


@pytest.fixture
def service(monkeypatch):
    from fastapi.testclient import TestClient
    monkeypatch.setenv("TRELLIS_URL", "http://127.0.0.1:9")
    from app import trellis
    monkeypatch.setattr(trellis, "reachable", lambda: False)
    monkeypatch.chdir(Path(__file__).resolve().parents[1])
    from app import main
    return TestClient(main.app), main


def post(client, raw, filename="saved.stl", **params):
    return client.post("/operations", files={"mesh": (filename, raw)},
                       data={"operation": "inspect", **params})


def cube():
    # A binary STL may also start with "solid".
    return b"solid" + trimesh.creation.box().export(file_type="stl")[5:]


@pytest.mark.parametrize("ascii_stl", [False, True])
def test_inspect_child_returns_only_report_bound_to_original_bytes(service, ascii_stl):
    client, main = service
    raw = cube()
    if ascii_stl:
        lines = trimesh.creation.box().export(file_type="stl_ascii").splitlines()
        raw = ("SOLID vertex\r\n" + " ".join(lines[1:-1]).upper() + "\r\nENDSOLID").encode()
    response = post(client, raw, "model.STL")
    assert response.status_code == 200
    result = response.json()
    assert set(result) == {"schema", "sha256", "faces", "flat", "watertight", "winding_consistent",
                           "positive_volume", "quality"}
    assert result["flat"] is False
    assert result["schema"] == 1 and result["faces"] == 12
    assert result["sha256"] == hashlib.sha256(raw).hexdigest()
    assert result["watertight"] and result["winding_consistent"] and result["positive_volume"]
    assert result["quality"]["singular_vertices"] == result["quality"]["degenerate_faces"] == 0
    assert result["quality"]["thin_region_screen"]["hits"] == 256
    assert not main.jobs.surface_work_lock.locked()


def test_open_child_leaves_only_report_and_unmodified_source(tmp_path):
    source = tmp_path / "input.stl"
    mesh = trimesh.creation.box()
    mesh.update_faces(range(11))
    raw = mesh.export(file_type="stl")
    source.write_bytes(raw)
    report = tmp_path / "report.json"
    subprocess.run([sys.executable, "-m", "app.operations", source, tmp_path / "out.stl",
                    report, "inspect"], cwd=Path(__file__).resolve().parents[1],
                   check=True, timeout=60)
    assert set(tmp_path.iterdir()) == {source, report}
    assert source.read_bytes() == raw
    result = json.loads(report.read_text())
    assert result["watertight"] is False and result["positive_volume"] is None
    assert result["quality"]["boundary_edges"] == 3
    assert result["quality"]["singular_vertices"] is None
    assert result["quality"]["thin_region_screen"] is None


def test_inverted_and_inconsistent_winding(tmp_path):
    mesh = trimesh.creation.box()
    mesh.invert()
    path = tmp_path / "source.stl"
    mesh.export(path)
    assert inspect_stl(path)["positive_volume"] is False
    mesh.faces[0] = mesh.faces[0, ::-1]
    mesh.export(path)
    result = inspect_stl(path)
    assert result["watertight"] and not result["winding_consistent"]
    assert result["positive_volume"] is None


def test_inspection_admission_and_invalid_body(service):
    client, main = service
    with main.jobs.surface_work_lock:
        assert post(client, cube()).status_code == 429
        assert post(client, cube(), "source.glb").status_code == 400
        for key, value in [("rotation", "null"), ("strength", "medium"),
                           ("target_longest_mm", "110"), ("unexpected", "x")]:
            assert post(client, cube(), **{key: value}).status_code == 400
        duplicate = client.post("/operations", files=[
            ("mesh", ("source.stl", cube())), ("operation", (None, "inspect")),
            ("operation", (None, "repair"))])
        assert duplicate.status_code == 400
    assert post(client, b"").status_code == 413
    bad = post(client, cube()[:-1])
    assert bad.status_code == 422 and set(bad.json()) == {"detail"}
    assert not main.jobs.surface_work_lock.locked()


def test_nonfinite_and_trailing_facet_rejected(tmp_path):
    source = tmp_path / "input.stl"
    for offset in (84, 96):
        data = bytearray(cube())
        struct.pack_into("<f", data, offset, float("nan"))
        source.write_bytes(data)
        with pytest.raises(ValueError):
            inspect_stl(source)
    valid = trimesh.creation.box().export(file_type="stl_ascii")
    for malformed in (valid.replace("normal -1.0", "normal 1e999", 1),
                      valid.replace("endsolid", "facet normal 0 0 0\nendsolid")):
        source.write_text(malformed)
        with pytest.raises(ValueError):
            inspect_stl(source)


def test_timeout_kills_worker_group_and_releases_lock(service, monkeypatch):
    client, main = service
    events = []

    class Stalled:
        pid = 12000

        def __init__(self, cmd, **kwargs):
            assert kwargs["start_new_session"]
            assert "inspect" in cmd

        def wait(self, timeout=None):
            events.append(timeout)
            if timeout is not None:
                raise subprocess.TimeoutExpired("inspect", timeout)

    monkeypatch.setattr(subprocess, "Popen", Stalled)
    monkeypatch.setattr(main.os, "killpg", lambda pid, sig: events.append((pid, sig)))
    response = post(client, cube())
    assert response.status_code == 504
    assert events == [60, (Stalled.pid, signal.SIGKILL), None]
    assert not main.jobs.surface_work_lock.locked()


def test_collapsed_face_and_multiple_shells_are_reported(service):
    client, _ = service
    box = trimesh.creation.box(extents=[10, 10, 10])
    box.vertices[0] = (box.vertices[1] + box.vertices[3]) / 2
    mesh = trimesh.util.concatenate([box, box.copy().apply_translation([30, 0, 0])])
    response = post(client, mesh.export(file_type="stl"))
    assert response.status_code == 200
    result = response.json()
    assert result["faces"] == 24 and result["watertight"]
    assert result["quality"]["surface_components"] == 2
    assert result["quality"]["degenerate_faces"] == 2
    assert result["quality"]["status"] == "needs_review"


def test_face_budget_before_loading(tmp_path, monkeypatch):
    from app import inspection
    monkeypatch.setattr(inspection, "_MAX_FACES", 11)
    monkeypatch.setattr(inspection, "load_mesh", lambda _: pytest.fail("loaded over limit"))
    path = tmp_path / "source.stl"
    for raw in (cube(), trimesh.creation.box().export(file_type="stl_ascii").encode()):
        path.write_bytes(raw)
        with pytest.raises(ValueError):
            inspect_stl(path)


def test_extreme_finite_coordinates_cannot_silently_overflow_weld(tmp_path):
    path = tmp_path / "extreme.stl"
    path.write_bytes(trimesh.creation.box(extents=[1e20] * 3).export(file_type="stl"))
    with pytest.raises((ValueError, FloatingPointError)):
        inspect_stl(path)


def test_edit_uses_same_ascii_facets_as_checked_version(tmp_path):
    from app.operations import operate

    lines = trimesh.creation.box().export(file_type="stl_ascii").splitlines()
    raw = ("SOLID vertex\r\n" + " ".join(lines[1:-1]).upper() + "\r\nENDSOLID").encode()
    path = tmp_path / "saved.stl"
    path.write_bytes(raw)
    result = operate(path, tmp_path / "after.stl", "repair")
    assert result["can_save"] and result["faces_in"] == result["faces_out"] == 12
    assert result["quality"] == inspect_stl(path)["quality"]
    assert path.read_bytes() == raw


def test_flat_face_and_axis_aligned_sheet_are_identified(tmp_path):
    source = tmp_path / "sheet.stl"
    model = trimesh.creation.box()
    model.update_faces([0, 2])
    model.export(source)
    assert inspect_stl(source)["flat"]
    model.update_faces([0])
    model.apply_transform(trimesh.transformations.rotation_matrix(.3, [1, 1, 1]))
    model.export(source)
    assert inspect_stl(source)["flat"]


@pytest.mark.parametrize("ascii_stl", [False, True])
def test_surface_locations_refer_to_original_facet_order(tmp_path, ascii_stl):
    import numpy as np
    from app.inspection import load_saved_stl
    from app.quality import assess

    # Interleave records. Two groups share a vertex, never an edge. Two
    # triangles tie for the largest representative of the same surface.
    triangles = np.array([
        [[0, 0, 0], [0, 1, 0], [1, 0, 0]],
        [[0, 0, 0], [-3, 0, 0], [0, -3, 0]],
        [[1, 0, 0], [0, 1, 0], [1, 1, 0]],
        [[9, 0, 1], [9, 0, 0], [9, 1, 1]],
        [[0, 0, 0]] * 3,
    ], dtype=float)
    part = trimesh.Trimesh(vertices=triangles.reshape(-1, 3),
                           faces=np.arange(15).reshape(-1, 3), process=False)
    raw = b"solid" + part.export(file_type="stl")[5:]
    if ascii_stl:
        lines = part.export(file_type="stl_ascii").splitlines()
        raw = ("SOLID sample\r\n" + " ".join(lines[1:-1]).upper() + "\r\nENDSOLID").encode()
    path = tmp_path / "surfaces.stl"
    path.write_bytes(raw)
    saved, _ = load_saved_stl(path)
    np.testing.assert_array_equal(saved.triangles, triangles)
    quality = inspect_stl(path)["quality"]
    assert quality["surface_components"] == 4
    assert quality.pop("surface_examples") == [
        {"face": 0, "faces": 2}, {"face": 1, "faces": 1}, {"face": 3, "faces": 1}]
    assert quality == assess(saved)
    assert path.read_bytes() == raw


@pytest.mark.parametrize("offset", [0, 0.75, 1.5, 5])
def test_nested_intersecting_touching_and_distant_shells_are_only_locations(tmp_path, offset):
    outer = trimesh.creation.box([2, 2, 2])
    inner = trimesh.creation.box().apply_translation([offset] * 3)
    saved = tmp_path / "example.stl"
    trimesh.util.concatenate([outer, inner]).export(saved)
    check = inspect_stl(saved)["quality"]
    assert check["surface_components"] == 2
    first, second = check["surface_examples"]
    assert first == {"face": 12, "faces": 12}
    assert second == {"face": 0, "faces": 12}
    assert check["status"] == "needs_review"
    assert check["singular_vertices"] == int(offset == 1.5)
    assert inspect_stl(saved)["quality"]["surface_examples"] == [first, second]


def test_avoid_even_nonzero_collapsed_facets(tmp_path):
    path = tmp_path / "sliver.stl"
    path.write_bytes(b"solid\n"
        b"facet normal 0 0 1 outer loop vertex 0 0 0 vertex 1 0 0 vertex .5 1e-9 0 endloop endfacet\n"
        b"facet normal 0 0 1 outer loop vertex 0 0 2 vertex 1 0 2 vertex 0 1 2 endloop endfacet\n"
        b"endsolid\n")
    q = inspect_stl(path)["quality"]
    assert q["degenerate_faces"] == 1
    assert q["surface_components"] == 2
    assert q["surface_examples"] == [{"face": 1, "faces": 1}]


def test_sealed_fill_rejects_ambiguous_multipart_before_launch(service, monkeypatch):
    import subprocess
    client, _ = service
    monkeypatch.setattr(subprocess, "Popen", lambda *a, **kw: pytest.fail("launched on ambiguous request"))
    data = [("mesh", ("source.stl", cube())), ("operation", (None, "cavities"))]
    for extra in [("mesh", ("another.stl", cube())), ("operation", (None, "solidify")),
                  ("operation", (None, "cavities")), ("rotation", (None, "null")),
                  ("strength", (None, "strong")), ("extra", (None, "x"))]:
        for fields in [data + [extra], [extra] + data]:
            assert client.post("/operations", files=fields).status_code == 400
