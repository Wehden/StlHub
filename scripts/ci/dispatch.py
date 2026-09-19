#!/usr/bin/env python3
"""Run the checks in a short-lived worker pod on standpunkt.

Follows CFDPlayground's tools/ci/kube_shadow.py: the self-hosted runner is a
dispatcher, not an executor. It creates one worker pod from a pinned image,
streams the checkout into it, runs the checks, saves the logs as artifacts and
deletes the pod — whether the run passed, failed or was cancelled.

Why dispatch rather than run in place:

* The runner has no Docker socket, so GitHub `container:` jobs cannot start.
* The toolchain then lives in one pinned, digest-addressed image rather than
  drifting inside a long-lived runner.
* A run gets a fresh filesystem, and its resource limits are declared.

Cancellation matters: a cancelled workflow that leaves a pod behind holds
standpunkt's CPU indefinitely, so SIGINT/SIGTERM are trapped and the pod is
deleted on the way out.
"""

from __future__ import annotations

import argparse
import json
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
from pathlib import Path

cancelled = threading.Event()


def kubectl(*args: str, **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run(["kubectl", "-n", NAMESPACE, *args], text=True, **kwargs)


def worker_manifest(name: str, image: str, node: str, cpu: str, memory: str) -> dict:
    """A plain pod, held open by sleep so the checkout can be streamed in.

    restartPolicy Never: a failed check must not be retried silently under us.
    """
    return {
        "apiVersion": "v1",
        "kind": "Pod",
        "metadata": {"name": name, "labels": {"app.kubernetes.io/name": "stlhub-ci-worker"}},
        "spec": {
            "restartPolicy": "Never",
            "automountServiceAccountToken": False,
            "nodeSelector": {"kubernetes.io/hostname": node, "kubernetes.io/arch": "amd64"},
            "activeDeadlineSeconds": 2400,
            "containers": [
                {
                    "name": "worker",
                    "image": image,
                    "command": ["sleep", "2400"],
                    "workingDir": "/workspace",
                    "securityContext": {
                        "allowPrivilegeEscalation": False,
                        "capabilities": {"drop": ["ALL"]},
                        "runAsNonRoot": False,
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
    """Send the checkout in over exec, as CFD streams its bundle."""
    with tempfile.NamedTemporaryFile(suffix=".tar") as archive:
        with tarfile.open(archive.name, "w") as tar:
            for entry in sorted(source.iterdir()):
                if entry.name in {".git", "node_modules", ".next", "storage"}:
                    continue
                tar.add(entry, arcname=entry.name)
        archive.seek(0)
        with open(archive.name, "rb") as handle:
            result = subprocess.run(
                ["kubectl", "-n", NAMESPACE, "exec", "-i", pod, "--",
                 # --no-same-owner: the worker drops ALL capabilities, so it has no
                 # CAP_CHOWN and tar cannot restore ownership. It does not need to.
                 "sh", "-c", "mkdir -p /workspace && tar xf - --no-same-owner -C /workspace"],
                stdin=handle, text=True, capture_output=True,
            )
    if result.returncode != 0:
        raise RuntimeError(f"streaming the checkout failed: {result.stderr[:400]}")


def run_step(pod: str, name: str, command: str, output: Path) -> int:
    """One check, with its log kept as an artifact whatever the outcome."""
    print(f"::group::{name}", flush=True)
    log = output / f"{name}.log"
    with log.open("w") as handle:
        process = subprocess.Popen(
            ["kubectl", "-n", NAMESPACE, "exec", pod, "--", "sh", "-lc", command],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        assert process.stdout is not None
        for line in process.stdout:
            sys.stdout.write(line)
            handle.write(line)
        code = process.wait()
    print("::endgroup::", flush=True)
    print(f"{'ok' if code == 0 else 'FAILED'}: {name} (exit {code})", flush=True)
    return code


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

    args.output.mkdir(parents=True, exist_ok=True)
    receipt: dict = {"pod": args.name, "image": args.image, "node": args.node, "steps": {}}

    def on_signal(signum, _frame):
        cancelled.set()
        print(f"received signal {signum}; deleting the worker", flush=True)

    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGTERM, on_signal)

    manifest = worker_manifest(args.name, args.image, args.node, args.cpu, args.memory)
    failures = 0
    try:
        created = kubectl("apply", "-f", "-", input=json.dumps(manifest), capture_output=True)
        if created.returncode != 0:
            print(created.stderr, file=sys.stderr)
            return 1
        receipt["created"] = True

        ready = kubectl("wait", "--for=condition=Ready", f"pod/{args.name}",
                        "--timeout=300s", capture_output=True)
        if ready.returncode != 0:
            print(ready.stderr or ready.stdout, file=sys.stderr)
            kubectl("describe", "pod", args.name, capture_output=True,
                    ).stdout and (args.output / "describe.txt").write_text(
                kubectl("describe", "pod", args.name, capture_output=True).stdout)
            return 1

        stream_source(args.name, args.source)

        for step in args.step:
            if cancelled.is_set():
                break
            name, _, command = step.partition("=")
            code = run_step(args.name, name, command, args.output)
            receipt["steps"][name] = code
            failures += 1 if code else 0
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

    return 1 if (failures or cancelled.is_set()) else 0


if __name__ == "__main__":
    sys.exit(main())
