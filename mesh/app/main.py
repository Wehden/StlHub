"""stlhub-mesh: TRELLIS image-to-3D plus mesh conditioning, as an HTTP service.

The app (Next.js, MIT, TypeScript) cannot do this work in-process: the repair
ladder is Python, the GPL mender must stay behind a process boundary, and TRELLIS
must be driven strictly one job at a time. So it lives here and the app polls.
"""

from __future__ import annotations

import logging
import os

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from . import jobs, trellis

logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO"),
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)

MAX_UPLOAD_BYTES = int(os.environ.get("MAX_UPLOAD_BYTES", 16 * 1024 * 1024))

app = FastAPI(title="stlhub-mesh", version="0.1.0")


@app.get("/healthz")
def healthz() -> dict:
    """Liveness plus a TRELLIS reachability read.

    `status` stays "ok" when TRELLIS is unreachable: this service is up and can
    still accept and queue work, and a readiness probe that failed whenever a
    shared Jetson was busy would restart this pod for someone else's problem.
    """
    return {
        "status": "ok",
        "trellis_reachable": trellis.reachable(),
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
) -> dict:
    if resolution not in {"512", "1024", "1536"}:
        raise HTTPException(400, "resolution must be one of 512, 1024, 1536")

    data = await image.read()
    if not data:
        raise HTTPException(400, "the uploaded image was empty")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, f"image exceeds {MAX_UPLOAD_BYTES} bytes")

    job = jobs.submit(
        data,
        image.filename or "reference.png",
        seed=seed,
        resolution=resolution,
        ss_sampling_steps=ss_sampling_steps,
        decimation_target=decimation_target,
        target_max_mm=target_max_mm,
    )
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
