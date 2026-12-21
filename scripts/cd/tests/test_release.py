import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, MagicMock

spec = importlib.util.spec_from_file_location('release', Path(__file__).parents[1] / 'release.py')
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
SHA = 'a' * 40


def event(**changes):
    job = {'event': 'push', 'head_branch': 'main', 'name': 'CI', 'path': '.github/workflows/ci.yml', 'conclusion': 'success', 'head_sha': SHA, 'head_repository': {'full_name': r.REPOSITORY}}
    job.update(changes)
    return {'repository': {'full_name': r.REPOSITORY}, 'workflow_run': job}


class ReleaseTests(unittest.TestCase):
    def test_only_successful_main_push_from_this_repository_is_eligible(self):
        self.assertTrue(r.eligible(event()))
        for change in [{'event':'pull_request'}, {'head_branch':'codex/live-baseline-20261009'}, {'conclusion':'failure'}, {'path':'.github/workflows/other.yml'}, {'head_sha':'bad'}, {'head_repository':{'full_name':'fork/StlHub'}}]:
            self.assertFalse(r.eligible(event(**change)))
        with patch.object(r, 'current', return_value=False):
            self.assertIsNone(r.gate(event()))
        with patch.object(r, 'current', return_value=True):
            self.assertEqual(r.gate(event()), SHA)

    def test_dynamic_ci_run_name_remains_eligible_but_other_workflows_and_children_do_not(self):
        # The live push run 39511888957 reported this display name in `name`.
        for path in ['.github/workflows/ci.yml', '.github/workflows/ci.yml@main', '.github/workflows/ci.yml@refs/heads/main']:
            payload = event(name='CI ' + SHA, path=path)
            with patch.object(r, 'current', return_value=True):
                self.assertEqual(r.gate(payload), SHA)
        for path in ['.github/workflows/ci.yml@', '.github/workflows/ci.yml@main@other', '.github/workflows/ci.yml@main?bad', '.github/workflows/other.yml@main']:
            self.assertFalse(r.eligible(event(path=path)))
        self.assertFalse(r.eligible(event(name='CI ' + SHA, path='.github/workflows/other.yml')))
        self.assertFalse(r.eligible(event(name='CI', path=None)))
        self.assertFalse(r.eligible(event(name='ci-local-123-1-' + SHA, event='workflow_dispatch')))

    def fixture(self, root):
        for component in r.COMPONENTS:
            (root / (component+'.txt')).write_text(r.REGISTRY+'/'+component+'@sha256:'+'b'*64)
        (root/'source.json').write_text(json.dumps({'sha':SHA}))

    def test_digest_and_source_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); self.fixture(root)
            self.assertEqual(len(r.read_images(root,SHA)),3)
            with self.assertRaises(ValueError): r.read_images(root,'c'*40)
            (root/'app.txt').write_text(r.REGISTRY+'/app:latest')
            with self.assertRaises(ValueError): r.read_images(root,SHA)

    def exercise(self, *, stale=False, backup_failure=False, rollout_failure=False, drain_failure=False, verify_failure=False):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); self.fixture(root); calls=[]
            def kube(*args, **kwargs):
                calls.append(args)
                if args[:2]==('get','deployment'):
                    comp=next(k for k,v in r.COMPONENTS.items() if v==args[2])
                    return json.dumps({'spec':{'template':{'spec':{'containers':[{'name':comp,'image':'old@sha256:123'}], 'volumes':[{'name':'work','persistentVolumeClaim':{'claimName':'stlhub-mesh-work'}}]}}}})
                if args[:2]==('get','cronjob'): return json.dumps({'spec':{'jobTemplate':{'spec':{'template':{'spec':{}}}}}})
                if args[0]=='wait' and backup_failure: raise RuntimeError('backup failed')
                if args[0]=='rollout' and rollout_failure: raise RuntimeError('rollout failed')
                return ''
            def control(action, release_id, image):
                calls.append(('control', action))
                if action == 'drain' and drain_failure: raise drain_failure
                if action == 'verify' and verify_failure: raise RuntimeError('acceptance failed')
                return 'control-' + action
            observer = MagicMock()
            observer.finish.return_value = {'finalRoutesOk': True}
            observer.thread.is_alive.return_value = False
            checks = [True,not stale]
            with patch.object(r,'Observer',return_value=observer), patch.object(r,'current',side_effect=checks), patch.object(r,'kubectl',side_effect=kube), patch.object(r,'release_control',side_effect=control), patch.dict(os.environ,{'GITHUB_RUN_ID':'42','GITHUB_RUN_ATTEMPT':'1'}):
                if backup_failure or rollout_failure or drain_failure or verify_failure:
                    with self.assertRaises(type(drain_failure) if drain_failure else RuntimeError): r.promote(SHA,root,root/'receipt.json')
                else: r.promote(SHA,root,root/'receipt.json')
            return calls,json.loads((root/'receipt.json').read_text())

    def test_backup_completes_before_promotion_and_receipt_retains_previous_images(self):
        calls,receipt=self.exercise()
        self.assertEqual(receipt['status'],'ready')
        self.assertEqual(receipt['deployed'],['mesh','app','welcome'])
        self.assertLess(next(i for i,c in enumerate(calls) if c[0]=='wait'),next(i for i,c in enumerate(calls) if c[0]=='patch'))
        self.assertEqual(len(receipt['previous']),3)

    def test_only_welcome_waits_for_endpoint_changes(self):
        calls, _ = self.exercise()
        patches = {call[2]: json.loads(call[-1])['spec'] for call in calls if call[0] == 'patch'}
        self.assertEqual(set(patches), set(r.COMPONENTS.values()))
        for deployment, spec in patches.items():
            container = spec['template']['spec']['containers'][0]
            if deployment == 'stlhub-welcome':
                self.assertEqual(spec['minReadySeconds'], 5)
                self.assertEqual(container['name'], 'welcome')
                self.assertEqual(container['lifecycle'], {'preStop': {'sleep': {'seconds': 5}}})
            else:
                self.assertNotIn('minReadySeconds', spec)
                self.assertNotIn('lifecycle', container)
            self.assertNotIn('strategy', spec)
            self.assertNotIn('replicas', spec)
            self.assertNotIn('readinessProbe', container)

    def test_admin_allowlist_is_wired_into_app_promotion_only(self):
        calls, _ = self.exercise()
        for call in calls:
            if call[0] != 'patch':
                continue
            container = json.loads(call[-1])['spec']['template']['spec']['containers'][0]
            if container['name'] == 'app':
                self.assertEqual(container['env'][:3], [{'name': 'ADMIN_IDENTITIES',
                    'valueFrom': {'secretKeyRef': {'name': 'stlhub-admin', 'key': 'identities', 'optional': True}}},
                    {'name': 'LAMINARAUTH_DIRECTORY_URL', 'value': 'http://laminarauth-stlhub-directory.laminarauth.svc:8083/v1/approved-users'},
                    {'name': 'LAMINARAUTH_DIRECTORY_TOKEN', 'valueFrom': {'secretKeyRef': {
                        'name': 'stlhub-approval-directory', 'key': 'token', 'optional': True}}}])
                settings = {entry['name']: entry.get('value') for entry in container['env'][3:]}
                self.assertEqual(settings['OPENROUTER_MODEL'], 'google/gemini-4-carbon')
                self.assertEqual(json.loads(settings['DESIGN_MODEL_POLICY']), {
                    'id': 'gemini-4-chat-v1', 'preferredModelIds': ['google/gemini-4-carbon'],
                    'maxPrice': {'prompt': 4, 'completion': 20, 'image': 0.000004, 'request': 0}})

            elif container['name'] == 'mesh':
                self.assertEqual(container['env'], [{'name': 'TRELLIS_PROTOCOL', 'value': 'durable-v1'}])
            else:
                self.assertNotIn('env', container)

    def test_failed_backup_or_newer_main_prevents_any_patch(self):
        for args in [{'backup_failure':True},{'stale':True},{'drain_failure':r.ControlJobFailed('drain failed')}]:
            calls,receipt=self.exercise(**args)
            self.assertFalse(any(c[0]=='patch' for c in calls))
            self.assertIn(receipt['status'],['failed','superseded'])

    def test_failure_before_promotion_reopens_only_the_unchanged_deployment(self):
        calls, receipt = self.exercise(backup_failure=True)
        self.assertIn(('control', 'resume'), calls)
        self.assertIsNone(receipt['drainRecovery'])

    def test_unconfirmed_drain_never_races_a_resume(self):
        for failure in [RuntimeError('FailureTarget'), RuntimeError('timeout'), OSError('API unavailable')]:
            calls, receipt = self.exercise(drain_failure=failure)
            self.assertNotIn(('control', 'resume'), calls)
            self.assertFalse(any(c[0] in ('create', 'patch') for c in calls))
            self.assertEqual(receipt['drainJob'], 'stlhub-control-42-1-drain')
            self.assertEqual(receipt['drainRecovery']['releaseId'], '42-1')

    def test_terminal_drain_failure_can_reopen_unchanged_release(self):
        calls, receipt = self.exercise(drain_failure=r.ControlJobFailed('terminal'))
        self.assertIn(('control', 'resume'), calls)
        self.assertIsNone(receipt['drainRecovery'])

    def test_failed_rollout_stops_without_automatic_database_or_image_rollback(self):
        calls,receipt=self.exercise(rollout_failure=True)
        self.assertEqual(receipt['status'],'failed')
        self.assertEqual(len([c for c in calls if c[0]=='patch']),1)

    def test_drain_precedes_backup_and_acceptance_precedes_resume(self):
        calls, receipt = self.exercise()
        self.assertLess(calls.index(('control', 'drain')), next(i for i,c in enumerate(calls) if c[0]=='create'))
        self.assertLess(calls.index(('control', 'verify')), calls.index(('control', 'resume')))
        self.assertFalse(receipt['acceptance']['fullGenerationTested'])

    def test_failed_acceptance_leaves_admission_closed_for_reconciliation(self):
        calls, receipt = self.exercise(verify_failure=True)
        self.assertNotIn(('control', 'resume'), calls)
        self.assertEqual(receipt['status'], 'failed')
        self.assertEqual(receipt['drainRecovery']['releaseId'], '42-1')

    def test_publication_name_collision_never_deletes_existing_pod(self):
        with patch.object(r,'current',return_value=True), patch.object(r,'run',side_effect=RuntimeError('AlreadyExists')) as run, patch.dict(os.environ,{'GITHUB_RUN_ID':'42','GITHUB_RUN_ATTEMPT':'1'}), tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(RuntimeError): r.publish(SHA,Path(tmp),Path(tmp)/'images')
            self.assertEqual(run.call_count,1)


