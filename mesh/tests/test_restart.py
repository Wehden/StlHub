"""Fresh-process recovery probes. All provider calls are disabled."""
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

MESH = str(Path(__file__).resolve().parents[1])
COMMON = '''import os,json
from pathlib import Path
from app import jobs
jobs.WORK_ROOT=Path(os.environ["MESH_WORK_ROOT"])
jobs.ensure_worker=lambda:None
'''


def child(root, code):
    result = subprocess.run([sys.executable, '-c', COMMON + code], text=True,
                            capture_output=True, timeout=20,
                            env=dict(os.environ, PYTHONPATH=MESH, MESH_WORK_ROOT=str(root),
                                     TRELLIS_URL='http://127.0.0.1:9'))
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


@pytest.mark.parametrize('state,collected', [('queued', False), ('running', False), ('done', False), ('done', True)])
def test_fresh_process_recovers_accepted_job(tmp_path, state, collected):
    before = child(tmp_path, f'''
j=jobs.submit(b"reference", "input.png")
j.status={state!r}
if j.status=="running": j.remote_started=True
j.collected={collected!r}
if j.status=="done": j.stl_path.write_bytes(b"completed STL fixture")
jobs._persist(j)
print(json.dumps(j.as_dict()))
''')
    after = child(tmp_path, f'''
from fastapi.testclient import TestClient
from app.main import app
client=TestClient(app)
r=client.get("/jobs/{before['job_id']}")
print(json.dumps({{"http":r.status_code,"job":r.json(),"activity":jobs.activity(),
"stl_status":client.get("/jobs/{before['job_id']}/stl").status_code}}))
''')
    assert after['http'] == 200
    assert after['job']['job_id'] == before['job_id']
    assert after['job']['status'] == ('error' if state == 'running' else state)
    if state == 'running':
        assert after['activity']['recovery_held']
        assert after['job']['stage'] == 'interrupted'
        assert not after['job']['retry_safe']
    if state == 'done':
        assert after['stl_status'] == 200
        assert after['activity']['uncollected'] == int(not collected)


def test_corrupt_journal_fails_closed(tmp_path):
    folder = tmp_path / 'broken'
    folder.mkdir()
    (folder / 'job.json').write_text('{')
    result = child(tmp_path, '''
try: jobs.recover()
except Exception: print(json.dumps({"failed_closed": True}))
else: print(json.dumps({"failed_closed": False}))
''')
    assert result['failed_closed']


def test_partial_unaccepted_write_is_not_recovered(tmp_path):
    folder = tmp_path / 'partial'
    folder.mkdir()
    (folder / 'job.json.tmp').write_text('{')
    assert child(tmp_path, 'print(json.dumps(jobs.activity()))')['active'] == 0


def test_journal_failure_does_not_acknowledge_or_enqueue(tmp_path):
    result = child(tmp_path, '''
def disk_full(job): raise OSError("disk full")
jobs._persist=disk_full
try: jobs.submit(b"reference", "ref.png")
except OSError: pass
print(json.dumps({"jobs":len(jobs._jobs),"queued":jobs.queue_depth()}))
''')
    assert result == {'jobs': 0, 'queued': 0}


def test_deleted_queued_job_is_not_replayed_after_restart(tmp_path):
    before=child(tmp_path, '''
j=jobs.submit(b"reference","ref.png")
jobs.abandon(j.job_id)
print(json.dumps({"id":j.job_id}))
''')
    after=child(tmp_path, f'''
jobs.recover()
j=jobs.get({before['id']!r})
print(json.dumps({{"status":j.status,"queued":jobs.queue_depth(),"retry_safe":j.as_dict()['retry_safe'],"collected":j.collected}}))
''')
    assert after=={'status':'error','queued':0,'retry_safe':False,'collected':True}


def test_uncollected_results_are_not_reaped(tmp_path):
    result=child(tmp_path, '''
j=jobs.submit(b"reference","ref.png")
j.status="done";j.finished_at=1
j.stl_path.write_bytes(b"output")
jobs._persist(j)
jobs._reap()
before=j.stl_path.exists()
jobs.acknowledge(j.job_id)
jobs._reap()
print(json.dumps({"preserved":before,"removed_after_ack":not j.dir.exists()}))
''')
    assert result=={'preserved':True,'removed_after_ack':True}


