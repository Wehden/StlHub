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


if __name__ == '__main__':
    unittest.main()
