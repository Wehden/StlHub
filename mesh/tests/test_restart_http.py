"""Real HTTP, OS process termination, and persistent input/output checks."""
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
from contextlib import contextmanager

import httpx
import pytest

MESH = Path(__file__).resolve().parents[1]
RELEASE_TOKEN = 'fixture-token-' + 'x' * 32


@contextmanager
def server(root, **options):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    env = dict(os.environ, PYTHONPATH=os.pathsep.join([str(MESH), str(MESH/'tests/fixtures')]),
               MESH_WORK_ROOT=str(root/'work'), RELEASE_CONTROL_TOKEN=RELEASE_TOKEN, **options)
    with (root/f'server-{time.time_ns()}.log').open('w') as log:
        process = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'restart_server:app', '--host', '127.0.0.1', '--port', str(port)], env=env, stdout=log, stderr=log)
        try:
            with httpx.Client(base_url=f'http://127.0.0.1:{port}', timeout=2) as client:
                deadline=time.monotonic()+15
                while True:
                    try:
                        if client.get('/livez').status_code==200: break
                    except httpx.HTTPError: pass
                    assert process.poll() is None, 'fixture process exited; inspect server log'
                    assert time.monotonic()<deadline
                    time.sleep(0.05)
                yield client, process
        finally:
            if process.poll() is None: process.kill()
            process.wait(timeout=5)


def wait_job(client, job_id, status, stage=None):
    deadline=time.monotonic()+10
    while time.monotonic()<deadline:
        body=client.get('/jobs/'+job_id).json()
        if body.get('status')==status and (stage is None or body.get('stage')==stage): return body
        time.sleep(0.05)
    raise AssertionError(body)


def test_job_admission_and_replay(tmp_path):
    request_id = '00000000-0000-4000-8000-000000000001'
    image = b'fixture!'
    with server(tmp_path, FIXTURE_NO_WORKER='1', MAX_UPLOAD_BYTES=str(len(image))) as (client, _):
        def submit(content, resolution='512'):
            return client.post('/jobs', files={'image': ('ref.png', content, 'image/png')},
                               data={'request_id': request_id, 'resolution': resolution, 'seed': 7})

        accepted = submit(image)
        assert accepted.status_code == 202
        assert accepted.json()['job_id'] == request_id
        assert accepted.json()['status'] == 'queued'
        journal = tmp_path / 'work' / request_id / 'job.json'
        saved = json.loads(journal.read_text())
        assert saved['job_id'] == request_id
        assert saved['resolution'] == '512' and saved['seed'] == 7

        replay = submit(image)
        assert replay.status_code == 202
        assert replay.json() == accepted.json()
        assert submit(b'changed!').status_code == 409
        assert submit(image, resolution='1024').status_code == 409
        assert submit(b'').status_code == 400
        assert submit(image, resolution='513').status_code == 400
        assert submit(image + b'!').status_code == 413

        status = client.get('/jobs/' + request_id)
        assert status.status_code == 200
        assert status.json() == accepted.json()
        assert client.get('/jobs/unknown').status_code == 404
        assert client.get('/activity').json()['active'] == 1
        assert client.get('/healthz').json()['queue_depth'] == 1
        assert list((tmp_path / 'work').glob('*/job.json')) == [journal]
        assert json.loads(journal.read_text()) == saved
        assert (journal.parent / saved['image_path']).read_bytes() == image


def _check_abandonment(client, job_id):
    job = '/jobs/' + job_id
    assert client.get('/activity').json()['active'] == 1
    for route in ('stl', 'original'):
        assert client.get(f'/jobs/unknown/{route}').status_code == 404
        assert client.get(f'{job}/{route}').status_code == 409
    assert client.post(job + '/ack').status_code == 409
    assert client.get(job).json()['status'] == 'queued'
    assert client.delete(job).status_code == 200
    cancelled = client.get(job).json()
    assert cancelled['status'] == 'error' and cancelled['stage'] == 'cancelled'
    assert cancelled['retry_safe'] is False
    assert client.get('/activity').json()['active'] == 0


def _read_artifacts(client, job_id):
    contents = {}
    for route, media_type in (('stl', 'model/stl'), ('original', 'model/gltf-binary')):
        result = client.get(f'/jobs/{job_id}/{route}')
        assert result.status_code == 200
        assert result.headers['content-type'] == media_type
        contents[route] = result.content
    return contents


