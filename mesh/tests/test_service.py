"""Regression tests for the service around the ladder: the TRELLIS deadline and
the health endpoints.

Like test_condition.py these need no GPU, network or cluster. TRELLIS is a fake
client, and TRELLIS_URL points at a closed local port so the background
reachability probe fails at once instead of waiting on DNS.
"""

from __future__ import annotations

import os
import sys
import threading
import time
from concurrent.futures import TimeoutError as FutureTimeout
from pathlib import Path

import pytest

os.environ["TRELLIS_URL"] = "http://127.0.0.1:9"
os.environ["TRELLIS_REACHABLE_TIMEOUT_S"] = "1"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import trellis  # noqa: E402


class _HungJob:
    """A Gradio job that never completes — a stalled request on the Jetson."""

    def __init__(self) -> None:
        self.cancelled = False

    def result(self, timeout: float | None = None):
        time.sleep(timeout or 0)
        raise FutureTimeout()

    def cancel(self) -> None:
        self.cancelled = True


class _FakeClient:
    def __init__(self, job) -> None:
        self.job = job
        self.submitted: list[str] = []

    def submit(self, api_name: str, **_kwargs):
        self.submitted.append(api_name)
        return self.job


def test_a_hung_trellis_call_is_cancelled_at_the_deadline() -> None:
    """TRELLIS_TIMEOUT_S used to be declared and never applied.

    `client.predict` blocks with no timeout, so one stalled request held the only
    worker forever while /healthz stayed green and the whole queue stopped.
    """
    job = _HungJob()
    client = _FakeClient(job)

    started = time.monotonic()
    with pytest.raises(trellis.TrellisError, match="cancelled"):
        trellis._call(client, time.monotonic() + 0.3, "/image_to_3d")
    elapsed = time.monotonic() - started

    assert 0.25 <= elapsed < 2, f"should give up at the deadline, took {elapsed:.2f}s"
    assert job.cancelled, "the stalled request must be cancelled, not abandoned running"


def test_a_spent_deadline_refuses_to_start_the_next_call() -> None:
    """The deadline is per reconstruction, not per call: four calls share one
    budget, so a call must not begin once the budget is gone."""
    client = _FakeClient(_HungJob())
    with pytest.raises(trellis.TrellisError, match="not started"):
        trellis._call(client, time.monotonic() - 1, "/extract_glb")
    assert client.submitted == [], "nothing may be sent to the GPU after the budget is spent"


def test_a_failing_call_surfaces_as_a_trellis_error() -> None:
    class _Broken:
        def result(self, timeout=None):
            raise ValueError("CUDA out of memory")

        def cancel(self) -> None:  # pragma: no cover - not reached
            pass

    with pytest.raises(trellis.TrellisError, match="CUDA out of memory"):
        trellis._call(_FakeClient(_Broken()), time.monotonic() + 5, "/image_to_3d")


@pytest.fixture()
def service(monkeypatch):
    from fastapi.testclient import TestClient

    from app import main

    return main, TestClient(main.app), monkeypatch


def test_liveness_never_touches_trellis(service) -> None:
    """Liveness restarted the pod — and lost its in-memory queue — whenever
    TRELLIS was slow, because the handler probed TRELLIS inline behind a 1s
    kubelet timeout. /livez must answer without consulting it at all."""
    main, client, monkeypatch = service

    def _must_not_be_called() -> bool:
        raise AssertionError("a probe handler called trellis.reachable() inline")

    monkeypatch.setattr(main.trellis, "reachable", _must_not_be_called)

    started = time.monotonic()
    assert client.get("/livez").json() == {"status": "ok"}
    body = client.get("/healthz").json()
    elapsed = time.monotonic() - started

    assert body["status"] == "ok", "an unreachable TRELLIS must not fail readiness"
    assert elapsed < 0.5, f"both probes are served from memory; took {elapsed:.2f}s"


