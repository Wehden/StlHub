import importlib.util
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('ci_route', ROOT / 'scripts/ci/route.py')
route = importlib.util.module_from_spec(spec)
spec.loader.exec_module(route)


class RoutingTests(unittest.TestCase):
    def choose(self, data=None, **overrides):
        args = dict(event={}, kind='push', repository='Wehden/StlHub',
                    ref='refs/heads/main', enabled='true',
                    snapshot=json.dumps(data if data is not None else {
                        'schema': 1, 'observed_at': 1000, 'capacity': 2,
                        'online': 2, 'busy': 0, 'idle': 2}), now=1000)
        args.update(overrides)
        return route.choose(**args)[0]

    def test_idle_slots_prefer_local(self):
        for online, busy in [(2, 0), (2, 1), (1, 0)]:
            self.assertEqual(self.choose(dict(schema=1, observed_at=1000, capacity=2,
                                             online=online, busy=busy, idle=online-busy)), 'local')

    def test_no_idle_slots_select_hosted(self):
        for online, busy in [(2, 2), (1, 1), (0, 0)]:
            self.assertEqual(self.choose(dict(schema=1, observed_at=1000, capacity=2,
                                             online=online, busy=busy, idle=online-busy)), 'hosted')

    def test_invalid_snapshot_fails_closed(self):
        for snapshot in ['', 'broken', 'null', '[]', '{}']:
            self.assertEqual(self.choose(snapshot=snapshot), 'hosted')
        base = dict(schema=1, observed_at=1000, capacity=2, online=2, busy=1, idle=1)
        for key, value in [('schema', 2), ('capacity', 3), ('online', 3), ('busy', -1),
                           ('busy', 3), ('idle', 2), ('observed_at', 879),
                           ('observed_at', 1016), ('idle', True), ('online', '2')]:
            with self.subTest(key=key, value=value):
                self.assertEqual(self.choose(base | {key: value}), 'hosted')

    def test_fork_disabled_and_nonmain_dispatch_select_hosted(self):
        self.assertEqual(self.choose(enabled='false'), 'hosted')
        self.assertEqual(self.choose(enabled=''), 'hosted')
        self.assertEqual(self.choose(kind='workflow_dispatch', ref='refs/heads/feature'), 'hosted')
        self.assertEqual(self.choose(kind='pull_request', event={'pull_request': {
            'head': {'repo': {'full_name': 'fork/StlHub'}}}}), 'hosted')
        self.assertEqual(self.choose(kind='pull_request', event={'pull_request': {
            'head': {'repo': {'full_name': 'Wehden/StlHub'}}}}), 'local')

    def test_workflow_and_storage_keep_deployment_separate(self):
        ci = (ROOT / '.github/workflows/ci.yml').read_text()
        cd = (ROOT / '.github/workflows/cd.yml').read_text()
        manifest = (ROOT / 'k8s/runner/ci-runners.yaml').read_text()
        self.assertIn('vars.CI_LOCAL_RUNNER_STATUS', ci)
        self.assertNotIn('stlhub-local, standpunkt', ci)
        self.assertIn('stlhub-local, standpunkt', cd)
        self.assertIn('kind: StatefulSet', manifest)
        self.assertIn('replicas: 2', manifest)
        self.assertIn('volumeClaimTemplates:', manifest)
        self.assertIn('fieldPath: metadata.name', manifest)
        self.assertNotIn('claimName: runner', manifest)

    def test_fork_cannot_execute_checkout_router_or_force_local_lane(self):
        import re
        workflow = (ROOT / '.github/workflows/ci.yml').read_text()
        gate = re.search(r'- id: choose\n        if: (.*)', workflow)[1]
        hosted = re.search(r'- id: hosted\n        if: \$\{\{ (.*) \}\}', workflow)[1]
        self.assertEqual(hosted, f'!({gate})')
        local = workflow.split('  local:', 1)[1].split('    runs-on:', 1)[0]
        local_gate = re.search(r'    if: >-\n(.*)', local, re.S)[1].strip()
        self.assertIn("  lifecycle:\n    if: inputs.local_parent_run == ''", workflow)

        def evaluate(expression, lane='local'):
            expression = expression.replace("needs.route.outputs.lane", repr(lane))
            for key, value in [('github.event.pull_request.head.repo.full_name', repository),
                               ('github.event.pull_request.user.login', author),
                               ('github.event_name', event), ('github.repository', 'Wehden/StlHub'),
                               ('github.ref', ref), ('github.actor', actor)]:
                expression = expression.replace(key, repr(value))
            expression = ' '.join(expression.split()).replace('&&', ' and ').replace('||', ' or ')
            return eval(expression.replace('!(', 'not ('), {'__builtins__': {}}, {})

        bot = 'dependabot[bot]'
        for event, repository, ref, actor, author, allowed in [
            ('pull_request', 'fork/StlHub', 'refs/pull/7/merge', 'maintainer', 'contributor', False),
            ('pull_request', 'Wehden/StlHub', 'refs/pull/7/merge', 'maintainer', bot, False),
            ('pull_request', 'Wehden/StlHub', 'refs/pull/7/merge', bot, 'member', False),
            ('pull_request', 'Wehden/StlHub', 'refs/pull/7/merge', bot, bot, False),
            ('pull_request', 'Wehden/StlHub', 'refs/pull/7/merge', 'maintainer', 'member', True),
            ('push', '', 'refs/heads/main', 'maintainer', '', True),
            ('push', '', 'refs/heads/main', bot, '', False),
            ('workflow_dispatch', '', 'refs/heads/main', 'maintainer', '', True),
            ('workflow_dispatch', '', 'refs/heads/feature', 'maintainer', '', False),
            ('pull_request_target', 'Wehden/StlHub', 'refs/heads/main', 'maintainer', 'member', False),
        ]:
            with self.subTest(event=event, repository=repository, ref=ref, actor=actor, author=author):
                if event == 'pull_request' and author == bot and actor == 'maintainer':
                    # A maintainer reopening a bot PR must bypass even an idle router.
                    payload = {'action': 'reopened', 'pull_request': {
                        'head': {'repo': {'full_name': repository}}, 'user': {'login': author}}}
                    self.assertEqual(self.choose(kind=event, event=payload, ref=ref), 'local')
                self.assertEqual(evaluate(gate), allowed)
                self.assertEqual(evaluate(hosted), not allowed)
                # Even a forged router output cannot override the local job boundary.
                self.assertEqual(evaluate(local_gate), allowed)
                self.assertFalse(evaluate(local_gate, 'hosted'))
        self.assertIn('steps.choose.outputs.lane || steps.hosted.outputs.lane', workflow)
        self.assertIn('run: echo "lane=hosted" >> "$GITHUB_OUTPUT"', workflow)



if __name__ == '__main__':
    unittest.main()