def test_submit_retry_uses_same_durable_id_and_rejects_different_input(tmp_path):
    result=child(tmp_path, '''
key="00000000-0000-4000-8000-000000000001"
a=jobs.submit(b"reference","ref.png",request_id=key)
b=jobs.submit(b"reference","ref.png",request_id=key)
try: jobs.submit(b"different","ref.png",request_id=key)
except ValueError: refused=True
else: refused=False
print(json.dumps({"same":a.job_id==b.job_id,"queued":jobs.queue_depth(),"refused":refused}))
''')
    assert result=={'same':True,'queued':1,'refused':True}


def test_interrupted_conditioning_does_not_hold_a_finished_gpu_session(tmp_path):
    before=child(tmp_path, '''
j=jobs.submit(b"reference","ref.png")
j.status="running";j.remote_finished=True
jobs._persist(j)
print(json.dumps({"id":j.job_id}))
''')
    result=child(tmp_path, f'''
jobs.recover()
print(json.dumps({{"held":jobs.recovery_held(),"retry_safe":jobs.get({before['id']!r}).as_dict()['retry_safe']}}))
''')
    assert result=={'held':False,'retry_safe':True}


@pytest.mark.parametrize('failure,held', [('connect', False), ('deadline', False), ('submit', True), ('result', True), ('preprocess', True)])
def test_provider_failure_queue_and_restart(tmp_path, failure, held):
    result = child(tmp_path, f'''
from app import trellis
class Stop(BaseException): pass
calls=[]
durable=[]
class Remote:
    def result(self, timeout):
        if {failure!r} == 'result': raise TimeoutError('reply lost')
        return 'prepared.png'
    def cancel(self): pass
class Client:
    def submit(self, api_name, **kwargs):
        journal=json.loads((first.dir/'job.json').read_text())
        durable.append(journal['remote_started'])
        calls.append(api_name)
        if {failure!r} == 'submit' or ({failure!r} == 'preprocess' and api_name == '/preprocess_image_1'):
            raise ConnectionError('transport lost')
        return Remote()
def client():
    if {failure!r} == 'connect': raise ConnectionError('provider unavailable')
    return Client()
trellis._client=client
if {failure!r} == 'deadline': trellis.TRELLIS_TIMEOUT_S=-1
first=jobs.submit(b'reference','ref.png')
second=jobs.submit(b'reference','ref.png')
get=jobs._pending.get
def bounded_get(*args, **kwargs):
    if jobs._pending.empty(): raise Stop()
    return get(*args, **kwargs)
jobs._pending.get=bounded_get
jobs.time.sleep=lambda _: (_ for _ in ()).throw(Stop())
try: jobs._run_forever()
except Stop: pass
print(json.dumps({{'first':first.as_dict(),'second':second.as_dict(),'held':jobs.recovery_held(),'calls':calls,'durable':durable}}))
''')
    assert result['held'] == held
    assert result['first']['retry_safe'] == (not held)
    assert result['second']['status'] == ('queued' if held else 'error')
    if not held:
        assert result['calls'] == []
    assert result['durable'] == ([True] * len(result['calls']))
    if held:
        assert result['calls'][0] == '/start_session'
    after = child(tmp_path, 'print(json.dumps(jobs.activity()))')
    assert after['recovery_held'] == held
    assert after['active'] == int(held)


@pytest.mark.parametrize('artifact', ['reference.png', 'model.stl', 'job.reaped'])
def test_restart_during_collected_job_reap(tmp_path, artifact):
    child(tmp_path, f'''
j=jobs.submit(b'reference','ref.png')
j.status='done';j.finished_at=1;j.collected=True
j.stl_path.write_bytes(b'output')
jobs._persist(j)
class Crash(BaseException): pass
unlink=Path.unlink
def interrupted_unlink(path, *args, **kwargs):
    unlink(path, *args, **kwargs)
    if path.name == {artifact!r}: raise Crash()
Path.unlink=interrupted_unlink
try: jobs._reap()
except Crash: pass
print(json.dumps({{'id':j.job_id}}))
''')
    result = child(tmp_path, 'print(json.dumps(jobs.activity()))')
    assert result == {'active': 0, 'uncollected': 0, 'recovery_held': False}


