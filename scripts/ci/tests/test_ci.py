"""Failure injection for local and cluster CI; no cluster or network required."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

CI = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CI))
import dispatch
import local


class GateTests(unittest.TestCase):
    def receipt(self):
        return {"exit_code": 0, "steps": {"app": 0, "mesh": 0}, "cleanup": {"exit_status": 0}}

    def test_complete_receipt_passes(self):
        self.assertTrue(dispatch.successful(self.receipt(), ["app", "mesh"], False))

    def test_missing_failed_and_unknown_checks_fail(self):
        for steps in ({"app": 0}, {"app": 0, "mesh": 1}, {"app": 0, "mesh": 0, "other": 0}):
            with self.subTest(steps=steps):
                receipt = self.receipt()
                receipt["steps"] = steps
                self.assertFalse(dispatch.successful(receipt, ["app", "mesh"], False))

    def test_cleanup_missing_container_and_cancellation_fail(self):
        for field, value in (("cleanup", {"exit_status": 1}), ("exit_code", None), ("exit_code", 1), ("error", "transport lost")):
            with self.subTest(field=field, value=value):
                receipt = self.receipt()
                receipt[field] = value
                self.assertFalse(dispatch.successful(receipt, ["app", "mesh"], False))
        self.assertFalse(dispatch.successful(self.receipt(), ["app", "mesh"], True))

    def test_worker_runs_later_check_after_failure(self):
        # Remove just the transport barrier; run the real worker script.
        script = dispatch.worker_script([("app", "exit 7"), ("mesh", "echo still-running")])
        script = script.replace("until [ -f /workspace/.ready ]; do sleep 0.5; done", ":").replace("cd /workspace", ":")
        result = subprocess.run(["sh", "-c", script], text=True, capture_output=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn("STLHUB_STEP app exit=7", result.stdout)
        self.assertIn("STLHUB_STEP mesh exit=0", result.stdout)

    def test_parallel_steps_overlap_and_reap_failed_children(self):
        # Each step waits for the other's file. A serial implementation times out.
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as directory:
            steps = [(name, f'touch {directory}/{name}; '
                      f'for n in 1 2 3 4 5; do test -f {directory}/{other} && break; sleep .1; done; '
                      f'test -f {directory}/{other} || exit 9; exit {code}')
                     for name, other, code in [('app', 'mesh', 7), ('mesh', 'app', 0)]]
            script = dispatch.worker_script(steps, 2)
            script = script.replace('until [ -f /workspace/.ready ]; do sleep 0.5; done', ':').replace('cd /workspace', ':')
            result = subprocess.run(['sh', '-c', script], text=True, capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 1)
            self.assertIn('STLHUB_STEP app exit=7', result.stdout)
            self.assertIn('STLHUB_STEP mesh exit=0', result.stdout)

    def test_pod_has_no_credentials_or_host_mounts(self):
        spec = dispatch.worker_manifest("test", "test@sha256:" + "a" * 64, "standpunkt", "4", "8Gi", "true")["spec"]
        self.assertFalse(spec["automountServiceAccountToken"])
        self.assertNotIn("volumes", spec)
        self.assertEqual(spec["restartPolicy"], "Never")
        self.assertEqual(spec["containers"][0]["resources"]["limits"], {"cpu": "4", "memory": "8Gi"})

    def test_transport_only_archives_commit(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp)
            def git(*args):
                subprocess.run(["git", "-C", tmp, *args], check=True, capture_output=True)
            git("init")
            (source / "source.txt").write_text("committed")
            git("add", "source.txt")
            git("-c", "user.name=CI Test", "-c", "user.email=ci@example.invalid", "commit", "-m", "fixture")
            (source / "source.txt").write_text("uncommitted")
            (source / ".env.local").write_text("SECRET=do-not-send")
            (source / "cache").mkdir()
            (source / "cache/private").write_text("do-not-send")
            real_run = subprocess.run
            def intercept(command, **kwargs):
                if command[0] != "kubectl":
                    return real_run(command, **kwargs)
                with tarfile.open(fileobj=kwargs["stdin"]) as archive:
                    self.assertEqual(archive.getnames(), ["source.txt"])
                    self.assertEqual(archive.extractfile("source.txt").read(), b"committed")
                return subprocess.CompletedProcess(command, 0, "", "")
            with patch.object(dispatch.subprocess, "run", side_effect=intercept):
                dispatch.stream_source("test", source)

    def test_dispatch_exit_requires_receipts_and_cleanup_and_owns_pod(self):
        for scenario in ("ok", "missing", "failed", "cleanup", "collision", "duplicate"):
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as tmp:
                output = Path(tmp) / "results"
                calls = []
                def kube(*args, **kwargs):
                    calls.append(args)
                    if args[0] == "create":
                        resources = json.loads(kwargs["input"])["spec"]["containers"][0]["resources"]
                        self.assertEqual(resources["limits"], {"cpu": "4", "memory": "4Gi"})
                        self.assertEqual(resources["requests"], {"cpu": "1", "memory": "2Gi"})
                    code = 1 if (scenario == "collision" and args[0] == "create") or (scenario == "cleanup" and args[0] == "delete") else 0
                    return subprocess.CompletedProcess(args, code, "", "injected failure" if code else "")
                def logs(_pod, path):
                    text = "STLHUB_STEP app exit=0\n"
                    if scenario != "missing":
                        text += "STLHUB_STEP mesh exit=" + ("1" if scenario == "failed" else "0") + "\n"
                    if scenario == "duplicate":
                        text += "STLHUB_STEP mesh exit=0\n"
                    path.write_text(text)
                argv = ["dispatch.py", "--name", "test", "--image", "test@sha256:" + "a" * 64,
                        "--source", tmp, "--output", str(output), "--step", "app=true", "--step", "mesh=true"]
                dispatch.cancelled.clear()
                with patch.object(sys, "argv", argv), patch.object(dispatch, "kubectl", side_effect=kube), \
                     patch.object(dispatch.subprocess, "run", return_value=subprocess.CompletedProcess([], 0)), \
                     patch.object(dispatch.subprocess, "check_output", return_value="a" * 40), \
                     patch.object(dispatch.signal, "signal"), patch.object(dispatch, "stream_source"), \
                     patch.object(dispatch, "follow_logs", side_effect=logs), patch.object(dispatch, "exit_code", return_value=0):
                    code = dispatch.main()
                self.assertEqual(code, 0 if scenario == "ok" else 1)
                self.assertEqual(json.loads((output / "receipt.json").read_text())["passed"], scenario == "ok")
                self.assertEqual(any(c[0] == "delete" for c in calls), scenario != "collision")


class LocalTests(unittest.TestCase):
    def test_native_typecheck_command_and_receipt(self):
        for code, status in [(0, "passed"), (2, "failed")]:
            with self.subTest(code=code), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                output = root / "results"
                (root / "package.json").write_text('{"scripts":{"test":"fixture"}}')

                def run_check(name, command, *_):
                    result = code if name == "typecheck" else 0
                    return {"name": name, "command": command, "exit_code": result,
                            "status": "failed" if result else "passed"}

                with patch.object(local, "ROOT", root), patch.object(local, "git", return_value=""), \
                     patch.object(local, "source_hash", return_value="stable"), \
                     patch.object(local.subprocess, "check_output", return_value=b""), \
                     patch.object(local, "run_check", side_effect=run_check), \
                     patch.object(sys, "argv", ["local.py", "--output", str(output)]):
                    exit_code = local.main()
                receipt = json.loads((output / "receipt.json").read_text())
                check, = [c for c in receipt["checks"] if c["name"] == "typecheck"]
                self.assertEqual(check["command"], ["node", "node_modules/@typescript/native/bin/tsc", "--noEmit"])
                self.assertEqual(check["exit_code"], code)
                self.assertEqual(check["status"], status)
                self.assertEqual(receipt["status"], status)
                self.assertEqual(exit_code, 1 if code else 0)

    def test_failed_and_missing_commands_are_not_green(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            failure = local.run_check("failure", [sys.executable, "-c", "raise SystemExit(7)"], root, os.environ.copy(), root, 5)
            missing = local.run_check("missing", [str(root / "absent")], root, os.environ.copy(), root, 5)
            self.assertEqual(failure["exit_code"], 7)
            self.assertEqual(failure["status"], "failed")
            self.assertEqual(missing["status"], "failed")
            self.assertIn("error", missing)

    def test_timeout_kills_descendants(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            child = "import time; from pathlib import Path; time.sleep(0.6); Path('escaped').touch()"
            code = f"import subprocess,sys,time; subprocess.Popen([sys.executable,'-c',{child!r}]); time.sleep(5)"
            result = local.run_check("timeout", [sys.executable, "-c", code], root, os.environ.copy(), root, 0.2)
            self.assertEqual(result["status"], "timed_out")
            # The later check must still run, and cannot observe a leaked worker.
            result = local.run_check("later", [sys.executable, "-c", "import time; time.sleep(0.7)"], root, os.environ.copy(), root, 5)
            self.assertEqual(result["status"], "passed")
            self.assertFalse((root / "escaped").exists())


if __name__ == "__main__":
    unittest.main()
