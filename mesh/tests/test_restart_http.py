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

@contextmanager
def server(root, **options):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    env = dict(os.environ, PYTHONPATH=os.pathsep.join([str(MESH), str(MESH/'tests/fixtures')]),
               MESH_WORK_ROOT=str(root/'work'), RELEASE_CONTROL_TOKEN='fixture-token-'+'x'*32, **options)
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


@pytest.mark.parametrize('phase', ['queued', 'running', 'done', 'collected'])
def test_http_job_and_artifact_survive_process_replacement(tmp_path, phase):
    options={'FIXTURE_NO_WORKER':'1'} if phase=='queued' else {'FIXTURE_HOLD':'1'} if phase=='running' else {}
    with server(tmp_path, **options) as (client, process):
        response=client.post('/jobs', files={'image':('ref.png',b'fixture image','image/png')})
        assert response.status_code==202
        job_id=response.json()['job_id']
        target='done' if phase=='collected' else phase
        wait_job(client,job_id,target,stage='fixture GPU running' if phase=='running' else None)
        checksum=None
        if target=='done':
            result=client.get(f'/jobs/{job_id}/stl')
            assert result.status_code==200 and len(result.content)>84
            checksum=hashlib.sha256(result.content).hexdigest()
        if phase=='collected': assert client.post(f'/jobs/{job_id}/ack').status_code==200
        old_pid=process.pid
    with server(tmp_path,FIXTURE_NO_WORKER='1') as (client,process):
        assert process.pid != old_pid
        response=client.get('/jobs/'+job_id)
        assert response.status_code==200
        if phase=='running':
            assert response.json()['stage']=='interrupted'
            assert client.get('/activity').json()['recovery_held']
            assert client.post(f'/jobs/{job_id}/reconcile').status_code==403
            # No replay happens before an operator confirms remote termination.
            assert not response.json()['retry_safe']
        if checksum:
            assert hashlib.sha256(client.get(f'/jobs/{job_id}/stl').content).hexdigest()==checksum
            assert client.get('/activity').json()['uncollected']==int(phase!='collected')
        (tmp_path/'receipt.json').write_text(json.dumps({'old_pid':old_pid,'new_pid':process.pid,'phase':phase,'job':job_id,'sha256':checksum}))
