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
import tempfile
import threading
import time
from pathlib import Path

NAMESPACE = "stlhub-ci"
STEP_MARKER = "STLHUB_STEP"
cancelled = threading.Event()


def kubectl(*args: str, **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run(["kubectl", "--request-timeout=30s", "-n", NAMESPACE, *args], text=True, **kwargs)


def worker_script(steps: list[tuple[str, str]], parallelism: int = 1) -> str:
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
    if parallelism not in (1, 2):
        raise ValueError('Step parallelism must be 1 or 2')
    if parallelism == 2:
        # App and mesh have separate outputs. Capture each child's log and reap
        # every child before deciding success; cancellation deletes the whole Pod.
        lines += ['logs=$(mktemp -d) || exit 1', 'trap \'rm -rf "$logs"\' EXIT']
        for offset in range(0, len(steps), 2):
            batch = steps[offset:offset + 2]
            for i, (_, command) in enumerate(batch):
                lines += [f'( {command} ) >"$logs/{i}.log" 2>&1 &', f'pid{i}=$!']
            for i, (name, _) in enumerate(batch):
                lines += [f'wait "$pid{i}"', 'code=$?', f"echo '::group::{name}'",
                          f'cat "$logs/{i}.log" || failed=1', "echo", "echo '::endgroup::'",
                          f'echo "{STEP_MARKER} {name} exit=$code"',
                          '[ "$code" -eq 0 ] || failed=1']
        lines.append('exit "$failed"')
        return '\n'.join(lines)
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


def stream_source(pod: str, source: Path, revision: str = "HEAD") -> None:
    """Send the checkout in over exec, as CFD streams its bundle, then release
    the worker. This is the only thing exec is used for — see the module note."""
    with tempfile.NamedTemporaryFile(suffix=".tar") as archive:
        # Only the committed source is transported. Never traverse developer
        # .env files, virtualenvs, caches, symlink targets or generated data.
        subprocess.run(["git", "-C", str(source), "archive", "--format=tar",
                        "--output=" + archive.name, revision], check=True)
        with open(archive.name, "rb") as handle:
            result = subprocess.run(
                ["kubectl", "-n", NAMESPACE, "exec", "-i", pod, "--",
                 # --no-same-owner: the worker drops ALL capabilities, so it has
                 # no CAP_CHOWN and tar cannot restore ownership. It need not.
                 "sh", "-c",
                 "mkdir -p /workspace && tar xf - --no-same-owner -C /workspace "
                 "&& touch /workspace/.ready"],
                stdin=handle, text=True, capture_output=True, timeout=120,
            )
    if result.returncode != 0:
        raise RuntimeError(f"streaming the checkout failed: {result.stderr[:400]}")


def follow_logs(pod: str, log_path: Path) -> None:
    """Relay the worker's output live, and keep it as an artifact."""
    with log_path.open("w") as handle:
        process = subprocess.Popen(
            ["kubectl", "-n", NAMESPACE, "logs", "-f", pod],
            stdout=handle, stderr=subprocess.STDOUT, text=True,
        )
        deadline = time.monotonic() + 2400
        try:
            with log_path.open() as reader:
                while process.poll() is None:
                    text = reader.read()
                    if text:
                        print(text, end="", flush=True)
                    if cancelled.is_set() or time.monotonic() >= deadline:
                        raise RuntimeError("log collection cancelled or exceeded its deadline")
                    time.sleep(0.2)
                print(reader.read(), end="", flush=True)
            if process.returncode != 0:
                raise RuntimeError(f"log collection failed: {process.returncode}")
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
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


class SchedulingUnavailable(RuntimeError):
    """A worker could not schedule before source or tests were sent."""


def unschedulable(pod):
    return (pod.get('status', {}).get('phase') == 'Pending' and any(
        condition.get('type') == 'PodScheduled' and condition.get('status') == 'False'
        and condition.get('reason') == 'Unschedulable'
        for condition in pod.get('status', {}).get('conditions', [])))


def fallback_eligible(receipt, was_cancelled):
    return (not was_cancelled and receipt.get('scheduling_unavailable') is True
            and receipt.get('source_sent') is False and receipt.get('steps') == {}
            and receipt.get('exit_code') is None
            and receipt.get('cleanup', {}).get('exit_status') == 0)


def successful(receipt: dict, expected: list[str], was_cancelled: bool) -> bool:
    """A green container is insufficient: require every check and cleanup."""
    return (not was_cancelled and not receipt.get("error")
            and receipt.get("exit_code") == 0
            and receipt.get("cleanup", {}).get("exit_status") == 0
            and set(receipt.get("steps", {})) == set(expected)
            and all(code == 0 for code in receipt["steps"].values()))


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
    parser.add_argument("--memory", default="4Gi")
    parser.add_argument("--ready-timeout", type=int, default=120)
    parser.add_argument("--step", action="append", default=[], metavar="NAME=COMMAND")
    parser.add_argument("--parallel-steps", type=int, choices=(1, 2), default=1,
                        help="Run up to two independent checks together; default remains serial")
    args = parser.parse_args()
    NAMESPACE = args.namespace
    if not 1 <= args.ready_timeout <= 300:
        parser.error("--ready-timeout must be between 1 and 300 seconds")

    steps = [tuple(step.split("=", 1)) for step in args.step]
    if not steps or any(len(s) != 2 or not re.fullmatch(r"[a-z0-9-]+", s[0]) for s in steps):
        parser.error("--step must be NAME=COMMAND with a lowercase NAME, at least once")

    if len({name for name, _ in steps}) != len(steps):
        parser.error("step names must be unique")
    if not re.fullmatch(r".+@sha256:[0-9a-f]{64}", args.image):
        parser.error("--image must use an immutable sha256 digest")
    for diff_args in ([], ["--cached"]):
        if subprocess.run(["git", "-C", str(args.source), "diff", "--quiet", *diff_args]).returncode:
            parser.error("commit tracked changes before dispatch; only HEAD is transported")
    source_commit = subprocess.check_output(
        ["git", "-C", str(args.source), "rev-parse", "HEAD"], text=True).strip()
    args.output.mkdir(parents=True, exist_ok=False)
    receipt: dict = {"pod": args.name, "image": args.image, "node": args.node,
                     "source_commit": source_commit, "steps": {}, "exit_code": None, "source_sent": False}

    def on_signal(signum, _frame):
        cancelled.set()
        print(f"received signal {signum}; deleting the worker", flush=True)

    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGTERM, on_signal)

    manifest = worker_manifest(args.name, args.image, args.node, args.cpu, args.memory,
                               worker_script(steps, args.parallel_steps))
    code: int | None = None
    created_here = False
    started = time.monotonic()
    try:
        created = kubectl("create", "-f", "-", input=json.dumps(manifest), capture_output=True)
        if created.returncode != 0:
            print(created.stderr, file=sys.stderr)
            return 1

        created_here = True
        readiness_deadline = time.monotonic() + args.ready_timeout
        while True:
            if cancelled.is_set():
                raise RuntimeError("cancelled before readiness")
            ready = kubectl("wait", "--for=condition=Ready", f"pod/{args.name}",
                            "--timeout=5s", capture_output=True)
            if ready.returncode == 0 or time.monotonic() >= readiness_deadline:
                break
            cancelled.wait(0.5)
        if ready.returncode != 0:
            print(ready.stderr or ready.stdout, file=sys.stderr)
            described = kubectl("describe", "pod", args.name, capture_output=True)
            (args.output / "describe.txt").write_text(described.stdout)
            observed = kubectl("get", "pod", args.name, "-o", "json", capture_output=True)
            if observed.returncode == 0 and unschedulable(json.loads(observed.stdout)):
                raise SchedulingUnavailable("worker remained Unschedulable before execution")
            raise RuntimeError("worker readiness failed without confirmed scheduling unavailability")

        receipt["source_sent"] = True
        stream_source(args.name, args.source, source_commit)
        follow_logs(args.name, args.output / "worker.log")
        code = exit_code(args.name)
        receipt["exit_code"] = code

        log_text = (args.output / "worker.log").read_text()
        for match in re.finditer(rf"^{STEP_MARKER} (\S+) exit=(\d+)$", log_text, re.M):
            if match.group(1) in receipt["steps"]:
                raise RuntimeError(f"duplicate receipt for step {match.group(1)}")
            receipt["steps"][match.group(1)] = int(match.group(2))
        for name, step_code in receipt["steps"].items():
            print(f"{'ok' if step_code == 0 else 'FAILED'}: {name} (exit {step_code})", flush=True)
        missing = [name for name, _ in steps if name not in receipt["steps"]]
        if missing:
            print(f"steps that never reported: {', '.join(missing)}", flush=True)
    except Exception as error:
        receipt["error"] = str(error)
        receipt["scheduling_unavailable"] = isinstance(error, SchedulingUnavailable)
        code = None
    finally:
        # Only delete the pod this invocation created. A name collision must
        # never alter or delete another run's pod. Wait for confirmed deletion.
        if created_here:
            try:
                deleted = kubectl("delete", "pod", args.name, "--ignore-not-found=true",
                                  "--wait=true", "--timeout=60s", "--request-timeout=70s",
                                  capture_output=True)
                receipt["cleanup"] = {"exit_status": deleted.returncode,
                                      "stdout": deleted.stdout, "stderr": deleted.stderr}
            except OSError as error:
                receipt["cleanup"] = {"exit_status": None, "error": str(error)}
        else:
            receipt["cleanup"] = {"exit_status": None, "reason": "no pod created by this run"}
        receipt["seconds"] = round(time.monotonic() - started, 3)
        receipt["fallback_eligible"] = fallback_eligible(receipt, cancelled.is_set())
        receipt["passed"] = successful(receipt, [name for name, _ in steps], cancelled.is_set())
        (args.output / "receipt.json").write_text(json.dumps(receipt, indent=2))
        print(f"cleanup: {receipt['cleanup']}", flush=True)

    if cancelled.is_set():
        return 130
    if receipt.get("fallback_eligible"):
        return 75
    # No exit code means the worker never finished — never report that as a pass.
    return 0 if receipt["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
