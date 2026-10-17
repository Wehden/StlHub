#!/usr/bin/env python3
"""Measure job visibility across a process replacement without using a GPU.

Run with the mesh Python environment. Exit 1 means an accepted job was not recovered.
This is an acceptance probe, not a test that treats current data loss as success.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def main():
    mesh = Path(__file__).resolve().parents[2] / "mesh"
    with tempfile.TemporaryDirectory(prefix="stlhub-restart-") as work:
        env = dict(os.environ, PYTHONPATH=str(mesh), TRELLIS_URL="http://127.0.0.1:9",
                   TRELLIS_REACHABLE_TIMEOUT_S="0.1", DIAGNOSTIC_WORK=work)
        common = '''import json,os
from pathlib import Path
from app import jobs
jobs.WORK_ROOT=Path(os.environ["DIAGNOSTIC_WORK"])
jobs.ensure_worker=lambda:None
'''
        def process(code):
            result = subprocess.run([sys.executable, "-c", common + code], env=env,
                                    text=True, capture_output=True, timeout=30)
            if result.returncode:
                raise RuntimeError(result.stderr)
            return json.loads(result.stdout)
        before = process('''jobs.ensure_worker=lambda:None
j=jobs.submit(b"diagnostic input; no inference is invoked", "reference.png")
print(json.dumps({"id":j.job_id,"status":j.status,"reference_exists":j.image_path.exists()}))
''')
        env["DIAGNOSTIC_JOB"] = before["id"]
        after = process('''from fastapi.testclient import TestClient
from app.main import app
job_id=os.environ["DIAGNOSTIC_JOB"]
response=TestClient(app).get("/jobs/"+job_id)
print(json.dumps({"http_status":response.status_code,"body":response.json(),
 "reference_exists":(jobs.WORK_ROOT/job_id/"reference.png").exists()}))
''')
        print(json.dumps({"before": before, "after": after,
                          "scope": "fresh processes sharing scratch; worker disabled; no GPU calls"}, indent=2))
        recovered = (after["http_status"] == 200
                     and after["body"].get("job_id") == before["id"]
                     and after["body"].get("status") in {"queued", "running", "done", "error"}
                     and after["reference_exists"])
        return 0 if recovered else 1


if __name__ == "__main__":
    sys.exit(main())