@pytest.mark.parametrize('started', [False, True, None])
def test_restart_respects_durable_session_boundary(tmp_path, started):
    child(tmp_path, f'''
j=jobs.submit(b'reference','ref.png')
j.status='running';j.remote_started={started!r}
jobs._persist(j)
if j.remote_started is None:
    journal=j.dir/'job.json'
    data=json.loads(journal.read_text());data.pop('remote_started')
    journal.write_text(json.dumps(data))
print(json.dumps(j.as_dict()))
''')
    result=child(tmp_path, 'print(json.dumps(jobs.activity()))')
    assert result['recovery_held'] == (started is not False)


@pytest.mark.parametrize('artifact', ['reference.png', 'model.stl'])
def test_uncollected_missing_artifact_still_fails_closed(tmp_path, artifact):
    child(tmp_path, f'''
j=jobs.submit(b'reference','ref.png')
j.status='done';j.finished_at=1
j.stl_path.write_bytes(b'output');jobs._persist(j)
(j.dir/{artifact!r}).unlink()
print(json.dumps(j.as_dict()))
''')
    result=child(tmp_path, '''
try: jobs.recover()
except ValueError: print(json.dumps({'failed_closed':True}))
else: print(json.dumps({'failed_closed':False}))
''')
    assert result['failed_closed']


def test_restart_after_reap_marker_before_artifact_deletion(tmp_path):
    before=child(tmp_path, '''
j=jobs.submit(b'reference','ref.png')
j.status='done';j.finished_at=1;j.collected=True
j.stl_path.write_bytes(b'output');jobs._persist(j)
class Crash(BaseException): pass
def crash(directory): raise Crash()
jobs._remove_reaped=crash
try: jobs._reap()
except Crash: pass
print(json.dumps({'marked':(j.dir/'job.reaped').exists(),'input':j.image_path.exists(),'output':j.stl_path.exists()}))
''')
    assert before == {'marked':True,'input':True,'output':True}
    assert child(tmp_path, 'print(json.dumps(jobs.activity()))')['active'] == 0
    assert not list(tmp_path.glob('*/job.reaped'))


def test_reap_commit_failure_preserves_artifacts_and_closes_admission(tmp_path):
    result=child(tmp_path, '''
j=jobs.submit(b'reference','ref.png')
j.status='done';j.finished_at=1;j.collected=True
j.stl_path.write_bytes(b'output');jobs._persist(j)
def disk_error(*args): raise OSError('disk error')
jobs.os.replace=disk_error
jobs._reap()
try: jobs.submit(b'new','ref.png')
except RuntimeError: refused=True
else: refused=False
print(json.dumps({'input':j.image_path.exists(),'output':j.stl_path.exists(),'refused':refused}))
''')
    assert result == {'input':True,'output':True,'refused':True}


@pytest.mark.parametrize('interrupted', [False, True])
def test_failed_job_collection_cleanup_and_reconciliation(tmp_path, interrupted):
    before=child(tmp_path, f'''
j=jobs.submit(b'reference','ref.png')
j.status='error';j.stage={'interrupted' if interrupted else 'failed'!r};j.finished_at=1
(j.dir/'reconstruction.glb').write_bytes(b'partial')
jobs._persist(j)
jobs.acknowledge(j.job_id)
jobs._reap()
retained=j.dir.exists()
if {interrupted!r}:
    jobs.reconcile(j.job_id)
    jobs._reap()
print(json.dumps({{'retained_until_reconciled':retained,'removed':not j.dir.exists()}}))
''')
    assert before == {'retained_until_reconciled':interrupted,'removed':True}
    assert child(tmp_path, 'print(json.dumps(jobs.activity()))') == {'active':0,'uncollected':0,'recovery_held':False}


