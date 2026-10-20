import importlib.util
from pathlib import Path
import unittest
import tempfile

spec = importlib.util.spec_from_file_location('local_attempt', Path(__file__).parents[1] / 'local_attempt.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
SHA = 'a' * 40

class Fake:
    def __init__(self, accepted=False, conclusion=None, raced=False, cancel_stuck=False, child_sha=SHA, marker=False):
        self.now = 0
        self.accepted, self.conclusion, self.raced = accepted, conclusion, raced
        self.cancel_stuck, self.child_sha, self.marker = cancel_stuck, child_sha, marker
        self.cancelled = False
        self.calls = []
        self.parent = dict(run_attempt=1, path='.github/workflows/ci.yml', status='in_progress',
            repository={'id': 1}, head_repository={'id': 1}, event='push', head_branch='main', head_sha=SHA)
    def sleep(self, n): self.now += n
    def __call__(self, method, path, body=None):
        self.calls.append((method, path))
        if path == '/actions/runs/1': return self.parent
        if path.endswith('/dispatches'): return {}
        if '/runs?event=' in path:
            return {'workflow_runs': [{'id': 2, 'head_sha': self.child_sha, 'display_title': 'ci-local-1-1-' + SHA}]}
        if '/jobs?' in path:
            jobs = [{'name': 'Local execution', 'status': 'completed', 'runner_id': 7 if self.accepted or (self.cancelled and self.raced) else 0, 'conclusion': self.conclusion}]
            if self.marker: jobs.append({'name': 'Local capacity unavailable', 'status': 'completed', 'conclusion': 'success'})
            return {'jobs': jobs}
        if path.endswith('/cancel'):
            self.cancelled = True
            return {}
        if path == '/actions/runs/2':
            done = self.conclusion is not None or (self.cancelled and not self.cancel_stuck)
            return {'status': 'completed' if done else 'in_progress', 'conclusion': self.conclusion or 'cancelled'}
        raise AssertionError(path)
    def run(self):
        return m.Controller(self, lambda: self.now, self.sleep).run('1','1',SHA,'main',queue_timeout=4,execution_timeout=4,capacity_marker='Local capacity unavailable' if self.marker else '')


class ControllerTests(unittest.TestCase):
    def test_accepted_tests_never_retry(self):
        for conclusion in ['success', 'failure', 'cancelled']:
            result = Fake(accepted=True, conclusion=conclusion).run()
            self.assertEqual(result['lane'], 'local')
            self.assertEqual(result['outcome'], 'success' if conclusion == 'success' else 'failure')

    def test_unassigned_child_cancelled_before_hosted(self):
        fake = Fake()
        self.assertEqual(fake.run()['lane'], 'hosted')
        self.assertTrue(fake.cancelled)
        self.assertEqual(Fake(raced=True).run()['outcome'], 'failure')
        with self.assertRaisesRegex(ValueError, 'not confirmed'):
            Fake(cancel_stuck=True).run()

    def test_execution_timeout_and_changed_head_fail_closed(self):
        fake = Fake(accepted=True)
        self.assertEqual(fake.run()['outcome'], 'failure')
        self.assertTrue(fake.cancelled)
        fake = Fake(child_sha='b'*40)
        with self.assertRaisesRegex(ValueError, 'advanced'):
            fake.run()
        self.assertTrue(fake.cancelled)

    def test_capacity_marker_requires_successful_accepted_child(self):
        for accepted, conclusion, lane in [(True, 'success', 'hosted'),
                                          (False, 'success', 'local'), (True, 'failure', 'local')]:
            self.assertEqual(Fake(accepted=accepted, conclusion=conclusion, marker=True).run()['lane'], lane)

    def test_fork_parent_and_nonmanual_integration_rejected(self):
        fake = Fake()
        fake.parent['head_repository'] = {'id': 2}
        with self.assertRaisesRegex(ValueError, 'Untrusted'):
            fake.run()
        self.assertFalse(any(method == 'POST' for method, _ in fake.calls))
        fake = Fake()
        with self.assertRaisesRegex(ValueError, 'integration'):
            m.Controller(fake).run('1', '1', SHA, 'main', integration=True)

    def test_exact_pr_merge_required(self):
        fake = Fake()
        fake.parent.update(event='pull_request', head_branch='topic', pull_requests=[{
            'number': 7, 'head': {'repo': {'id': 1}, 'sha': SHA}, 'base': {'sha': 'b'*40}}])
        def api(method, path, body=None):
            if path.startswith('/git/commits/'):
                return {'parents': [{'sha': 'b'*40}, {'sha': SHA}]}
            if path == '/git/ref/pull/7/merge':
                return {'object': {'sha': 'c'*40}}
            return fake(method, path, body)
        self.assertEqual(m.validate_parent(api, '1', '1', 'c'*40)['event'], 'pull_request')
        with self.assertRaises(ValueError):
            m.validate_parent(lambda *args: fake.parent if args[1] == '/actions/runs/1' else {'parents': []}, '1', '1', 'c'*40)

    def test_api_failures_do_not_duplicate_or_hide_unknown_child(self):
        for status, fallback in [(404, True), (422, True), (403, False), ('transport', False)]:
            fake = Fake()
            calls = []
            def api(method, path, body=None):
                if path.endswith('/dispatches'):
                    calls.append(path)
                    raise m.APIError(status)
                return fake(method, path, body)
            controller = m.Controller(api, lambda: fake.now, fake.sleep)
            if fallback:
                self.assertEqual(controller.run('1', '1', SHA, 'main')['lane'], 'hosted')
            else:
                with self.assertRaises(m.APIError):
                    controller.run('1', '1', SHA, 'main')
            self.assertEqual(len(calls), 1)

    def test_child_workflow_validates_before_local_and_tests_exact_sha(self):
        workflow = (Path(__file__).resolve().parents[3] / '.github/workflows/ci.yml').read_text()
        local = workflow.split('  local-execution:', 1)[1].split('  capacity-unavailable:', 1)[0]
        self.assertIn('needs: child-validation', local)
        self.assertIn("!cancelled() && needs.child-validation.result == 'success'", local)
        self.assertIn('ref: ${{ inputs.local_checkout_sha }}', local)
        self.assertIn('inputs.local_parent_run || github.ref', workflow)
        self.assertIn("if: inputs.local_parent_run == ''", workflow)
        self.assertIn('name: Local capacity unavailable', workflow)

    def test_stale_api_base_requires_exact_merge_ref_and_trusted_head(self):
        for ref_sha, merge_head, allowed in [('c'*40, SHA, True), ('d'*40, SHA, False), ('c'*40, 'e'*40, False)]:
            fake = Fake()
            fake.parent.update(event='pull_request', head_branch='topic', pull_requests=[{
                'number': 7, 'head': {'repo': {'id': 1}, 'sha': SHA}, 'base': {'sha': 'b'*40}}])
            def api(method, path, body=None):
                if path.startswith('/git/commits/'):
                    return {'parents': [{'sha': 'f'*40}, {'sha': merge_head}]}
                if path == '/git/ref/pull/7/merge':
                    return {'object': {'sha': ref_sha}}
                return fake(method, path, body)
            if allowed:
                self.assertEqual(m.validate_parent(api, '1', '1', 'c'*40)['event'], 'pull_request')
            else:
                with self.assertRaisesRegex(ValueError, 'trusted PR merge'):
                    m.validate_parent(api, '1', '1', 'c'*40)

    def test_accepted_polling_reduces_api_budget(self):
        fake = Fake(accepted=True)
        sleeps = []
        def sleep(n):
            sleeps.append(n)
            fake.sleep(n)
        result = m.Controller(fake, lambda: fake.now, sleep).run('1', '1', SHA, 'main', execution_timeout=16)
        self.assertEqual(result['outcome'], 'failure')
        self.assertEqual(sleeps, [15, 15])

    def test_workflow_path_suffixes(self):
        for path, valid in [('.github/workflows/ci.yml', True), ('.github/workflows/ci.yml@refs/heads/main', True), ('.github/workflows/other.yml@main', False), ('.github/workflows/ci.yml@', False)]:
            self.assertEqual(m.workflow_matches(path, 'ci.yml'), valid)

    def test_cleanup_recovers_known_and_pending_discovery_receipts(self):
        for known in (True, False):
            with tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / 'receipt.json'
                m.write_child_receipt(path, {'child_run_id': 2 if known else None, 'correlation': 'ci-local-1-1-'+SHA})
                fake = Fake()
                def api(method, url, body=None):
                    result = fake(method, url, body)
                    if url == '/actions/runs/2':
                        result.update(display_title='ci-local-1-1-'+SHA, event='workflow_dispatch', path='.github/workflows/ci.yml@main', repository={'id': 1}, head_repository={'id': 1})
                    return result
                m.cleanup(api, path, '1', '1', SHA)
                self.assertTrue(fake.cancelled)
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_cleanup_refuses_wrong_child(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'receipt.json'
            m.write_child_receipt(path, {'child_run_id': 2, 'correlation': 'ci-local-1-1-'+SHA})
            fake = Fake()
            with self.assertRaisesRegex(ValueError, 'identity mismatch'):
                m.cleanup(fake, path, '1', '1', SHA)
            self.assertFalse(fake.cancelled)

    def test_intent_persisted_before_dispatch_and_signal_workflow(self):
        fake = Fake(accepted=True, conclusion='success')
        records = []
        def api(method, path, body=None):
            if path.endswith('/dispatches'):
                self.assertEqual(records, [{'child_run_id': None, 'correlation': 'ci-local-1-1-'+SHA}])
            return fake(method, path, body)
        m.Controller(api, lambda: fake.now, fake.sleep, records.append).run('1', '1', SHA, 'main')
        self.assertEqual(records[-1]['child_run_id'], 2)
        workflow = (Path(__file__).resolve().parents[3] / '.github/workflows/ci.yml').read_text()
        self.assertIn('run: exec python3 scripts/ci/local_attempt.py --execution-timeout', workflow)
        cleanup = workflow.split('- name: Reconcile known child after interruption')[1].split('- name:', 1)[0]
        self.assertIn('if: always()', cleanup)
        self.assertIn('timeout-minutes: 3', cleanup)
        self.assertIn('--cleanup', cleanup)

    def test_terminal_jobs_are_refreshed_before_capacity_classification(self):
        fake = Fake(accepted=True, conclusion='success')
        reads = []
        def api(method, path, body=None):
            if '/jobs?' in path:
                reads.append(path)
                return {'jobs': [
                    {'name': 'Local execution', 'status': 'completed', 'runner_id': 7, 'conclusion': 'success'},
                    {'name': 'Local capacity unavailable', 'status': 'completed', 'conclusion': 'success' if len(reads) > 1 else None}]}
            return fake(method, path, body)
        result = m.Controller(api).run('1', '1', SHA, 'main', capacity_marker='Local capacity unavailable')
        self.assertEqual(result['lane'], 'hosted')
        self.assertGreaterEqual(len(reads), 2)

    def test_required_terminal_marker_and_successful_execution(self):
        for marker, local_conclusion, passed in [(None, 'success', False), ('pending', 'success', False), ('skipped', 'success', True), ('skipped', 'failure', False)]:
            fake = Fake(accepted=True, conclusion='success')
            def api(method, path, body=None):
                if '/jobs?' in path:
                    jobs = [{'name': 'Local execution', 'status': 'completed', 'runner_id': 7, 'conclusion': local_conclusion}]
                    if marker is not None:
                        jobs.append({'name': 'Local capacity unavailable', 'status': 'completed', 'conclusion': None if marker == 'pending' else marker})
                    return {'jobs': jobs}
                return fake(method, path, body)
            result = m.Controller(api).run('1', '1', SHA, 'main', capacity_marker='Local capacity unavailable')
            self.assertEqual(result['outcome'], 'success' if passed else 'failure')

    def test_child_authorization_rejects_manual_dispatch_and_disabled_pool(self):
        for fault in ['', 'human_actor', 'human_rerun', 'wrong_controller', 'disabled', 'no_hosted_runner', 'wrong_correlation']:
            fake = Fake()
            bot = {'id': 41898282, 'login': 'github-actions[bot]'}
            child = dict(event='workflow_dispatch', display_title='ci-local-1-1-'+SHA, actor=bot, triggering_actor=bot,
                run_attempt=1, head_sha=SHA, repository={'id': 1}, head_repository={'id': 1}, path='.github/workflows/ci.yml')
            job = dict(name='Bounded local assignment', status='in_progress', runner_id=99, runner_group_name='GitHub Actions', labels=['ubuntu-24.04'])
            if fault == 'human_actor': child['actor'] = {'id': 1, 'login': 'human'}
            if fault == 'human_rerun': child['triggering_actor'] = {'id': 1, 'login': 'human'}
            if fault == 'wrong_controller': job['name'] = 'Other job'
            if fault == 'no_hosted_runner': job['runner_group_name'] = 'Default'
            if fault == 'wrong_correlation': child['display_title'] = 'forged'
            def api(method, path, body=None):
                if path == '/actions/runs/2': return child
                if '/attempts/1/jobs' in path: return {'jobs': [job]}
                raise AssertionError(path)
            if fault:
                with self.assertRaises(ValueError):
                    m.authorize_child(api, fake.parent, '1', '1', SHA, '2', 'false' if fault == 'disabled' else 'true')
            else:
                m.authorize_child(api, fake.parent, '1', '1', SHA, '2', 'true')

    def test_capacity_holds_are_manual_main_only_without_checkout(self):
        workflow = (Path(__file__).resolve().parents[3] / '.github/workflows/ci-capacity-acceptance.yml').read_text()
        self.assertNotIn('pull_request', workflow)
        self.assertIn('workflow_dispatch:', workflow)
        self.assertIn("if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'", workflow)
        self.assertNotIn('uses:', workflow)
        self.assertNotIn('secrets.', workflow)
        self.assertIn('sleep 300', workflow)

    def test_deadline_cancellation_preserves_terminal_outcome(self):
        cases = [(False, 'failure', False, True, 'failure'), (True, 'success', False, False, 'success'),
                 (False, 'cancelled', False, False, 'failure'), (False, 'cancelled', True, True, 'failure'),
                 (False, 'cancelled', True, False, 'capacity_unavailable')]
        for assigned, terminal, cancel_accepted, job_failed, expected in cases:
            fake = Fake(accepted=assigned)
            def api(method, path, body=None):
                if path.endswith('/cancel'):
                    fake.cancelled = True
                    fake.conclusion = terminal
                    if not cancel_accepted: raise m.APIError(409)
                    return {}
                result = fake(method, path, body)
                if '/jobs?' in path and job_failed:
                    result['jobs'].append({'name': 'Validate local parent', 'conclusion': 'failure'})
                return result
            result = m.Controller(api, lambda: fake.now, fake.sleep).run('1', '1', SHA, 'main', queue_timeout=4, execution_timeout=4)
            self.assertEqual(result['outcome'], expected)

    def test_opt_in_integration_retains_separate_fifteen_minute_budget(self):
        workflow = (Path(__file__).resolve().parents[3] / '.github/workflows/ci.yml').read_text()
        controller = workflow.split('  local:', 1)[1].split('  child-validation:', 1)[0]
        child = workflow.split('  local-execution:', 1)[1].split('  capacity-unavailable:', 1)[0]
        self.assertIn('timeout-minutes: ${{ inputs.local_integration && 55 || 40 }}', child)
        self.assertIn('--execution-timeout ${{ inputs.integration && 3600 || 2700 }}', controller)
        self.assertIn('timeout-minutes: ${{ inputs.integration && 70 || 55 }}', controller)
