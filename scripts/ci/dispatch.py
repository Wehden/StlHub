#!/usr/bin/env python3
"""Run the checks in a short-lived worker pod on standpunkt.

Follows CFDPlayground's tools/ci/kube_shadow.py: the self-hosted runner is a
dispatcher, not an executor. It creates one worker pod from a pinned image,
streams the checkout into it, lets the pod run the checks, saves the logs as
artifacts and deletes the pod — whether the run passed, failed or was cancelled.

Why dispatch rather than run in place:

* The runner has no Docker socket, so GitHub `container:` jobs cannot start.
* The toolchain lives in one pinned, digest-addressed image rather than drifting
  inside a long-lived runner.
* A run gets a fresh filesystem, and its resource limits are declared.

The checks run as the POD'S OWN COMMAND, not through `kubectl exec`. Measured
2026-09-19 on standpunkt, same image, same capabilities dropped:

    next build via kubectl exec            exit 1, "kill EACCES" on teardown
    next build via kubectl exec + setsid   exit 1, same
    next build as the pod's main process   exit 0

An exec'd process is injected beside the pod's process tree rather than under its
PID 1, and Next cannot signal its own build workers from there. So exec is used
only to stream the checkout in; the result is the container's exit code and the
output is `kubectl logs`.

Cancellation matters: a cancelled workflow that leaves a pod behind holds
standpunkt's CPU indefinitely, so SIGINT/SIGTERM are trapped and the pod is
deleted on the way out.
"""

from __future__ import annotations

import argparse
import json
import re
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from pathlib import Path

NAMESPACE = "stlhub-ci"
STEP_MARKER = "STLHUB_STEP"
cancelled = threading.Event()


