import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('image_audit', Path(__file__).parents[1] / 'audit_python_inventory.py')
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)


class ImageAuditTests(unittest.TestCase):
    def test_audits_installed_versions_and_propagates_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            inventory = Path(directory) / 'packages.json'
            inventory.write_text(json.dumps([{'name': 'pip', 'version': '26.3'}, {'name': 'uvicorn', 'version': '0.54.0'}]))
            def scan(command, **kwargs):
                self.assertIn('--strict', command)
                self.assertIn('--disable-pip', command)
                self.assertIn('--no-deps', command)
                self.assertEqual(Path(command[command.index('-r') + 1]).read_text(), 'pip==26.3\nuvicorn==0.54.0\n')
                return type('Result', (), {'returncode': 1})()
            with patch.object(a.subprocess, 'run', side_effect=scan):
                self.assertEqual(a.audit(inventory, Path(directory) / 'audit.json'), 1)

    def test_rejects_empty_and_non_package_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            inventory = Path(directory) / 'packages.json'
            for value in [[], {}, [{'name': 'pkg', 'version': '1\n--index-url=bad'}], [{'name': 'https://bad', 'version': '1'}]]:
                inventory.write_text(json.dumps(value))
                with patch.object(a.subprocess, 'run') as run:
                    with self.assertRaises(ValueError):
                        a.audit(inventory, Path(directory) / 'audit.json')
                    run.assert_not_called()
