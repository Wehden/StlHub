import os
import re
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]


class CandidateRuntimeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.name', 'Fixture')
        self.git('config', 'user.email', 'fixture@example.invalid')
        self.commit('package.json', 'package-lock.json', 'mesh/requirements.txt',
                    'k8s/ci-image/Dockerfile', 'k8s/ci-image/.dockerignore',
                    'k8s/runner/Dockerfile', 'welcome/Dockerfile')
        docker = self.repo / 'docker'
        docker.write_text('''#!/bin/bash
set -eu
echo "$*" >> calls
if [[ $1 == build && $* == *stlhub-worker* ]]; then
    for file in package.json package-lock.json mesh/requirements.txt k8s/ci-image/Dockerfile; do
        cmp "$file" "${!#}/${file##*/}"
    done
fi
if [[ $1 == run && $* == *"npm ci"* ]]; then
    tar tf - | grep -x package-lock.json
fi
if [[ $1 == "$FAIL" ]]; then exit 31; fi
''')
        docker.chmod(0o755)

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.repo, text=True).strip()

    def commit(self, *paths):
        for name in paths:
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(name + ' changed' if path.exists() else name)
        self.git('add', '--', *paths)
        self.git('commit', '-qm', 'fixture')

    def check(self, *expected, before=None, fail=''):
        log = self.repo / 'calls'
        log.unlink(missing_ok=True)
        env = dict(os.environ, PATH=f"{self.repo}:{os.environ['PATH']}", FAIL=fail,
                   GITHUB_SHA=self.git('rev-parse', 'HEAD'), BEFORE=before or '',
                   GITHUB_EVENT_NAME='push' if before else 'pull_request')
        result = subprocess.run(['bash', ROOT / 'scripts/ci/candidate-runtime.sh'],
                                cwd=self.repo, env=env, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 31 if fail else 0, result.stderr)
        calls = log.read_text() if log.exists() else ''
        builds = [line for line in calls.splitlines() if line.startswith('build ')]
        self.assertCountEqual([line.split('stlhub-')[1].split()[0] for line in builds], expected)
        return calls

    def test_hosted_job_checks_pr_and_push_without_secrets(self):
        workflow = (ROOT / '.github/workflows/ci.yml').read_text()
        self.assertRegex(workflow, r'(?m)^permissions:\n  contents: read\n(?:\n|[^ ])')
        remaining = workflow.split('\n  candidate-runtime:', 1)[1]
        job = re.split(r'(?m)^  [\w-]+:', remaining, maxsplit=1)[0]
        self.assertIn("if: github.event_name == 'pull_request' || github.event_name == 'push'", job)
        self.assertIn('runs-on: ubuntu-24.04', job)
        self.assertIn('persist-credentials: false', job)
        self.assertIn("fetch-depth: ${{ github.event_name == 'pull_request' && 2 || 0 }}", job)
        self.assertIn('BEFORE: ${{ github.event.before }}', job)
        self.assertIn('run: bash scripts/ci/candidate-runtime.sh', job)
        self.assertNotRegex(job, 'secrets|token|: write|continue-on-error')

    def test_wrong_checkout_stops_before_docker(self):
        self.commit('Dockerfile')
        env = dict(os.environ, PATH=f"{self.repo}:{os.environ['PATH']}",
                   GITHUB_SHA=self.git('rev-parse', 'HEAD^'), GITHUB_EVENT_NAME='pull_request')
        result = subprocess.run(['bash', ROOT / 'scripts/ci/candidate-runtime.sh'],
                                cwd=self.repo, env=env, capture_output=True, timeout=15)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.repo / 'calls').exists())

    def test_pr_merge_uses_first_parent_only(self):
        self.git('switch', '-qc', 'candidate')
        self.commit('welcome/Dockerfile')
        self.git('switch', '-q', 'main')
        self.commit('Dockerfile')
        self.git('merge', '-q', '--no-ff', 'candidate', '-m', 'merge')
        self.assertIn('node --check server.mjs', self.check('welcome'))

    def test_push_includes_earlier_commits_and_checks_both_pip_consumers(self):
        before = self.git('rev-parse', 'HEAD')
        self.commit('mesh/requirements.txt')
        self.commit('README.md')
        calls = self.check('mesh', 'worker', before=before)
        self.assertEqual(calls.count('pip check'), 2)
        self.assertIn('MESH_CI_VENV', calls)

    def test_node_inputs_check_both_native_bindings(self):
        for path in ('package.json', 'package-lock.json', 'tools/minimatch-compat/package.json'):
            with self.subTest(path=path):
                self.commit(path)
                calls = self.check('app', 'worker')
                self.assertIn('npm ci --ignore-scripts', calls)
                self.assertEqual(calls.count('better-sqlite3'), 2)

    def test_compound_docker_changes(self):
        self.commit('Dockerfile', 'mesh/Dockerfile', 'k8s/ci-image/Dockerfile',
                    'k8s/runner/Dockerfile')
        calls = self.check('app', 'mesh', 'worker', 'runner')
        self.assertIn('kubectl version --client', calls)

    def test_unrelated_paths_and_ci_self_test(self):
        self.commit('docs/Dockerfile', 'welcome/README.md', 'README.md\nDockerfile')
        self.assertEqual(self.check(), '')
        self.commit('scripts/ci/candidate-runtime.sh', '.github/workflows/ci.yml')
        self.check('app', 'mesh', 'worker')

    def test_unavailable_push_base_covers_all_images(self):
        self.commit('docs/README.md')
        self.check('app', 'worker', 'mesh', 'runner', 'welcome', before='0' * 40)

    def test_build_and_probe_errors_fail_the_job(self):
        self.commit('k8s/ci-image/Dockerfile')
        self.assertNotIn('run ', self.check('worker', fail='build'))
        self.assertIn('npm ci', self.check('worker', fail='run'))