@pytest.mark.parametrize('started,finished', [(False,False),(True,False),(True,True)])
def test_recovered_abandoned_job_is_collected_and_reaped_after_reconciliation(tmp_path, started, finished):
    before=child(tmp_path, f'''
j=jobs.submit(b'reference','ref.png')
j.status='running';j.remote_started={started!r};j.remote_finished={finished!r}
jobs.abandon(j.job_id)
(j.dir/'reconstruction.glb').write_bytes(b'partial')
print(json.dumps({{'id':j.job_id,'collected':j.collected}}))
''')
    assert not before['collected']
    after=child(tmp_path, f'''
j=jobs.get({before['id']!r})
collected=j.collected
j.finished_at=1;jobs._persist(j)
jobs._reap()
retained=j.dir.exists()
if jobs.recovery_held():
    jobs.reconcile(j.job_id)
    jobs._reap()
print(json.dumps({{'collected':collected,'retained':retained,'removed':not j.dir.exists()}}))
''')
    assert after == {'collected':True,'retained':started and not finished,'removed':True}


def test_durable_running_job_reattaches_instead_of_losing_identity(tmp_path):
    before = child(tmp_path, '''
from app import durable_trellis
j=jobs.submit(b"reference", "input.png")
j.provider_state=durable_trellis.initial_state(j.job_id,"http://recorded-provider")
j.provider_state["submitted"]=True
j.status="running";j.remote_started=True
jobs._persist(j)
print(json.dumps({"id":j.job_id,"state":j.provider_state}))
''')
    after = child(tmp_path, f'''
jobs.recover()
j=jobs.get({before['id']!r})
print(json.dumps({{"status":j.status,"state":j.provider_state,"held":jobs.recovery_held(),"queued":jobs.queue_depth()}}))
''')
    assert after == {'status': 'queued', 'state': before['state'], 'held': False, 'queued': 1}


def test_deletion_and_duplicate_wait_for_surface_admission(tmp_path):
    result = child(tmp_path, '''
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from app import durable_trellis
entered, release = Event(), Event()
checks = []
def pause(job_id, url):
    checks.append(job_id)
    entered.set()
    assert release.wait(3)
    return durable_trellis.initial_state(job_id, url, "surface-v1")
durable_trellis.admission_state = pause
key = "00000000-0000-4000-8000-000000000004"
with ThreadPoolExecutor(3) as pool:
    first = pool.submit(jobs.submit, b"image", "ref.png", request_id=key)
    assert entered.wait(3)
    duplicate = pool.submit(jobs.submit, b"image", "ref.png", request_id=key)
    deletion = pool.submit(jobs.abandon, key)
    assert not deletion.done()
    release.set()
    deletion.result()
    assert first.result() is duplicate.result()
    job = jobs.get(key)
    print(json.dumps([len(checks), job.abandoned, job.status, job.provider_state["export_mode"]]))
''')
    assert result == [1, True, "error", "surface-v1"]


@pytest.mark.parametrize("mode", [None, "surface-v1"])
@pytest.mark.parametrize("deleted_before_restart", [True, False, "withdraw"])
def test_abandoned_reconnect_waits_for_matching_stop(tmp_path, mode, deleted_before_restart):
    identity = child(tmp_path, f'''
from app import durable_trellis
j = jobs.submit(b"reference", "input.png")
j.provider_state = durable_trellis.initial_state(j.job_id, "http://recorded-provider", {mode!r})
j.provider_state["submitted"] = True
j.status, j.remote_started = "running", True
j.abandoned = {deleted_before_restart is True!r}
jobs._persist(j)
if {deleted_before_restart == "withdraw"!r}:
    jobs.withdraw(j.job_id)
print(json.dumps(j.job_id))
''')
    result = child(tmp_path, f'''
import httpx, threading
from app import durable_trellis
j = jobs.get({identity!r})
if not j.abandoned:
    jobs.abandon(j.job_id)
assert j.abandoned and not j.collected and jobs.activity()["active"] == 1
calls = []
def dispatch(req):
    calls.append([req.method, req.url.path, jobs.activity()["active"], j.collected])
    if len(calls) == 1:
        return httpx.Response(404)
    settings = dict(execution_id=j.provider_state["execution_id"], kind="stl_reference",
                    seed=j.seed, resolution=int(j.resolution), ss_sampling_steps=j.ss_sampling_steps,
                    decimation_target=j.decimation_target, texture_size=1024)
    if "export_mode" in j.provider_state:
        settings["export_mode"] = j.provider_state["export_mode"]
    return httpx.Response(200, json=dict(execution_id=settings["execution_id"], settings=settings,
                                        status="interrupted", stopped=True))
client = httpx.Client
httpx.Client = lambda **kw: client(transport=httpx.MockTransport(dispatch), **kw)
durable_trellis.POLL_S = 0
threading.Thread(target=jobs._run_forever, daemon=True).start()
jobs._pending.join()
print(json.dumps([calls, j.collected, j.remote_finished, j.as_dict()["retry_safe"], jobs.activity()]))
''')
    call = ['GET', f'/cfd/jobs/stlhub-{identity}-0', 1, False]
    assert result == [[call, call], True, True, False, {'active': 0, 'uncollected': 0, 'recovery_held': False}]


