import hashlib
import json

import httpx
import pytest

from app import durable_trellis as durable


class EndProbe(BaseException):
    pass


def receipt(request, status='running', stopped=False):
    return {'execution_id': request['execution_id'], 'settings': request,
            'status': status, 'stopped': stopped, 'instance_id': 'provider-1',
            'phase': status, 'error': 'provider failed',
            'artifacts': {'glb': {'bytes': 3, 'sha256': hashlib.sha256(b'glb').hexdigest()}}}


def run(tmp_path, monkeypatch, handler, state=None, waits=0, abandoned=False):
    image = tmp_path / 'source.png'
    image.write_bytes(b'image')
    state = state or durable.initial_state('test', 'http://provider')
    calls, checkpoints = [], []
    real_client = httpx.Client
    def dispatch(request):
        calls.append((request.method, request.url.path))
        return handler(request)
    monkeypatch.setattr(durable.httpx, 'Client', lambda **kw: real_client(transport=httpx.MockTransport(dispatch), **kw))
    def sleep(_):
        nonlocal waits
        if waits <= 0:
            raise EndProbe()
        waits -= 1
    monkeypatch.setattr(durable.time, 'sleep', sleep)
    def execute():
        return durable.reconstruct(image, tmp_path / 'result.glb', state,
                                   checkpoint=lambda: checkpoints.append(json.loads(json.dumps(state))),
                                   progress=lambda *args: None, seed=0, resolution='1024',
                                   ss_sampling_steps=12, decimation_target=200000, retry_allowed=lambda: not abandoned)
    return execute, calls, checkpoints, state


def settings(identity='stlhub-test-0'):
    return dict(execution_id=identity, kind='stl_reference', seed=0, resolution=1024,
                ss_sampling_steps=12, decimation_target=200000, texture_size=1024)


@pytest.mark.parametrize('kind', ['404', 'network', 'running', 'queued', 'no-proof', 'wrong-id', 'wrong-settings', 'bool-seed', 'malformed'])
def test_ambiguous_receipt_never_retries(tmp_path, monkeypatch, kind):
    state = durable.initial_state('test', 'http://provider')
    state['submitted'] = True
    def handler(request):
        if kind == '404': return httpx.Response(404)
        if kind == 'network': raise httpx.ConnectError('offline')
        if kind == 'malformed': return httpx.Response(200, content=b'not json')
        r = receipt(settings(), 'failed', True)
        if kind in ('running', 'queued'): r['status'] = kind
        if kind == 'no-proof': r.pop('stopped')
        if kind == 'wrong-id': r['execution_id'] = 'another-job'
        if kind == 'bool-seed': r['settings']['seed'] = False
        if kind == 'wrong-settings': r['settings']['seed'] = 999
        return httpx.Response(200, json=r)
    execute, calls, checkpoints, state = run(tmp_path, monkeypatch, handler, state)
    with pytest.raises(EndProbe): execute()
    assert calls == [('GET', '/cfd/jobs/stlhub-test-0')]
    assert not checkpoints
    assert state['attempt'] == 0


def test_restart_collects_same_completed_execution_without_submission(tmp_path, monkeypatch):
    state = durable.initial_state('test', 'http://provider'); state['submitted'] = True
    def handler(request):
        return httpx.Response(200, content=b'glb') if request.url.path.endswith('/glb') else httpx.Response(200, json=receipt(settings(), 'succeeded', True))
    execute, calls, _, _ = run(tmp_path, monkeypatch, handler, state)
    assert execute().read_bytes() == b'glb'
    assert all(method == 'GET' for method, _ in calls)


@pytest.mark.parametrize('terminal', ['failed', 'interrupted'])
def test_confirmed_stop_allows_exactly_one_retry(tmp_path, monkeypatch, terminal):
    state = durable.initial_state('test', 'http://provider'); state['submitted'] = True
    def handler(request):
        identity = 'stlhub-test-1' if request.method == 'POST' else 'stlhub-test-0'
        return httpx.Response(200, json=receipt(settings(identity), terminal, True))
    execute, calls, checkpoints, state = run(tmp_path, monkeypatch, handler, state)
    with pytest.raises(durable.StoppedExecutionError): execute()
    assert calls == [('GET', '/cfd/jobs/stlhub-test-0'), ('POST', '/cfd/jobs')]
    assert checkpoints[0]['previous_stop']['execution_id'] == 'stlhub-test-0'
    assert checkpoints[0]['submitted'] is False
    assert checkpoints[1]['submitted'] is True
    assert state['attempt'] == 1


