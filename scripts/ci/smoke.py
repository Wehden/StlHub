#!/usr/bin/env python3
"""Serve the production app on loopback and verify SQLite, OpenSCAD and HTML."""
import json
import os
from pathlib import Path
import re
import shutil
import socket
import signal
import subprocess
import time
import urllib.error
import urllib.request

from local import ROOT, stop


def main() -> None:
    # local.py supplies a fresh database and strips credentials. Avoid accidental
    # use against a developer's data if this helper is invoked separately.
    if os.environ.get("CI") != "1" or not Path(os.environ.get("STORAGE_ROOT", "")).is_absolute():
        raise RuntimeError("Run this helper through scripts/ci/local.py")
    def interrupt(_signum, _frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupt)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    standalone = ROOT / ".next/standalone"
    # Match Dockerfile's deployment layout, per Next's output documentation.
    shutil.copytree(ROOT / "public", standalone / "public", dirs_exist_ok=True)
    shutil.copytree(ROOT / ".next/static", standalone / ".next/static", dirs_exist_ok=True)
    env = dict(os.environ, HOSTNAME="127.0.0.1", PORT=str(port))
    process = subprocess.Popen(["node", str(standalone / "server.js")],
                               cwd=standalone, env=env, start_new_session=True)
    # Ignore operator HTTP proxies even when run outside the orchestrator.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        deadline = time.monotonic() + 30
        while True:
            if process.poll() is not None:
                raise RuntimeError(f"app exited before readiness: {process.returncode}")
            try:
                with opener.open(f"http://127.0.0.1:{port}/api/health", timeout=2) as response:
                    body = json.load(response)
                    assert response.status == 200
                break
            except urllib.error.HTTPError as error:
                body = json.load(error)
                checks = body.get("checks", {})
                starting = checks.get("preview", {}).get("detail") == "Preview render check starting"
                if (error.code != 503 or not starting or time.monotonic() >= deadline
                        or not checks.get("database", {}).get("ok")
                        or not checks.get("openscad", {}).get("ok")):
                    raise
                time.sleep(0.1)
            except (urllib.error.URLError, TimeoutError):
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.1)
        assert body["status"] == "ok", body
        assert body["checks"]["database"]["ok"] is True, body
        assert body["checks"]["openscad"]["ok"] is True, body
        assert body["checks"]["preview"]["ok"] is True, body
        print(json.dumps({"path": "/api/health", "status": 200, "checks": body["checks"]}))
        with opener.open(f"http://127.0.0.1:{port}/", timeout=10) as response:
            html = response.read().decode()
            assert response.status == 200 and "<html" in html.lower()
            print(json.dumps({"path": "/", "status": response.status, "html_bytes": len(html)}))
        assets = set(re.findall(r'(?:src|href)="(/_next/static/[^"?]+)', html))
        assert any(path.endswith(".js") for path in assets), "no script assets in the page"
        assert any(path.endswith(".css") for path in assets), "no stylesheet assets in the page"
        for path in sorted(assets):
            with opener.open(f"http://127.0.0.1:{port}{path}", timeout=5) as response:
                assert response.status == 200 and response.read(), path
        print(json.dumps({"static_assets_served": len(assets)}))
    finally:
        stop(process)


if __name__ == "__main__":
    main()
