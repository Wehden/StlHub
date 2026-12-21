"""stlhub-mesh: TRELLIS image-to-3D plus mesh conditioning, as an HTTP service.

The app (Next.js, MIT, TypeScript) cannot do this work in-process: the repair
ladder is Python, the GPL mender must stay behind a process boundary, and TRELLIS
must be driven strictly one job at a time. So it lives here and the app polls.
"""

from __future__ import annotations

import asyncio
import logging
import os
import threading
import time

from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from . import durable_trellis, jobs, trellis

logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO"),
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)

MAX_UPLOAD_BYTES = int(os.environ.get("MAX_UPLOAD_BYTES", 16 * 1024 * 1024))

app = FastAPI(title="stlhub-mesh", version="0.1.0")


# TRELLIS reachability is sampled in the background and served from memory. The
# handler used to call trellis.reachable() inline — a network call with a 5s
# timeout — behind probes whose Kubernetes default timeout is ONE second. A slow
# TRELLIS therefore failed liveness and restarted this pod, discarding its
# in-memory queue: precisely the outcome the endpoint was written to avoid.
_trellis = {"reachable": False, "checked_at": 0.0}
TRELLIS_PROBE_INTERVAL_S = float(os.environ.get("TRELLIS_PROBE_INTERVAL_S", "15"))


def _watch_trellis() -> None:
    while True:
        _trellis["reachable"] = trellis.reachable()
        _trellis["checked_at"] = time.time()
        time.sleep(TRELLIS_PROBE_INTERVAL_S)


jobs.recover()
jobs.ensure_worker()

threading.Thread(target=_watch_trellis, name="trellis-probe", daemon=True).start()


@app.get("/livez")
def livez() -> dict:
    """Liveness. Purely local: this process is up and serving. Nothing here may
    depend on TRELLIS or any other downstream."""
    return {"status": "ok"}


@app.get("/healthz")
def healthz() -> dict:
    """Readiness plus a TRELLIS reachability read, served from memory.

    `status` stays "ok" when TRELLIS is unreachable: this service can still
    accept and queue work, and failing readiness whenever a shared Jetson was
    busy would pull this pod out of service for someone else's problem.
    """
    return {
        "status": "ok",
        "trellis_reachable": _trellis["reachable"],
        "trellis_checked_age_s": (
            round(time.time() - _trellis["checked_at"], 1)
            if _trellis["checked_at"]
            else None
        ),
        "trellis_url": trellis.TRELLIS_URL,
        "queue_depth": jobs.queue_depth(),
    }


@app.post("/jobs", status_code=202)
async def create_job(
    image: UploadFile = File(...),
    seed: int = Form(0),
    resolution: str = Form("1024"),
    ss_sampling_steps: int = Form(12),
    decimation_target: int = Form(200_000),
    target_max_mm: float = Form(60.0),
    allow_voxel_remesh: bool = Form(False),
    request_id: str | None = Form(None),
) -> dict:
    if resolution not in {"512", "1024", "1536"}:
        raise HTTPException(400, "resolution must be one of 512, 1024, 1536")

    data = await image.read()
    if not data:
        raise HTTPException(400, "the uploaded image was empty")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, f"image exceeds {MAX_UPLOAD_BYTES} bytes")

    try:
        job = await asyncio.to_thread(
            jobs.submit, data,
            image.filename or "reference.png",
            seed=seed,
            resolution=resolution,
            ss_sampling_steps=ss_sampling_steps,
            decimation_target=decimation_target,
            target_max_mm=target_max_mm,
            allow_voxel_remesh=allow_voxel_remesh,
            request_id=request_id,
        )
    except durable_trellis.ExportUnavailable as exc:
        raise HTTPException(503, {
            "code": "export_unavailable_before_admission",
            "request_id": request_id,
            "message": str(exc),
        }) from exc
    except ValueError as exc:
        raise HTTPException(409, "Invalid or conflicting reconstruction request identifier") from exc
    except (RuntimeError, OSError) as exc:
        raise HTTPException(503, "Reconstruction admission unavailable; saved jobs need recovery") from exc
    return job.as_dict()