def test_uncertain_submit_is_durable_and_not_repeated(tmp_path, monkeypatch):
    def handler(request): raise httpx.ReadTimeout('response lost')
    execute, calls, checkpoints, state = run(tmp_path, monkeypatch, handler, waits=1)
    with pytest.raises(EndProbe): execute()
    assert calls == [('POST', '/cfd/jobs'), ('GET', '/cfd/jobs/stlhub-test-0')]
    assert checkpoints[0]['submitted'] is True


def test_bad_artifact_keeps_receipt_without_regenerating(tmp_path, monkeypatch):
    state = durable.initial_state('test', 'http://provider'); state['submitted'] = True
    def handler(request):
        return httpx.Response(200, content=b'bad') if request.url.path.endswith('/glb') else httpx.Response(200, json=receipt(settings(), 'succeeded', True))
    execute, calls, _, _ = run(tmp_path, monkeypatch, handler, state)
    with pytest.raises(EndProbe): execute()
    assert all(method == 'GET' for method, _ in calls)
    assert not (tmp_path / 'result.glb').exists()


def test_definitive_validation_rejection_is_reported_without_retry(tmp_path, monkeypatch):
    execute, calls, _, _ = run(tmp_path, monkeypatch, lambda _: httpx.Response(422, json={'detail': 'invalid image'}))
    with pytest.raises(durable.StoppedExecutionError, match='rejected'): execute()
    assert calls == [('POST', '/cfd/jobs')]


def test_defaults_keep_historical_payload_and_no_probe(monkeypatch, tmp_path):
    monkeypatch.delenv("STL_TRELLIS_EXPORT_MODE", raising=False)
    monkeypatch.setattr(httpx, "get", lambda *a, **kw: pytest.fail("unexpected capability check"))
    monkeypatch.setenv("TRELLIS_PROTOCOL", "gradio")
    assert durable.admission_state("test", "http://provider") is None
    monkeypatch.setenv("TRELLIS_PROTOCOL", "durable-v1")
    state = durable.admission_state("test", "http://provider")
    assert state == dict(version=1, url="http://provider", execution_id="stlhub-test-0",
                         attempt=0, submitted=False)
    monkeypatch.setenv("STL_TRELLIS_EXPORT_MODE", "surface-v1")
    def handler(request):
        assert json.dumps(settings()).encode() in request.content
        return httpx.Response(422)
    execute, calls, _, _ = run(tmp_path, monkeypatch, handler, state)
    with pytest.raises(durable.StoppedExecutionError):
        execute()
    assert calls == [("POST", "/cfd/jobs")]


@pytest.mark.parametrize("response", [{}, {"ready": False, "stl_export_modes": ["surface-v1"]},
                                      {"ready": True, "stl_reference": True, "stl_export_modes": "surface-v1"},
                                      {"ready": True, "stl_reference": True, "stl_export_modes": ["other"]},
                                      "offline", "malformed", "unsupported"])
def test_capability_rejection_precedes_admission(monkeypatch, response):
    from app import jobs
    import uuid
    monkeypatch.setenv("TRELLIS_PROTOCOL", "durable-v1")
    monkeypatch.setenv("STL_TRELLIS_EXPORT_MODE", "surface-v1")
    def get(url, **options):
        request = httpx.Request("GET", url)
        assert url.endswith("/cfd/status")
        if response == "offline": raise httpx.ReadTimeout("offline")
        if response == "malformed": return httpx.Response(200, request=request, content=b"html")
        return httpx.Response(404 if response == "unsupported" else 200, request=request, json=response)
    monkeypatch.setattr(httpx, "get", get)
    key = str(uuid.uuid4())
    with pytest.raises(durable.ExportUnavailable):
        jobs.submit(b"reference", "ref.png", request_id=key)
    assert jobs.get(key) is None and not (jobs.WORK_ROOT / key).exists()


