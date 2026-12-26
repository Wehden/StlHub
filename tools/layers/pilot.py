"""Local pilot only. Serve on 127.0.0.1 with one worker and no public ingress."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import hashlib
import os
from pathlib import Path
import secrets
import signal
import subprocess
import sys
import tempfile
from threading import Lock

from fastapi import FastAPI, HTTPException, Request, Response

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
engine = Path(os.environ.get("STL_LAYER_ENGINE", "/usr/bin/prusa-slicer"))
token = os.environ.get("STL_LAYER_TOKEN", "")
busy = Lock()
pool = ThreadPoolExecutor(max_workers=1)
MAX_SOURCE = 50_000_084


def run(data: bytearray):
    with tempfile.TemporaryDirectory(prefix="layers-") as root:
        folder = Path(root)
        (folder / "source").write_bytes(data)
        process = subprocess.Popen(
            [sys.executable, "-B", "-s", str(Path(__file__).resolve().with_name("worker.py")), str(engine)],
            cwd=root, env={"PATH": "/usr/bin:/bin", "HOME": root, "TMPDIR": root,
                           "LANG": "C.UTF-8", "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "2"},
            start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        try:
            if process.wait(timeout=65):
                raise ValueError("No usable slice")
        finally:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
        result = folder / "result"
        if not 16 <= result.stat().st_size <= 11_002_052:
            raise ValueError("Invalid slice size")
        return result.read_bytes()


@app.post("/slice")
async def slice_preview(request: Request):
    if len(token) < 32 or not secrets.compare_digest(request.headers.get("authorization", "").encode(), ("Bearer " + token).encode()):
        raise HTTPException(403)
    if not engine.is_absolute() or not engine.is_file():
        raise HTTPException(503)
    if not busy.acquire(blocking=False):
        raise HTTPException(429)
    submitted = False
    try:
        data = bytearray()
        async with asyncio.timeout(8):
            async for chunk in request.stream():
                if len(data) + len(chunk) > MAX_SOURCE:
                    raise HTTPException(413)
                data.extend(chunk)
        if not data or hashlib.sha256(data).hexdigest() != request.headers.get("x-stl-sha256"):
            raise HTTPException(400)
        work = asyncio.get_running_loop().run_in_executor(pool, run, data)
        # The gate follows the subprocess, including after a client disconnect.
        work.add_done_callback(lambda _: busy.release())
        submitted = True
        result = await asyncio.shield(work)
        return Response(result, media_type="application/octet-stream", headers={"Cache-Control": "private, no-store"})
    except (TimeoutError, subprocess.TimeoutExpired):
        raise HTTPException(504) from None
    except (ValueError, OSError):
        raise HTTPException(422) from None
    finally:
        if not submitted:
            busy.release()