def kubectl(*args: str, **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run(["kubectl", "-n", NAMESPACE, *args], text=True, **kwargs)


def worker_script(steps: list[tuple[str, str]]) -> str:
    """The pod's main process: wait for the checkout, run every step, report.

    Every step runs even after a failure, so one run reports everything that is
    wrong rather than only the first thing. Each prints a marker line with its
    exit code, which the dispatcher parses into the receipt.
    """
    lines = [
        "until [ -f /workspace/.ready ]; do sleep 0.5; done",
        "cd /workspace",
        "failed=0",
    ]
    for name, command in steps:
        lines += [
            f"echo '::group::{name}'",
            f"( {command} )",
            "code=$?",
            "echo '::endgroup::'",
            f'echo "{STEP_MARKER} {name} exit=$code"',
            '[ "$code" -eq 0 ] || failed=1',
        ]
    lines.append('exit "$failed"')
    return "\n".join(lines)


def worker_manifest(name: str, image: str, node: str, cpu: str, memory: str,
                    script: str) -> dict:
    """restartPolicy Never: a failed check must not be retried silently under us."""
    return {
        "apiVersion": "v1",
        "kind": "Pod",
        "metadata": {"name": name, "labels": {"app.kubernetes.io/name": "stlhub-ci-worker"}},
        "spec": {
            "restartPolicy": "Never",
            "automountServiceAccountToken": False,
            "nodeSelector": {"kubernetes.io/hostname": node, "kubernetes.io/arch": "amd64"},
            # Backstop for a hung check; the workflow's own timeout is shorter.
            "activeDeadlineSeconds": 2400,
            "containers": [
                {
                    "name": "worker",
                    "image": image,
                    "command": ["sh", "-c", script],
                    "securityContext": {
                        "allowPrivilegeEscalation": False,
                        "capabilities": {"drop": ["ALL"]},
                    },
                    "resources": {
                        "requests": {"cpu": "1", "memory": "2Gi"},
                        "limits": {"cpu": cpu, "memory": memory},
                    },
                }
            ],
        },
    }


def stream_source(pod: str, source: Path) -> None:
    """Send the checkout in over exec, as CFD streams its bundle, then release
    the worker. This is the only thing exec is used for — see the module note."""
    with tempfile.NamedTemporaryFile(suffix=".tar") as archive:
        with tarfile.open(archive.name, "w") as tar:
            for entry in sorted(source.iterdir()):
                if entry.name in {".git", "node_modules", ".next", "storage"}:
                    continue
                tar.add(entry, arcname=entry.name)
        with open(archive.name, "rb") as handle:
            result = subprocess.run(
                ["kubectl", "-n", NAMESPACE, "exec", "-i", pod, "--",
                 # --no-same-owner: the worker drops ALL capabilities, so it has
                 # no CAP_CHOWN and tar cannot restore ownership. It need not.
                 "sh", "-c",
                 "mkdir -p /workspace && tar xf - --no-same-owner -C /workspace "
                 "&& touch /workspace/.ready"],
                stdin=handle, text=True, capture_output=True,
            )
    if result.returncode != 0:
        raise RuntimeError(f"streaming the checkout failed: {result.stderr[:400]}")


def follow_logs(pod: str, log_path: Path) -> None:
    """Relay the worker's output live, and keep it as an artifact."""
    with log_path.open("w") as handle:
        process = subprocess.Popen(
            ["kubectl", "-n", NAMESPACE, "logs", "-f", pod],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        assert process.stdout is not None
        for line in process.stdout:
            if cancelled.is_set():
                process.terminate()
                break
            sys.stdout.write(line)
            sys.stdout.flush()
            handle.write(line)
        process.wait()


def exit_code(pod: str, timeout_s: int = 120) -> int | None:
    """The container's exit code, once it has one.

    `logs -f` can return slightly before the status is published, or early on a
    dropped connection, so poll rather than read once.
    """
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline and not cancelled.is_set():
        result = kubectl(
            "get", "pod", pod, "-o",
            "jsonpath={.status.containerStatuses[0].state.terminated.exitCode}",
            capture_output=True,
        )
        if result.returncode == 0 and result.stdout.strip() != "":
            return int(result.stdout.strip())
        time.sleep(2)
    return None


def main() -> int:
    global NAMESPACE
    parser = argparse.ArgumentParser()
    parser.add_argument("--name", required=True)
    parser.add_argument("--namespace", default="stlhub-ci")
    parser.add_argument("--image", required=True)
    parser.add_argument("--node", default="standpunkt")
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--cpu", default="4")
    parser.add_argument("--memory", default="8Gi")
    parser.add_argument("--step", action="append", default=[], metavar="NAME=COMMAND")
    args = parser.parse_args()
    NAMESPACE = args.namespace

    steps = [tuple(step.split("=", 1)) for step in args.step]
    if not steps or any(len(s) != 2 or not re.fullmatch(r"[a-z0-9-]+", s[0]) for s in steps):
        parser.error("--step must be NAME=COMMAND with a lowercase NAME, at least once")

    args.output.mkdir(parents=True, exist_ok=True)
    receipt: dict = {"pod": args.name, "image": args.image, "node": args.node,
                     "steps": {}, "exit_code": None}

    def on_signal(signum, _frame):
        cancelled.set()
        print(f"received signal {signum}; deleting the worker", flush=True)

    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGTERM, on_signal)

    manifest = worker_manifest(args.name, args.image, args.node, args.cpu, args.memory,
                               worker_script(steps))
    code: int | None = None
    try:
        created = kubectl("apply", "-f", "-", input=json.dumps(manifest), capture_output=True)
        if created.returncode != 0:
            print(created.stderr, file=sys.stderr)
            return 1

        ready = kubectl("wait", "--for=condition=Ready", f"pod/{args.name}",
                        "--timeout=300s", capture_output=True)
        if ready.returncode != 0:
            print(ready.stderr or ready.stdout, file=sys.stderr)
            described = kubectl("describe", "pod", args.name, capture_output=True)
            (args.output / "describe.txt").write_text(described.stdout)
            return 1

        stream_source(args.name, args.source)
        follow_logs(args.name, args.output / "worker.log")
        code = exit_code(args.name)
        receipt["exit_code"] = code

        log_text = (args.output / "worker.log").read_text()
        for match in re.finditer(rf"^{STEP_MARKER} (\S+) exit=(\d+)$", log_text, re.M):
            receipt["steps"][match.group(1)] = int(match.group(2))
        for name, step_code in receipt["steps"].items():
            print(f"{'ok' if step_code == 0 else 'FAILED'}: {name} (exit {step_code})", flush=True)
        missing = [name for name, _ in steps if name not in receipt["steps"]]
        if missing:
            print(f"steps that never reported: {', '.join(missing)}", flush=True)
    finally:
        # Always, including on cancellation: a leaked pod holds the node's CPU.
        wait = ["--wait=false", "--request-timeout=5s"] if cancelled.is_set() else \
               ["--wait=true", "--timeout=60s"]
        deleted = kubectl("delete", "pod", args.name, "--ignore-not-found=true",
                          *wait, capture_output=True)
        receipt["cleanup"] = {"exit_status": deleted.returncode,
                              "stdout": deleted.stdout, "stderr": deleted.stderr}
        (args.output / "receipt.json").write_text(json.dumps(receipt, indent=2))
        print(f"cleanup: exit {deleted.returncode} {deleted.stdout.strip()}", flush=True)

    if cancelled.is_set():
        return 130
    # No exit code means the worker never finished — never report that as a pass.
    return 0 if code == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