@app.get("/jobs/{job_id}")
def read_job(job_id: str) -> dict:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    return job.as_dict()


@app.get("/jobs/{job_id}/stl")
def read_job_stl(job_id: str) -> FileResponse:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    if job.status != "done":
        raise HTTPException(409, f"job is {job.status}, not done")
    if not job.stl_path.exists():
        raise HTTPException(410, "the STL for this job has been reaped")
    return FileResponse(
        job.stl_path,
        media_type="model/stl",
        filename=f"{job_id}.stl",
    )


@app.get("/jobs/{job_id}/original")
def read_original(job_id: str) -> FileResponse:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    path = job.dir / "reconstruction.glb"
    if job.status != "done":
        raise HTTPException(409, "Original not ready")
    if not path.exists():
        raise HTTPException(410, "Original unavailable")
    return FileResponse(path, media_type="model/gltf-binary", filename="original.glb")


@app.post("/jobs/{job_id}/ack")
def acknowledge_job(job_id: str) -> dict:
    try:
        jobs.acknowledge(job_id)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"ok": True}


@app.delete("/jobs/{job_id}")
def abandon_job(job_id: str) -> dict:
    jobs.abandon(job_id)
    return {"ok": True, "withdrawal_version": 1}


@app.post("/jobs/{job_id}/withdraw")
async def withdraw_job(job_id: str, request: Request) -> dict:
    # Only the URL identifies the exact request the app committed to remove.
    async for chunk in request.stream():
        if chunk:
            raise HTTPException(400, "Withdrawal requests must have an empty body")
    try:
        await asyncio.to_thread(jobs.withdraw, job_id)
    except ValueError as exc:
        raise HTTPException(400, "Invalid reconstruction request ID") from exc
    except (RuntimeError, OSError) as exc:
        raise HTTPException(503, "Could not confirm reconstruction withdrawal") from exc
    return {"withdrawn": True, "job_id": job_id, "withdrawal_version": 1}


@app.get("/activity")
def activity() -> dict:
    return {**jobs.activity(), "withdrawal_version": 1}


@app.post("/jobs/{job_id}/reconcile")
def reconcile_job(job_id: str, authorization: str | None = Header(default=None)) -> dict:
    import secrets
    token = os.environ.get("RELEASE_CONTROL_TOKEN", "")
    if len(token) < 32 or not secrets.compare_digest(authorization or "", "Bearer " + token):
        raise HTTPException(403, "Release authentication required")
    try:
        jobs.reconcile(job_id)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"ok": True}


_operation_lock = jobs.surface_work_lock


