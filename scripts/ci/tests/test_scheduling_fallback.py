import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

CI = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CI))
import dispatch


class SchedulingTests(unittest.TestCase):
    def test_only_unschedulable_worker_with_confirmed_cleanup_retries(self):
        for scenario in ['unschedulable', 'image-pull', 'cleanup-failure', 'cancelled']:
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as tmp:
                output = Path(tmp) / 'out'
                def kube(*args, **kwargs):
                    if args[0] == 'wait':
                        if scenario == 'cancelled':
                            dispatch.cancelled.set()
                        return subprocess.CompletedProcess(args, 1, '', 'readiness deadline')
                    if args[0] == 'get':
                        status = {'phase': 'Pending', 'conditions': [{
                            'type': 'PodScheduled', 'status': 'False', 'reason': 'Unschedulable'}]}
                        if scenario == 'image-pull':
                            status['conditions'][0] = {'type': 'PodScheduled', 'status': 'True'}
                        return subprocess.CompletedProcess(args, 0, json.dumps({'status': status}), '')
                    code = int(args[0] == 'delete' and scenario == 'cleanup-failure')
                    return subprocess.CompletedProcess(args, code, '', '')
                argv = ['dispatch.py', '--name', 'test', '--image', 'test@sha256:' + 'a'*64,
                        '--source', tmp, '--output', str(output), '--step', 'app=true', '--ready-timeout', '1']
                dispatch.cancelled.clear()
                with patch.object(sys, 'argv', argv), patch.object(dispatch, 'kubectl', side_effect=kube), \
                     patch.object(dispatch.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)), \
                     patch.object(dispatch.subprocess, 'check_output', return_value='a'*40), \
                     patch.object(dispatch.signal, 'signal'), patch.object(dispatch, 'stream_source') as stream, \
                     patch.object(dispatch.time, 'monotonic', side_effect=[0, 0, 2, 3]):
                    result = dispatch.main()
                self.assertEqual(result, 75 if scenario == 'unschedulable' else 130 if scenario == 'cancelled' else 1)
                stream.assert_not_called()
                receipt = json.loads((output / 'receipt.json').read_text())
                self.assertEqual(receipt['fallback_eligible'], scenario == 'unschedulable')
                self.assertFalse(receipt['passed'])
        dispatch.cancelled.clear()

    def test_execution_failure_or_cancellation_never_qualifies(self):
        base = dict(scheduling_unavailable=True, source_sent=False, steps={}, exit_code=None,
                    cleanup={'exit_status': 0})
        self.assertTrue(dispatch.fallback_eligible(base, False))
        for change in [dict(source_sent=True), dict(steps={'app': 1}), dict(exit_code=1),
                       dict(scheduling_unavailable=False), dict(cleanup={'exit_status': 1})]:
            self.assertFalse(dispatch.fallback_eligible(base | change, False))
        self.assertFalse(dispatch.fallback_eligible(base, True))

    def test_hosted_gate_does_not_mask_local_failures(self):
        workflow = (CI.parents[1] / '.github/workflows/ci.yml').read_text()
        expression = workflow.split('  hosted:', 1)[1].split('    if: >-', 1)[1].split('    runs-on:', 1)[0]
        for lane, local, fallback, cancelled, expected in [
            ('hosted', 'skipped', '', False, True), ('local', 'success', 'true', False, True),
            ('local', 'success', '', False, False), ('local', 'failure', 'true', False, False),
            ('local', 'cancelled', 'true', False, False), ('local', 'success', 'true', True, False)]:
            value = expression.replace('always()', 'True').replace('!cancelled()', str(not cancelled))
            for key, replacement in [('needs.route.result', 'success'), ('needs.route.outputs.lane', lane),
                                     ('needs.local.result', local), ('needs.local.outputs.lane', 'hosted' if fallback == 'true' else 'local'),
                                     ('needs.local.outputs.outcome', 'capacity_unavailable' if fallback == 'true' else 'success'),
                                     ('inputs.local_parent_run', '')]:
                value = value.replace(key, repr(replacement))
            actual = eval(' '.join(value.split()).replace('&&', ' and ').replace('||', ' or '), {'__builtins__': {}}, {})
            self.assertEqual(actual, expected)

    def test_image_renderer_updates_exactly_both_pins(self):
        spec = importlib.util.spec_from_file_location('renderer', CI / 'render-runners.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        source = (CI.parents[1] / 'k8s/runner/ci-runners.yaml').read_text()
        image = 'laminarflow:30500/stlhub/actions-runner@sha256:' + 'b'*64
        self.assertEqual(module.render(source, image).count(image), 2)
        for malformed in [image.replace('@sha256:', ':'), 'wrong@sha256:'+'b'*64]:
            with self.assertRaises(ValueError):
                module.render(source, malformed)
        with self.assertRaises(ValueError):
            module.render(source.replace('image:', 'other:'), image)