@pytest.mark.parametrize("admit_first", [False, True])
def test_withdrawal_survives_worker_restart_and_reaping(tmp_path, admit_first):
    key = "5cbba10b-9083-43bb-9d54-44c657d3bd01"
    response = child(tmp_path, f'''
from fastapi.testclient import TestClient
from app.main import app
client = TestClient(app)
key = "{key}"
if {admit_first}:
    jobs.submit(b"input", "in.png", request_id=key)
assert client.get("/activity").json()["withdrawal_version"] == 1
preflight = client.delete("/jobs/" + key)
receipt = client.post("/jobs/" + key + "/withdraw")
print(json.dumps([preflight.json(), receipt.status_code, receipt.json()]))
''')
    assert response == [dict(ok=True, withdrawal_version=1), 200,
                        dict(withdrawn=True, job_id=key, withdrawal_version=1)]
    child(tmp_path, f'''
key = "{key}"
j = jobs.get(key)
if {admit_first}:
    assert j.abandoned and j.collected and j.status == "error"
    assert jobs.submit(b"input", "in.png", request_id=key) is j
    try:
        jobs.submit(b"other", "in.png", request_id=key)
        raise AssertionError("accepted changed image")
    except ValueError:
        pass
    j.finished_at = 1
    jobs._reap()
else:
    assert j is None
jobs.withdraw(key)
print("true")
''')
    assert child(tmp_path, f'''
from fastapi.testclient import TestClient
from app.main import app
client = TestClient(app)
def unexpected(*args):
    raise AssertionError("unexpected provider capability check")
jobs.durable_trellis.admission_state = unexpected
key = "{key}"
for replay in (key, key.upper(), key.replace("-", "")):
    res = client.post("/jobs", files=dict(image=("a.png", b"input")), data=dict(request_id=replay))
    assert res.status_code == 409, res.text
assert jobs.get(key) is None and not (jobs.WORK_ROOT / key).exists()
print(json.dumps([jobs.queue_depth(), jobs.activity()]))
''') == [0, dict(active=0, uncollected=0, recovery_held=False)]


def test_withdrawal_recovers_crash_before_legacy_journal_update(tmp_path):
    key = child(tmp_path, '''
j = jobs.submit(b"image", "old.png")
assert len(j.job_id) == 32
def fail(job):
    raise OSError("crash after marker")
jobs._write_journal = fail
try:
    jobs.withdraw(str(jobs.uuid.UUID(j.job_id)))
    raise AssertionError("confirmed uncertain write")
except OSError:
    pass
print(json.dumps(j.job_id))
''')
    assert child(tmp_path, f'''
key = "{key}"
j = jobs.get(key)
assert j.collected and j.abandoned and j.status == "error"
jobs.withdraw(key)
j.finished_at = 1
jobs._reap()
try:
    jobs.submit(b"image", "old.png", request_id=key)
    raise AssertionError("admitted canonical alias")
except ValueError:
    pass
print(json.dumps([jobs.queue_depth(), jobs.activity()["active"]]))
''') == [0, 0]


def test_bad_withdrawal_keys_and_storage_errors_do_not_acknowledge(tmp_path):
    assert child(tmp_path, '''
from fastapi.testclient import TestClient
from app.main import app
client = TestClient(app)
key = str(jobs.uuid.uuid4())
assert client.post("/jobs/corrupt/withdraw").status_code == 400
assert client.post("/jobs/" + key + "/withdraw", json=dict(job_id=key)).status_code == 400
assert jobs.submit(b"reference", "in.png", request_id=key).status == "queued"
jobs.recover()
def fail(*args):
    raise OSError("fsync failed")
jobs.os.fsync = fail
res = client.post("/jobs/" + key + "/withdraw")
print(json.dumps(res.status_code))
''') == 503