class ControlWaitTests(unittest.TestCase):
    def test_disconnected_worker_does_not_consume_drain_timeout(self):
        target = {'type':'FailureTarget', 'status':'True', 'reason':'BackoffLimitExceeded'}
        state = json.dumps({'status':{'conditions':[target], 'terminating':1}})
        clock = [0]
        def sleep(seconds):
            clock[0] += seconds
        with patch.object(r, 'kubectl', return_value=state), patch.object(r.time, 'monotonic', side_effect=lambda: clock[0]), patch.object(r.time, 'sleep', side_effect=sleep):
            with self.assertRaisesRegex(RuntimeError, 'FailureTarget.*BackoffLimitExceeded') as error:
                r.wait_for_control('fixture')
        self.assertNotIsInstance(error.exception, r.ControlJobFailed)
        self.assertEqual(clock[0], 30)

    def test_slow_status_get_and_sleep_respect_teardown_budget(self):
        target = {'type': 'FailureTarget', 'status': 'True', 'reason': 'BackoffLimitExceeded'}
        state = json.dumps({'status': {'conditions': [target]}})
        for blocked in (True, False):
            clock = [0]
            def advance(seconds):
                clock[0] += seconds

            def get(*args, timeout=120):
                if clock[0]:
                    self.assertEqual(timeout, 27)
                    if blocked:
                        advance(timeout)
                        raise r.subprocess.TimeoutExpired('kubectl', timeout)
                    advance(26)
                return state

            with self.subTest(blocked=blocked), patch.object(r, 'kubectl', side_effect=get), \
                    patch.object(r.time, 'monotonic', side_effect=lambda: clock[0]), \
                    patch.object(r.time, 'sleep', side_effect=advance):
                with self.assertRaisesRegex(RuntimeError, 'FailureTarget.*BackoffLimitExceeded') as error:
                    r.wait_for_control('fixture')
                self.assertNotIsInstance(error.exception, r.ControlJobFailed)
                self.assertEqual(clock[0], 30)

    def test_terminal_failure_during_teardown_wins(self):
        target = {'type':'FailureTarget', 'status':'True', 'reason':'BackoffLimitExceeded'}
        states = [json.dumps({'status':{'conditions':conditions}}) for conditions in
                  [[target], [target, dict(target, type='Failed')]]]
        with patch.object(r, 'kubectl', side_effect=states), patch.object(r.time, 'sleep'):
            with self.assertRaisesRegex(r.ControlJobFailed, 'BackoffLimitExceeded'):
                r.wait_for_control('fixture')

    def test_healthy_drain_can_still_wait_for_work(self):
        waiting = json.dumps({'status':{'active':1, 'conditions':[{'type':'FailureTarget', 'status':'False'}]}})
        states = [waiting] * 20 + [json.dumps({'status':{'succeeded':1}})]
        with patch.object(r, 'kubectl', side_effect=states), patch.object(r.time, 'sleep') as sleep:
            self.assertEqual(r.wait_for_control('fixture'), 'fixture')
            self.assertEqual(sleep.call_count, 20)