def test_healthz_reports_the_background_reading(service) -> None:
    main, client, monkeypatch = service
    monkeypatch.setitem(main._trellis, "reachable", True)
    monkeypatch.setitem(main._trellis, "checked_at", time.time() - 4)

    body = client.get("/healthz").json()
    assert body["trellis_reachable"] is True
    assert 3 <= body["trellis_checked_age_s"] <= 6, "staleness is reported, not hidden"


def test_the_reachability_probe_runs_in_the_background() -> None:
    from app import main  # noqa: F401

    assert any(t.name == "trellis-probe" and t.daemon for t in threading.enumerate())


@pytest.mark.parametrize("allow", [None, "false", "true"])
def test_service_requires_explicit_voxel_opt_in(service, allow) -> None:
    from types import SimpleNamespace
    main, client, monkeypatch = service
    submitted = []
    def submit(*args, **options):
        submitted.append(options)
        return SimpleNamespace(as_dict=lambda: {"job_id": "test", "status": "queued"})
    monkeypatch.setattr(main.jobs, "submit", submit)
    response = client.post("/jobs", files={"image": ("reference.png", b"pixels", "image/png")},
                           data={} if allow is None else {"allow_voxel_remesh": allow})
    assert response.status_code == 202
    assert submitted[0]["allow_voxel_remesh"] is (allow == "true")


def test_mesh_operation_refuses_during_conditioning_without_blocking_health(service):
    main, client, _ = service
    with main.jobs.surface_work_lock:
        response = client.post('/operations', files={'mesh': ('input.stl', b'mesh')}, data={'operation': 'smooth'})
        assert response.status_code == 429
        assert client.get('/livez').status_code == 200
    assert not main.jobs.surface_work_lock.locked()


def test_surface_capability_refusal_is_bound_to_admission(service):
    main, client, monkeypatch = service
    monkeypatch.setenv("TRELLIS_PROTOCOL", "durable-v1")
    monkeypatch.setenv("STL_TRELLIS_EXPORT_MODE", "surface-v1")
    import httpx
    def unavailable(*args, **kwargs):
        raise httpx.ConnectError("offline")
    monkeypatch.setattr(main.durable_trellis.httpx, "get", unavailable)
    key = "00000000-0000-4000-8000-000000000045"
    response = client.post("/jobs", files={"image": ("ref.png", b"ref")}, data={"request_id": key})
    assert response.status_code == 503
    assert response.json()["detail"]["request_id"] == key
    assert response.json()["detail"]["code"] == "export_unavailable_before_admission"
    assert main.jobs.get(key) is None


def test_reconstruction_conditioning_holds_the_shared_memory_lock(tmp_path, monkeypatch):
    from app import jobs
    from types import SimpleNamespace
    monkeypatch.setattr(jobs, 'WORK_ROOT', tmp_path)
    monkeypatch.setattr(jobs.trellis, 'reconstruct', lambda *args, **kwargs: None)
    job = jobs.Job('test', tmp_path/'image.png', 0, '1024', 12, 200000, 60)
    job.dir.mkdir()
    def condition(source, destination, **kwargs):
        assert jobs.surface_work_lock.locked()
        destination.write_bytes(b'stl')
        return SimpleNamespace(as_dict=lambda: {}, watertight=True, faces_in=12, faces_out=12)
    monkeypatch.setattr(jobs, 'condition', condition)
    jobs._process(job)
    assert job.status == 'done'
    assert not jobs.surface_work_lock.locked()


@pytest.mark.parametrize("target", [None, "true", "NaN", "1e999", "0", "-1", "2000.01", '"30"', "[]"])
def test_resize_form_rejects_bad_size_before_lock(service, target):
    main, client, _ = service
    data = {"operation": "resize"}
    if target is not None:
        data["target_longest_mm"] = target
    with main.jobs.surface_work_lock:
        assert client.post("/operations", files={"mesh": ("input.stl", b"mesh")}, data=data).status_code == 400