@app.post("/operations")
async def mesh_operation(
    request: Request,
    mesh: UploadFile = File(...),
    operation: str = Form(...),
    strength: str = Form("medium"),
    rotation: str = Form("null"),
    target_longest_mm: str | None = Form(None),
) -> dict:
    import base64, json, signal, subprocess, sys, tempfile
    from pathlib import Path

    form = await request.form()
    inspecting = operation == "inspect"
    if "cavities" in form.getlist("operation"):
        keys = sorted(key for key, _ in form.multi_items())
        if keys not in (["mesh", "operation"], ["mesh", "operation", "strength"]):
            raise HTTPException(400, "Fill sealed spaces without other changes")
    if "inspect" in form.getlist("operation"):
        # Reject even explicit defaults and duplicate fields.
        if (sorted(key for key, _ in form.multi_items()) != ["mesh", "operation"]
                or Path(mesh.filename or "").suffix.lower() != ".stl"):
            raise HTTPException(400, "Inspection requires an STL without edit parameters")
    if operation not in {"inspect", "repair", "smooth", "orient", "solidify", "resize", "thicken", "cavities"} or strength not in {
        "light",
        "medium",
        "strong",
    }:
        raise HTTPException(400, "Unknown operation or strength")
    try:
        turn = json.loads(rotation)
        if operation == "orient" and (not isinstance(turn, dict) or turn.get("axis") not in ("x", "y", "z") or turn.get("degrees") not in (-90, 90, 180)):
            raise ValueError()
    except (ValueError, TypeError):
        raise HTTPException(400, "Specify a valid axis and rotation")
    suffix = Path(mesh.filename or "").suffix.lower()
    if suffix not in {".stl", ".glb"}:
        raise HTTPException(400, "Expected STL or GLB")
    if operation == "cavities" and (suffix != ".stl" or turn is not None or strength != "medium"):
        raise HTTPException(400, "Fill sealed spaces on a saved STL without other changes")
    if operation == "thicken" and (suffix != ".stl" or turn is not None):
        raise HTTPException(400, "Thickening requires a saved STL without rotation")
    target = None
    if operation == "resize":
        if suffix != ".stl" or turn is not None:
            raise HTTPException(400, "Resize requires the saved STL without rotation")
        try:
            target = json.loads(target_longest_mm or "null")
            if type(target) not in (int, float) or not 1 <= target <= 2000:
                raise ValueError()
        except (ValueError, RecursionError):
            raise HTTPException(400, "Specify a longest side between 1 and 2000 mm")
    elif target_longest_mm is not None:
        raise HTTPException(400, "A target size is only valid for resize")
    data = await mesh.read(64 * 1024 * 1024 + 1)
    if not data or len(data) > 64 * 1024 * 1024:
        raise HTTPException(413, "Mesh must be between 1 byte and 64 MiB")
    if not _operation_lock.acquire(blocking=False):
        raise HTTPException(429, "Mesh processing is busy; retry shortly")

    def run():
        with tempfile.TemporaryDirectory(prefix="mesh-operation-") as directory:
            root = Path(directory)
            source = root / f"input{suffix}"
            output = root / "output.stl"
            report = root / "report.json"
            source.write_bytes(data)
            process = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "app.operations",
                    str(source),
                    str(output),
                    str(report),
                    operation,
                    strength,
                    rotation,
                    json.dumps(target),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
                env={**os.environ, "OPENBLAS_NUM_THREADS": "1"},
            )
            try:
                process.wait(timeout=60 if inspecting else 180)
            finally:
                # MeshFix is a grandchild; terminate the entire group on timeout.
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()
            if process.returncode or not report.exists():
                if inspecting:
                    raise HTTPException(422, "Could not inspect this STL")
                refusal = report.with_suffix(".refusal")
                if operation in {"thicken", "solidify", "cavities"} and refusal.is_file():
                    raise HTTPException(422, f"{refusal.read_text()}. Original retained.")
                if operation == "thicken":
                    raise HTTPException(422, "Could not verify the thicker shell. Original retained.")
                raise HTTPException(422, "Mesh operation failed; original retained")
            if inspecting and report.stat().st_size > 16 * 1024:
                raise HTTPException(422, "Invalid inspection report")
            result = json.loads(report.read_text())
            if inspecting:
                return result
            if operation in {"repair", "solidify", "thicken", "cavities"} and result["watertight"]:
                if result["quality"]["degenerate_faces"]:
                    raise HTTPException(422, "Collapsed triangles remain. Original retained.")
                contacts = result["quality"].get("singular_vertices")
                if type(contacts) is not int or contacts != 0:
                    reason = ("Some surfaces touch only at a point" if contacts
                              else "Could not check point contacts")
                    raise HTTPException(422, f"{reason}. Original retained.")
            return {
                "source_stl": base64.b64encode(
                    (root / "baseline.stl").read_bytes()
                ).decode(),
                "stl": base64.b64encode(output.read_bytes()).decode(),
                "report": result,
            }

    def locked_run():
        try:
            return run()
        except subprocess.TimeoutExpired:
            raise HTTPException(504, "Operation timed out; original retained")
        finally:
            _operation_lock.release()

    # The worker owns the lock even if its HTTP waiter is cancelled.
    return await asyncio.to_thread(locked_run)
