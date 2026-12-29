#!/usr/bin/env python3
"""Credential-free, timed local checks. No runner or cluster setup is performed."""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]


def stop(process: subprocess.Popen) -> None:
    """Stop the whole check, including its build/test workers."""
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass
    # Descendants can outlive a parent which handled SIGTERM immediately.
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait()


def run_check(name: str, command: list[str], cwd: Path, env: dict,
              output: Path, timeout: float) -> dict:
    started = time.monotonic()
    result = {"name": name, "command": command, "status": "failed", "exit_code": None}
    print(f"{name}: running (log: {output / (name + '.log')})", flush=True)
    try:
        with (output / f"{name}.log").open("w") as log:
            process = subprocess.Popen(command, cwd=cwd, env=env, stdout=log,
                                       stderr=subprocess.STDOUT, start_new_session=True)
            try:
                result["exit_code"] = process.wait(timeout=timeout)
                result["status"] = "passed" if result["exit_code"] == 0 else "failed"
            except subprocess.TimeoutExpired:
                stop(process)
                result["status"] = "timed_out"
            except BaseException:
                stop(process)
                raise
    except OSError as error:
        result["error"] = str(error)
    result["seconds"] = round(time.monotonic() - started, 3)
    print(f"{name}: {result['status']} ({result['seconds']}s)", flush=True)
    return result