def test_resize_form_rejects_mixed_operations_and_glb(service):
    _, client, _ = service
    for filename, op, rotation in [("input.glb", "resize", "null"), ("input.stl", "resize", "{}"),
                                   ("input.stl", "smooth", "null")]:
        response = client.post("/operations", files={"mesh": (filename, b"mesh")},
                               data={"operation": op, "rotation": rotation, "target_longest_mm": "60"})
        assert response.status_code == 400


def test_resize_form_child_roundtrip(service):
    import base64
    import io
    import trimesh

    main, client, monkeypatch = service
    monkeypatch.chdir(Path(__file__).resolve().parents[1])
    source = trimesh.creation.box(extents=(4, 10, 6)).export(file_type="stl")
    response = client.post("/operations", files={"mesh": ("input.stl", source)},
                           data={"operation": "resize", "target_longest_mm": "22.5"})
    assert response.status_code == 200
    payload = response.json()
    assert payload["report"]["resize"]["target_longest_mm"] == 22.5
    for name, expected in [("source_stl", [4, 10, 6]), ("stl", [9, 22.5, 13.5])]:
        data = io.BytesIO(base64.b64decode(payload[name]))
        assert trimesh.load(data, file_type="stl").extents.tolist() == pytest.approx(expected)
    assert not main.jobs.surface_work_lock.locked()


def test_thicken_rejects_mixed_or_raw_edits_before_lock(service):
    main, client, _ = service
    with main.jobs.surface_work_lock:
        for name, extra in [("raw.glb", {}), ("input.stl", {"rotation": "{}"}),
                            ("input.stl", {"target_longest_mm": "22"})]:
            response = client.post("/operations", files={"mesh": (name, b"mesh")},
                                   data={"operation": "thicken", **extra})
            assert response.status_code == 400


def test_thicken_child_roundtrip_and_refusal(service):
    import base64
    import io
    import trimesh

    main, client, monkeypatch = service
    monkeypatch.chdir(Path(__file__).resolve().parents[1])

    def post(mesh):
        return client.post("/operations", files={"mesh": ("input.stl", mesh.export(file_type="stl"))},
                           data={"operation": "thicken"})

    # The unit cube has 2V/A = 1/3 mm but all sample rays are 1 mm.
    screened = post(trimesh.creation.box())
    assert screened.status_code == 422
    assert "widespread thin regions" in screened.json()["detail"]
    refusal = post(trimesh.creation.box(extents=[3, 3, 3]))
    assert refusal.status_code == 422
    assert "single thin closed surface" in refusal.json()["detail"]
    assert "Original retained" in refusal.json()["detail"]
    response = post(trimesh.creation.box(extents=[4, 5, .12]))
    assert response.status_code == 200
    payload = response.json()
    report = payload["report"]
    assert report["operation"] == "thicken" and report["material_change"]
    for key, step in [("source_stl", "before_mm"), ("stl", "after_mm")]:
        mesh = trimesh.load(io.BytesIO(base64.b64decode(payload[key])), file_type="stl")
        assert mesh.is_volume and mesh.extents.tolist() == pytest.approx(report["thicken"][step])
    assert not main.jobs.surface_work_lock.locked()


def test_fill_shows_specific_refusals_and_hides_child_errors(service):
    import trimesh
    _, client, monkeypatch = service
    monkeypatch.chdir(Path(__file__).resolve().parents[1])

    def post(stl):
        response = client.post("/operations", files={"mesh": ("input.stl", stl)},
                               data={"operation": "solidify"})
        assert response.status_code == 422
        return response.json()["detail"]

    cube = trimesh.creation.box()
    cube.update_faces(list(range(11)))
    assert post(cube.export(file_type="stl")) == "Preview Fix holes first. Filling needs a closed, consistently oriented surface. Original retained."
    large = trimesh.creation.box(extents=[200] * 3)
    assert "too large to rebuild" in post(large.export(file_type="stl"))
    assert post(b"bad fixture data") == "Mesh operation failed; original retained"