@pytest.mark.parametrize("protocol,mode", [("gradio", "surface-v1"), ("durable-v1", "other")])
def test_invalid_opt_in_cannot_fall_back(monkeypatch, protocol, mode):
    monkeypatch.setenv("TRELLIS_PROTOCOL", protocol)
    monkeypatch.setenv("STL_TRELLIS_EXPORT_MODE", mode)
    with pytest.raises(durable.ExportUnavailable):
        durable.admission_state("test", "http://provider")


@pytest.mark.parametrize("expected,returned", [("surface-v1", None), ("surface-v1", "other"), (None, "surface-v1")])
@pytest.mark.parametrize("terminal", ["succeeded", "interrupted"])
def test_export_mismatch_holds_identity(tmp_path, monkeypatch, expected, returned, terminal):
    state = durable.initial_state("test", "http://provider", expected)
    state["submitted"] = True
    actual = settings()
    if returned:
        actual["export_mode"] = returned
    execute, calls, checkpoints, _ = run(tmp_path, monkeypatch, lambda _: httpx.Response(200, json=receipt(actual, terminal, True)), state)
    with pytest.raises(EndProbe):
        execute()
    assert calls == [("GET", "/cfd/jobs/stlhub-test-0")]
    assert not checkpoints and not (tmp_path / "result.glb").exists()


def test_lost_opt_in_post_and_confirmed_stop_preserve_mode(tmp_path, monkeypatch):
    state = durable.initial_state("test", "http://provider", "surface-v1")
    def handler(request):
        expected = dict(settings(state["execution_id"]), export_mode="surface-v1")
        if request.method == "POST":
            assert json.dumps(expected).encode() in request.content
            if state["attempt"] == 0:
                raise httpx.ReadTimeout("lost")
            return httpx.Response(422)
        return httpx.Response(200, json=receipt(expected, "interrupted", True))
    execute, calls, checkpoints, _ = run(tmp_path, monkeypatch, handler, state, waits=1)
    with pytest.raises(durable.StoppedExecutionError, match="rejected"):
        execute()
    assert calls == [("POST", "/cfd/jobs"), ("GET", "/cfd/jobs/stlhub-test-0"), ("POST", "/cfd/jobs")]
    assert checkpoints[-1]["execution_id"] == "stlhub-test-1"
    assert all(c["export_mode"] == "surface-v1" for c in checkpoints)


def test_abandoned_retry_journal_never_submits(tmp_path, monkeypatch):
    state = durable.initial_state("test", "http://provider", "surface-v1")
    state.update(attempt=1, execution_id="stlhub-test-1")
    execute, calls, _, _ = run(tmp_path, monkeypatch, lambda _: pytest.fail("submitted"), state, abandoned=True)
    with pytest.raises(durable.StoppedExecutionError, match="deleted"):
        execute()
    assert not calls


@pytest.mark.parametrize("fields", [{"submitted": None}, {"submitted": 0}, {"version": True}, {"version": 2}, {"version": 1, "export_mode": "surface-v1"},
                                     {"version": 2, "export_mode": "other"}])
def test_invalid_mode_journal_fails_before_submission(tmp_path, monkeypatch, fields):
    state = durable.initial_state("test", "http://provider")
    state.update(fields)
    execute, calls, _, _ = run(tmp_path, monkeypatch, lambda _: pytest.fail("submitted"), state)
    with pytest.raises(ValueError, match="journal"):
        execute()
    assert not calls


def test_deleted_job_stops_at_success_receipt_without_collecting_artifacts(tmp_path, monkeypatch):
    state = durable.initial_state("test", "http://provider")
    state["submitted"] = True
    proof = receipt(settings(), "succeeded", True)
    proof.pop("artifacts")
    execute, calls, _, _ = run(tmp_path, monkeypatch, lambda _: httpx.Response(200, json=proof),
                               state, abandoned=True)
    with pytest.raises(durable.StoppedExecutionError, match="deleted"):
        execute()
    assert calls == [("GET", "/cfd/jobs/stlhub-test-0")]
