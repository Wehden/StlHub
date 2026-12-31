"""Regression tests for the service around the ladder: the TRELLIS deadline and
health endpoints, and mesh operation responses.

Like test_condition.py these need no GPU, network or cluster. TRELLIS is a fake
client. The real probe thread waits inside a fake reachability check.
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


@pytest.fixture(scope="module")
def isolated_main():
    from app import jobs

    started = threading.Event()

    def park_probe():
        assert threading.current_thread().name == "trellis-probe"
        started.set()
        # The daemon has no shutdown hook. Keep it here until process exit
        # so it can never hit TRELLIS or overwrite the controlled readings.
        threading.Event().wait()

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(jobs, "ensure_worker", lambda: None)
        patch.setattr(trellis, "reachable", park_probe)
        from app import main

        assert started.wait(timeout=5), "reachability daemon did not enter its probe"
        yield main


@pytest.fixture()
def service(isolated_main, monkeypatch):
    from fastapi.testclient import TestClient

    with TestClient(isolated_main.app) as client:
        yield isolated_main, client, monkeypatch


def test_liveness_never_touches_trellis(service) -> None:
    """Liveness restarted the pod — and lost its in-memory queue — whenever
    TRELLIS was slow, because the handler probed TRELLIS inline behind a 1s
    kubelet timeout. /livez must answer without consulting it at all."""
    main, client, monkeypatch = service

    def _must_not_be_called() -> bool:
        raise AssertionError("a probe handler called trellis.reachable() inline")

    monkeypatch.setattr(main.trellis, "reachable", _must_not_be_called)

    started = time.monotonic()
    live = client.get("/livez")
    assert live.status_code == 200
    assert live.json() == {"status": "ok"}
    health = client.get("/healthz")
    assert health.status_code == 200
    body = health.json()
    elapsed = time.monotonic() - started

    assert body["status"] == "ok", "an unreachable TRELLIS must not fail readiness"
    assert elapsed < 0.5, f"both probes are served from memory; took {elapsed:.2f}s"


@pytest.mark.parametrize("reachable", [True, False])
def test_healthz_reports_the_background_reading(service, reachable) -> None:
    main, client, monkeypatch = service
    monkeypatch.setitem(main._trellis, "reachable", reachable)
    monkeypatch.setitem(main._trellis, "checked_at", time.time() - 4)

    response = client.get("/healthz")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["trellis_reachable"] is reachable
    assert body["queue_depth"] == 0
    assert 3 <= body["trellis_checked_age_s"] <= 6, "staleness is reported, not hidden"


def test_the_reachability_probe_runs_in_the_background(isolated_main) -> None:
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


@pytest.fixture()
def operation_process(monkeypatch):
    import subprocess
    from unittest.mock import Mock

    # Even a validation regression must never spawn or signal a real worker.
    process = Mock()
    process.launch = Mock(name="launch", side_effect=AssertionError("unexpected worker launch"))
    monkeypatch.setattr(os, "killpg", process.killpg)
    monkeypatch.setattr(subprocess, "Popen", process.launch)
    return process


@pytest.mark.parametrize("case, status", [
    ("rotation", 400), ("malformed", 400), ("operation", 400), ("strength", 400),
    ("suffix", 400), ("empty", 413), ("oversized", 413),
])
def test_operation_http_validation(service, operation_process, tmp_path, case, status):
    main, client, _ = service
    data = {
        "rotation": {"operation": "orient", "rotation": '{"axis":"x","degrees":45}'},
        "malformed": {"operation": "orient", "rotation": "{"},
        "operation": {"operation": "unknown"},
        "strength": {"operation": "smooth", "strength": "unknown"},
    }.get(case, {"operation": "smooth"})
    source = tmp_path / ("input.obj" if case == "suffix" else "input.stl")
    with source.open("w+b") as upload:
        if case == "oversized":
            upload.truncate(64 * 1024 * 1024 + 1)
        elif case != "empty":
            upload.write(b"input")
        upload.seek(0)
        response = client.post("/operations", files={"mesh": (source.name, upload)}, data=data)
    assert response.status_code == status
    operation_process.launch.assert_not_called()
    operation_process.killpg.assert_not_called()
    assert not main.jobs.surface_work_lock.locked()


@pytest.mark.parametrize("outcome, status", [("success", 200), ("failure", 422), ("timeout", 504)])
def test_operation_http_worker(service, operation_process, tmp_path, outcome, status):
    import base64
    import json
    import signal
    import subprocess
    from unittest.mock import call
    import trimesh

    main, client, _ = service
    source = tmp_path / "original.glb"
    original = trimesh.creation.box().export(file_type="glb")
    source.write_bytes(original)
    baseline = trimesh.creation.box().export(file_type="stl")
    edited = trimesh.creation.box(extents=[1, 2, 3]).export(file_type="stl")
    report = {"operation": "smooth", "strength": "light", "can_save": True}

    def launch(command, **options):
        assert main.jobs.surface_work_lock.locked()
        assert options["start_new_session"] is True
        assert command[1:3] == ["-m", "app.operations"]
        assert command[6:] == ["smooth", "light", "null"]
        uploaded, output, metadata = map(Path, command[3:6])
        assert uploaded.suffix == ".glb" and uploaded.read_bytes() == original
        if outcome != "timeout":
            # Even complete outputs must be refused after a nonzero exit.
            (output.parent / "baseline.stl").write_bytes(baseline)
            output.write_bytes(edited)
            metadata.write_text(json.dumps(report))

        def wait(timeout=None):
            assert main.jobs.surface_work_lock.locked()
            assert uploaded.read_bytes() == original
            if timeout is not None and outcome == "timeout":
                raise subprocess.TimeoutExpired("fixture", timeout)
            operation_process.returncode = int(outcome == "failure")
            return operation_process.returncode

        operation_process.wait.side_effect = wait
        return operation_process

    operation_process.pid = 12345
    operation_process.launch.side_effect = launch

    with source.open("rb") as upload:
        response = client.post("/operations", files={"mesh": (source.name, upload)},
                               data={"operation": "smooth", "strength": "light"})
    assert response.status_code == status
    if outcome == "success":
        body = response.json()
        assert base64.b64decode(body["source_stl"], validate=True) == baseline
        assert base64.b64decode(body["stl"], validate=True) == edited
        assert body["report"] == report
    else:
        assert "original retained" in response.json()["detail"]
    assert source.read_bytes() == original
    operation_process.launch.assert_called_once()
    assert operation_process.method_calls == [
        call.wait(timeout=180), call.killpg(operation_process.pid, signal.SIGKILL), call.wait(),
    ]
    assert not main.jobs.surface_work_lock.locked()
    assert client.get("/healthz").status_code == 200


def test_mesh_operation_refuses_during_conditioning_without_blocking_health(service, operation_process):
    main, client, _ = service
    with main.jobs.surface_work_lock:
        response = client.post('/operations', files={'mesh': ('input.stl', b'mesh')}, data={'operation': 'smooth'})
        assert response.status_code == 429
        assert client.get('/livez').status_code == 200
    operation_process.launch.assert_not_called()
    operation_process.killpg.assert_not_called()
    assert not main.jobs.surface_work_lock.locked()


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