@pytest.mark.parametrize('phase', ['queued', 'running', 'done', 'collected'])
def test_http_job_and_artifact_survive_process_replacement(tmp_path, phase):
    options={'FIXTURE_NO_WORKER':'1'} if phase=='queued' else {'FIXTURE_HOLD':'1'} if phase=='running' else {}
    with server(tmp_path, **options) as (client, process):
        response=client.post('/jobs', files={'image':('ref.png',b'fixture image','image/png')})
        assert response.status_code==202
        job_id=response.json()['job_id']
        target='done' if phase=='collected' else phase
        wait_job(client,job_id,target,stage='fixture GPU running' if phase=='running' else None)
        reconcile = f'/jobs/{job_id}/reconcile'
        authorized = {'Authorization': 'Bearer ' + RELEASE_TOKEN}
        if phase == 'running':
            assert client.post(reconcile, headers=authorized).status_code == 409
        checksum = None
        if target == 'done':
            root = tmp_path / 'work' / job_id
            paths = {'stl': root / 'model.stl', 'original': root / 'reconstruction.glb'}
            expected = {route: path.read_bytes() for route, path in paths.items()}
            assert len(expected['stl']) > 84 and expected['original'].startswith(b'glTF')
            assert _read_artifacts(client, job_id) == expected
            checksum = hashlib.sha256(expected['stl']).hexdigest()
            assert client.get('/activity').json()['uncollected'] == 1
            if phase == 'collected':
                assert client.post(f'/jobs/{job_id}/ack').status_code == 200
                assert client.get('/activity').json()['uncollected'] == 0
        old_pid=process.pid
    with server(tmp_path,FIXTURE_NO_WORKER='1') as (client,process):
        assert process.pid != old_pid
        response=client.get('/jobs/'+job_id)
        assert response.status_code==200
        if phase=='running':
            assert response.json()['stage']=='interrupted'
            assert client.get('/activity').json()['recovery_held']
            # No replay happens before an operator confirms remote termination.
            assert not response.json()['retry_safe']
            assert client.get('/healthz').json()['queue_depth'] == 0
            fresh = client.post('/jobs', files={'image': ('new.png', b'new image', 'image/png')})
            assert fresh.status_code == 503
            member = {'X-Laminarauth-Identity': 'member@example.com',
                      'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main'}
            for headers in ({}, {'Authorization': 'Bearer ' + 'z' * 32}, member):
                assert client.post(reconcile, headers=headers).status_code == 403
                assert client.get('/activity').json()['recovery_held']
                assert not client.get('/jobs/' + job_id).json()['retry_safe']
            assert client.get('/healthz').json()['queue_depth'] == 0
            assert client.post(reconcile, headers=authorized).status_code == 200
            assert client.get('/activity').json()['recovery_held'] is False
            assert client.get('/jobs/' + job_id).json()['retry_safe'] is True
        if phase == 'queued':
            assert response.json()['status'] == 'queued'
            _check_abandonment(client, job_id)
        if target == 'done':
            assert response.json()['status'] == 'done'
            restored = _read_artifacts(client, job_id)
            assert hashlib.sha256(restored['stl']).hexdigest() == checksum
            assert restored == expected
            assert client.get('/activity').json()['uncollected'] == int(phase != 'collected')
            # Only remove completed fixture files after verifying persistence.
            for route, path in paths.items():
                path.unlink()
                assert client.get(f'/jobs/{job_id}/{route}').status_code == 410
        (tmp_path/'receipt.json').write_text(json.dumps({'old_pid':old_pid,'new_pid':process.pid,'phase':phase,'job':job_id,'sha256':checksum}))


def test_durable_provider_work_survives_mesh_kill_without_duplicate_submit(tmp_path):
    """A real mesh process dies while a separate provider still owns the work."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    import re
    import threading
    import trimesh
    artifact = trimesh.creation.box().export(file_type='glb')
    accepted = []
    completed = threading.Event()

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_): pass
        def reply(self, value, raw=False):
            body = value if raw else json.dumps(value).encode()
            self.send_response(200); self.send_header('Content-Length', str(len(body)))
            self.end_headers(); self.wfile.write(body)
        def record(self):
            request = accepted[0]
            return {'execution_id': request['execution_id'], 'settings': request,
                    'status': 'succeeded' if completed.is_set() else 'running',
                    'phase': 'complete' if completed.is_set() else 'image_to_3d',
                    'stopped': completed.is_set(), 'artifacts': {'glb': {
                        'sha256': hashlib.sha256(artifact).hexdigest(), 'bytes': len(artifact)}}}
        def do_POST(self):
            data = self.rfile.read(int(self.headers['Content-Length']))
            accepted.append(json.loads(re.search(rb'\{"execution_id"[^\r\n]+\}', data)[0]))
            self.reply(self.record())
        def do_GET(self):
            self.reply(artifact, raw=True) if self.path.endswith('/glb') else self.reply(self.record())

    provider = ThreadingHTTPServer(('127.0.0.1', 0), Provider)
    thread = threading.Thread(target=provider.serve_forever, daemon=True); thread.start()
    options = {'TRELLIS_PROTOCOL': 'durable-v1', 'TRELLIS_URL': f'http://127.0.0.1:{provider.server_port}'}
    try:
        with server(tmp_path, **options) as (client, process):
            response = client.post('/jobs', files={'image': ('ref.png', b'fixture image', 'image/png')})
            assert response.status_code == 202
            identity = response.json()['job_id']
            wait_job(client, identity, 'running', 'GPU image_to_3d; retaining the same execution')
            assert len(accepted) == 1
            old_pid = process.pid
        with server(tmp_path, **options) as (client, process):
            assert process.pid != old_pid
            wait_job(client, identity, 'running', 'GPU image_to_3d; retaining the same execution')
            assert len(accepted) == 1
            completed.set()
            wait_job(client, identity, 'done')
            assert client.get(f'/jobs/{identity}/stl').status_code == 200
            assert len(accepted) == 1
            assert client.get('/activity').json()['recovery_held'] is False
    finally:
        provider.shutdown(); provider.server_close(); thread.join()
