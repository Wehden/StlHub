"""Offline transport and cleanup tests. The executable is always a local fixture."""
import hashlib
from pathlib import Path
import struct
import subprocess
import sys
import threading

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent))
import pilot
from worker import read_model


def model():
    return b"!"*80 + struct.pack("<I12fH", 1, 1,0,0, -5,1,3, 4,0,3, 1,2,13, 444)


def test_strip_untrusted_stl_fields_and_drop_to_bed(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    result = read_model(model())
    assert result.shape == (1,3,3)
    assert result[0,0].tolist() == [-5,1,0]
    assert result[0,2].tolist() == [1,2,10]
    saved = Path("model.stl").read_bytes()
    assert saved[:80] == bytes(80)
    assert saved[84:96] == bytes(12)
    assert saved[-2:] == bytes(2)
    for data in (model()[:-1], model()+b"tail", model()[:96]+struct.pack("<f", float("nan"))+model()[100:],
                 model()[:96]+struct.pack("<f", 500)+model()[100:]):
        with pytest.raises(ValueError):
            read_model(data)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(pilot, "token", "t"*33)
    monkeypatch.setattr(pilot, "engine", Path(sys.executable))
    with TestClient(pilot.app) as client:
        yield client


def post(client, token="t"*33, data=None):
    return client.post("/slice", content=data or model(), headers={
        "Authorization": "Bearer "+token, "X-STL-SHA256": hashlib.sha256(model()).hexdigest()})


def test_auth_hash_overload_and_recovery(monkeypatch, client):
    started = threading.Event()
    release = threading.Event()

    def run(data):
        assert data == model()
        started.set()
        assert release.wait(5)
        return b"result"

    monkeypatch.setattr(pilot, "run", run)
    assert post(client, token="z"*33).status_code == 403
    assert post(client, data=b"wrong").status_code == 400
    result = []
    thread = threading.Thread(target=lambda: result.append(post(client)))
    thread.start()
    try:
        assert started.wait(5)
        assert post(client).status_code == 429
    finally:
        release.set()
        thread.join(5)
    assert result[0].content == b"result"
    assert "no-store" in result[0].headers["cache-control"]
    assert post(client).status_code == 200


def test_timeout_cleanup_and_invalid_output(monkeypatch, client, tmp_path):
    monkeypatch.setenv("PRIVATE_FIXTURE", "must not be visible")
    monkeypatch.setattr(pilot.tempfile, "tempdir", str(tmp_path))
    original = subprocess.Popen

    def launch(command, **kwargs):
        assert kwargs["start_new_session"] and "PRIVATE_FIXTURE" not in kwargs["env"]
        process = original([sys.executable, "-c", "import time;time.sleep(5)"], **kwargs)
        wait = process.wait
        process.wait = lambda timeout=None: wait(0.02 if timeout else None)
        return process

    monkeypatch.setattr(pilot.subprocess, "Popen", launch)
    assert post(client).status_code == 504
    assert not list(tmp_path.iterdir())
    monkeypatch.setattr(pilot.subprocess, "Popen", lambda command, **kw: original([sys.executable, "-c", "pass"], **kw))
    assert post(client).status_code == 422
    assert not list(tmp_path.iterdir())
    assert not pilot.busy.locked()