class ControlManifestTests(unittest.TestCase):
    def test_optional_page_credentials_are_only_mounted_for_verification(self):
        for action in ['verify', 'drain', 'resume']:
            manifests=[]
            def kube(*args, **kwargs):
                if args[0]=='create':
                    manifests.append(json.loads(kwargs['data']))
                    return ''
                self.assertEqual(args, ('get', 'job', f'stlhub-control-fixture-{action}', '-o', 'json'))
                return json.dumps({'status':{'succeeded':1}})
            with patch.object(r,'kubectl',side_effect=kube):
                self.assertEqual(r.release_control(action,'fixture','fixture-image'), f'stlhub-control-fixture-{action}')
            pod = manifests[0]['spec']['template']['spec']
            self.assertEqual(pod['nodeSelector'], {'kubernetes.io/arch':'amd64', 'localk8s.io/workload-tier':'general'})
            self.assertEqual(manifests[0]['spec']['backoffLimit'], 0)
            env = pod['containers'][0]['env']
            entries={entry['name']:entry for entry in env}
            for name,key in [('STLHUB_AUTH_USER','user'),('STLHUB_AUTH_PASSWORD','password')]:
                if action=='verify':
                    self.assertEqual(entries[name]['valueFrom']['secretKeyRef'],{'name':'stlhub-auth','key':key,'optional':True})
                else:
                    self.assertNotIn(name,entries)


if __name__ == '__main__': unittest.main()
