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


def run(tmp_path, monkeypatch, handler, state=None, waits=0):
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
                                   ss_sampling_steps=12, decimation_target=200000)
    return execute, calls, checkpoints, state


def settings(identity='stlhub-test-0'):
    return dict(execution_id=identity, kind='stl_reference', seed=0, resolution=1024,
                ss_sampling_steps=12, decimation_target=200000, texture_size=1024)


@pytest.mark.parametrize('kind', ['404', 'network', 'running', 'queued', 'no-proof', 'wrong-id', 'wrong-settings', 'malformed'])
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