def git(*args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def source_hash() -> str:
    """Bind dirty/untracked source too, without including ignored data or keys."""
    names = subprocess.check_output(["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], cwd=ROOT)
    digest = hashlib.sha256()
    for name in sorted(set(names.split(b"\0")) - {b""}):
        path = ROOT / os.fsdecode(name)
        content = os.fsencode(os.readlink(path)) if path.is_symlink() else path.read_bytes() if path.is_file() else b"<deleted>"
        digest.update(name + b"\0" + hashlib.sha256(content).digest())
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--quick", action="store_true", help="type generation instead of production build; no HTTP smoke")
    parser.add_argument("--install", action="store_true", help="explicitly run npm ci and install mesh requirements + pytest-cov")
    parser.add_argument("--webpack", action="store_true", help="explicit alternative build engine; recorded in receipt")
    parser.add_argument("--mesh-python", type=Path, default=ROOT / "mesh/.venv-ci/bin/python")
    parser.add_argument("--output", type=Path, help="new result directory (must not exist)")
    parser.add_argument("--timeout", type=float, default=900, help="deadline per check, seconds")
    args = parser.parse_args()
    if args.timeout <= 0:
        parser.error("--timeout must be positive")
    # Preserve the venv symlink: resolving bin/python selects the base Python
    # and silently loses the virtualenv's installed packages.
    args.mesh_python = args.mesh_python.absolute()
    if args.install and args.mesh_python != ROOT / "mesh/.venv-ci/bin/python":
        parser.error("--install only writes this checkout's mesh/.venv-ci")
    # Builds and .coverage are mutable. Different worktrees may run independently.
    state = ROOT / ".ci"
    state.mkdir(exist_ok=True)
    with (state / "lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.error("another local CI run owns this checkout")
        return execute(args)


def execute(args: argparse.Namespace) -> int:
    output = (args.output or ROOT / ".ci" / (time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8])).resolve()
    output.mkdir(parents=True, exist_ok=False)
    started = time.monotonic()
    receipt = {"source_commit": git("rev-parse", "HEAD"),
               "source_status": git("status", "--porcelain"),
               "source_sha256": source_hash(),
               "tracked_diff_sha256": hashlib.sha256(subprocess.check_output(
                   ["git", "diff", "HEAD", "--binary"], cwd=ROOT)).hexdigest(),
               "platform": platform.platform(), "python": sys.version,
               "profile": "quick" if args.quick else "full",
               "build_engine": "webpack" if args.webpack else "turbopack",
               "dependencies": "install" if args.install else "reuse (not a clean install)",
               "started_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
               "checks": [], "status": "running"}
    # No user configuration/keys enter the app, tests or build. Next loads .env
    # files itself, so refuse those too; the checked-in example is allowed.
    env_files = [p.name for p in ROOT.glob(".env*") if p.name != ".env.local.example"]
    if env_files:
        raise RuntimeError("Use an isolated checkout without .env files: " + ", ".join(env_files))
    env = {key: os.environ[key] for key in ("PATH", "HOME", "TMPDIR", "LANG", "DISPLAY", "XAUTHORITY") if key in os.environ}
    env.update(NEXT_TELEMETRY_DISABLED="1", CI="1", OMP_NUM_THREADS="1",
               OPENBLAS_NUM_THREADS="1", MKL_NUM_THREADS="1",
               STORAGE_ROOT=str(output / "storage"), TRELLIS_URL="http://127.0.0.1:9",
               GRADIO_ANALYTICS_ENABLED="False", COVERAGE_FILE=str(output / ".coverage"),
               npm_config_cache=str(ROOT / ".ci/npm-cache"))
    def check(name, command, cwd=ROOT):
        result = run_check(name, command, cwd, env, output, args.timeout)
        receipt["checks"].append(result)
        save()
        return result["status"] == "passed"

    def save():
        receipt["seconds"] = round(time.monotonic() - started, 3)
        (output / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")

    def interrupt(signum, _frame):
        raise KeyboardInterrupt(f"signal {signum}")

    previous = {sig: signal.signal(sig, interrupt) for sig in (signal.SIGINT, signal.SIGTERM)}
    save()
    try:
        if not check("local-sockets", [sys.executable, "-c",
                "import socket; a,b=socket.socketpair(); a.close(); b.close(); "
                "s=socket.socket(); s.bind(('127.0.0.1',0)); s.close()"]):
            raise RuntimeError("local sockets are unavailable; run CI in a normal host terminal (test clients require sockets too)")
        if args.install:
            check("npm-install", ["npm", "ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"])
            if not args.mesh_python.exists():
                check("mesh-venv", [sys.executable, "-m", "venv", str(ROOT / "mesh/.venv-ci")])
            check("mesh-install", [str(args.mesh_python), "-m", "pip", "install", "-r", "mesh/requirements.txt", "pytest", "pytest-cov"])
        check("node-version", ["node", "--version"])
        check("npm-inventory", ["npm", "ls", "--depth=0"])
        check("ci-tests", [sys.executable, "-m", "unittest", "discover", "-s", "scripts/ci/tests", "-v"])
        check("lint", ["npm", "run", "lint"])
        scripts = json.loads((ROOT / "package.json").read_text())["scripts"]
        if "test" in scripts:
            check("app-tests", ["npm", "test"])
        else:
            receipt["checks"].append({"name": "app-tests", "status": "not_configured", "seconds": 0})
        if args.quick:
            check("typegen", ["node", "node_modules/next/dist/bin/next", "typegen"])
        else:
            built = check("build", ["npm", "run", "build"] + (["--", "--webpack"] if args.webpack else []))
            if built:
                check("app-http", [sys.executable, "scripts/ci/smoke.py"])
            else:
                receipt["checks"].append({"name": "app-http", "status": "blocked", "seconds": 0})
        check("typecheck", ["node", "node_modules/@typescript/native/bin/tsc", "--noEmit"])
        check("mesh-inventory", [str(args.mesh_python), "-m", "pip", "freeze"])
        check("mesh-dependencies", [str(args.mesh_python), "-m", "pip", "check"])
        check("mesh-compile", [str(args.mesh_python), "-m", "compileall", "-q", "app"], ROOT / "mesh")
        check("mesh-tests", [str(args.mesh_python), "-m", "pytest", "tests/", "-q", "-rs",
                            "--junitxml=" + str(output / "mesh.xml"), "--cov=app",
                            "--cov-report=term-missing", "--cov-report=xml:" + str(output / "mesh-coverage.xml")], ROOT / "mesh")
        receipt["status"] = "passed" if all(c["status"] in {"passed", "not_configured"} for c in receipt["checks"]) else "failed"
        if source_hash() != receipt["source_sha256"]:
            receipt["status"] = "failed"
            receipt["error"] = "source changed during the run; run again against stable source"
    except KeyboardInterrupt:
        receipt["status"] = "cancelled"
    except Exception as error:
        receipt["status"] = "failed"
        receipt["error"] = str(error)
    finally:
        save()
        for sig, handler in previous.items():
            signal.signal(sig, handler)
    print(f"{receipt['profile']} CI: {receipt['status']} in {receipt['seconds']}s; {output / 'receipt.json'}")
    if receipt.get("error"):
        print(receipt["error"], file=sys.stderr)
    return 0 if receipt["status"] == "passed" else 1


if __name__ == "__main__":
    sys.exit(main())
