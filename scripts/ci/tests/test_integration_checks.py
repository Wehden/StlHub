"""Endpoint contract and failure coverage without calling shared inference."""
import contextlib
import io
import os
from pathlib import Path
import re
import sys
import unittest
from unittest.mock import patch

CI = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CI))
import integration_checks as checks


class IntegrationChecksTests(unittest.TestCase):
    def run_checks(self, env, get):
        with patch.dict(os.environ, env, clear=True), patch.object(checks, 'get', side_effect=get), contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return checks.main()

    def test_defaults_match_deployed_routes_and_check_both_vision_services(self):
        manifest = (CI.parents[1] / 'k8s/app.yaml').read_text()
        def value(name):
            return re.search(r'- name: ' + name + r'\s+value: (\S+)', manifest).group(1)
        text_url = value('OLLAMA_BASE_URL').removesuffix('/v1') + '/api/tags'
        vision_urls = [e + '/api/tags' for e in value('VLM_ENDPOINTS').split(',')]
        expected = {text_url: value('OLLAMA_MODEL'), **{u: value('VLM_MODEL') for u in vision_urls}}
        visited = []
        def get(url):
            visited.append(url)
            if url.endswith('/healthz'):
                return {'status': 'ok'}
            return {'models': [{'name': expected[url]}]}
        self.assertEqual(self.run_checks({}, get), 0)
        self.assertEqual(set(visited), set(expected) | {value('MESH_SERVICE_URL') + '/healthz'})
        self.assertEqual(len(vision_urls), 1)
        self.assertEqual(value('VLM_MODEL'), 'gemma4:31b')

    def test_missing_fallback_model_fails_even_when_primary_succeeds(self):
        env = {'VLM_ENDPOINTS': 'http://ollama-eisbox.ollama.svc:11434,http://vision-fallback:11434'}
        def get(url):
            if url.endswith('/healthz'):
                return {'status': 'ok'}
            model = 'gemma4:12b' if 'qwen-pool' in url else 'gemma4:31b'
            return {'models': [] if 'vision-fallback' in url else [{'name': model}]}
        self.assertEqual(self.run_checks(env, get), 1)

    def test_unreachable_primary_fails_but_still_checks_fallback(self):
        env = {'VLM_ENDPOINTS': 'http://ollama-eisbox.ollama.svc:11434,http://vision-fallback:11434'}
        visited = []
        def get(url):
            visited.append(url)
            if 'ollama-eisbox.ollama' in url:
                raise TimeoutError('unreachable')
            if url.endswith('/healthz'):
                return {'status': 'ok'}
            return {'models': [{'name': 'gemma4:12b' if 'qwen-pool' in url else 'gemma4:31b'}]}
        self.assertEqual(self.run_checks(env, get), 1)
        self.assertTrue(any('vision-fallback' in url for url in visited))

    def test_explicit_environment_overrides_are_preserved(self):
        env = {'OLLAMA_BASE_URL': 'http://text/v1', 'OLLAMA_MODEL': 'text-test', 'VLM_ENDPOINTS': 'http://vision', 'VLM_MODEL': 'vision-test', 'MESH_SERVICE_URL': 'http://mesh'}
        responses = {'http://text/api/tags': {'models': [{'name': 'text-test'}]}, 'http://vision/api/tags': {'models': [{'name': 'vision-test'}]}, 'http://mesh/healthz': {'status': 'ok'}}
        self.assertEqual(self.run_checks(env, responses.__getitem__), 0)
