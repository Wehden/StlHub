"""Strictly serial job queue.

TRELLIS is one GPU on one replica and holds per-session server state between
`/image_to_3d` and `/extract_glb`, so two concurrent jobs would both contend for
the card and risk reading each other's state. One worker thread, one job at a
time, is the correct concurrency here — not a limitation to be tuned away.

State is in memory: a restart loses queued jobs, which is why the app treats a
job that stops advancing as failed rather than assuming it will resume.
"""

from __future__ import annotations

import logging
import queue
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from . import trellis
from .condition import condition

log = logging.getLogger("stlhub.mesh.jobs")

WORK_ROOT = Path("/work")
# A finished job's files are kept so the app can fetch the STL, then reaped.
RETENTION_S = 6 * 3600


@dataclass
class Job:
    job_id: str
    image_path: Path
    seed: int
    resolution: str
    ss_sampling_steps: int
    decimation_target: int
    target_max_mm: float
    allow_voxel_remesh: bool = False
    status: str = "queued"
    stage: str | None = "queued"
    progress: float = 0.0
    error: str | None = None
    report: dict | None = None
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None

    @property
    def dir(self) -> Path:
        return WORK_ROOT / self.job_id

    @property
    def stl_path(self) -> Path:
        return self.dir / "model.stl"

    def as_dict(self) -> dict:
        return {
            "job_id": self.job_id,
            "status": self.status,
            "stage": self.stage,
            "progress": round(self.progress, 3),
            "error": self.error,
            "report": self.report,
        }


_jobs: dict[str, Job] = {}
_lock = threading.Lock()
# Conditioning and explicit operations share the pod's memory budget.
surface_work_lock = threading.Lock()
_pending: queue.Queue[str] = queue.Queue()
_worker: threading.Thread | None = None


def submit(
    image_bytes: bytes,
    filename: str,
    *,
    seed: int = 0,
    resolution: str = "1024",
    ss_sampling_steps: int = 12,
    decimation_target: int = 200_000,
    target_max_mm: float = 60.0,
    allow_voxel_remesh: bool = False,
) -> Job:
    job_id = uuid.uuid4().hex
    job_dir = WORK_ROOT / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    suffix = Path(filename).suffix.lower() or ".png"
    image_path = job_dir / f"reference{suffix}"
    image_path.write_bytes(image_bytes)

    job = Job(
        job_id=job_id,
        image_path=image_path,
        seed=seed,
        resolution=resolution,
        ss_sampling_steps=ss_sampling_steps,
        decimation_target=decimation_target,
        target_max_mm=target_max_mm,
        allow_voxel_remesh=allow_voxel_remesh,
    )
    with _lock:
        _jobs[job_id] = job
    _pending.put(job_id)
    ensure_worker()
    log.info("queued job %s (queue depth %d)", job_id, _pending.qsize())
    return job


def get(job_id: str) -> Job | None:
    with _lock:
        return _jobs.get(job_id)


def queue_depth() -> int:
    return _pending.qsize()


def ensure_worker() -> None:
    global _worker
    if _worker is not None and _worker.is_alive():
        return
    _worker = threading.Thread(target=_run_forever, name="mesh-worker", daemon=True)
    _worker.start()


def _run_forever() -> None:
    while True:
        try:
            job_id = _pending.get(timeout=30)
        except queue.Empty:
            _reap()
            continue
        job = get(job_id)
        if job is None:
            continue
        try:
            _process(job)
        except Exception as exc:  # one bad job must not kill the worker
            log.exception("job %s failed", job_id)
            job.status = "error"
            job.stage = "failed"
            job.error = str(exc)
            job.finished_at = time.time()
        finally:
            _pending.task_done()


def _process(job: Job) -> None:
    job.status = "running"
    log.info("starting job %s", job.job_id)

    def progress(stage: str, fraction: float) -> None:
        job.stage = stage
        job.progress = fraction

    glb = job.dir / "reconstruction.glb"
    trellis.reconstruct(
        job.image_path,
        glb,
        seed=job.seed,
        resolution=job.resolution,
        ss_sampling_steps=job.ss_sampling_steps,
        decimation_target=job.decimation_target,
        progress=progress,
    )

    progress("conditioning mesh", 0.8)
    with surface_work_lock:
        report = condition(glb, job.stl_path, target_max_mm=job.target_max_mm,
                           allow_voxel_remesh=job.allow_voxel_remesh)
    job.report = report.as_dict()

    if not job.stl_path.exists():
        raise RuntimeError("Conditioning finished but wrote no STL.")

    job.status = "done"
    job.stage = "done"
    job.progress = 1.0
    job.finished_at = time.time()
    log.info(
        "finished job %s: watertight=%s faces %s->%s",
        job.job_id,
        report.watertight,
        report.faces_in,
        report.faces_out,
    )


def _reap() -> None:
    """Drop finished jobs, and their files, once the app has had time to collect."""
    cutoff = time.time() - RETENTION_S
    with _lock:
        stale = [
            job
            for job in _jobs.values()
            if job.finished_at is not None and job.finished_at < cutoff
        ]
        for job in stale:
            _jobs.pop(job.job_id, None)
    for job in stale:
        try:
            for child in sorted(job.dir.rglob("*"), reverse=True):
                child.unlink() if child.is_file() else child.rmdir()
            job.dir.rmdir()
        except OSError as exc:
            log.warning("could not reap %s: %s", job.dir, exc)
