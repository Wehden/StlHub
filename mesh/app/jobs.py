"""Strictly serial job queue.

TRELLIS is one GPU on one replica and holds per-session server state between
`/image_to_3d` and `/extract_glb`, so two concurrent jobs would both contend for
the card and risk reading each other's state. One worker thread, one job at a
time, is the correct concurrency here — not a limitation to be tuned away.

Accepted jobs and artifacts are journaled on /work. An interrupted remote
legacy session is held for operator reconciliation. Durable executions reconnect
by ID and retry once only after an explicit stopped receipt.
"""

from __future__ import annotations

import fcntl
import json
import os
import logging
import queue
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path

from . import trellis, durable_trellis
from .condition import condition

log = logging.getLogger("stlhub.mesh.jobs")

WORK_ROOT = Path(os.environ.get("MESH_WORK_ROOT", "/work"))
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
    collected: bool = False
    reconciled: bool = False
    remote_finished: bool = False
    # None preserves the conservative hold for journals from older versions.
    remote_started: bool | None = None
    abandoned: bool = False
    provider_state: dict | None = None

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
            "created_at": self.created_at,
            "retry_safe": not self.abandoned and self.status == "error" and (self.stage != "interrupted" or self.reconciled),
        }


_jobs: dict[str, Job] = {}
_lock = threading.RLock()
# Conditioning and explicit operations share the pod's memory budget.
surface_work_lock = threading.Lock()
# Keep the request-ID check and admission atomic without blocking worker
# checkpoints or health reads during the provider capability check.
_admission_lock = threading.Lock()
_pending: queue.Queue[str] = queue.Queue()
_worker: threading.Thread | None = None


_loaded_root: Path | None = None
_journal_lock = None
_storage_error: str | None = None


def _persist(job: Job) -> None:
    global _storage_error
    with _lock:
        try:
            _write_journal(job)
        except Exception:
            _storage_error = "Job journal write failed; operator recovery required"
            raise


def _write_journal(job: Job) -> None:
    """Atomic journal replacement; acknowledgement follows file and directory fsync."""
    job.dir.mkdir(parents=True, exist_ok=True)
    data = asdict(job)
    data["image_path"] = job.image_path.name
    temporary = job.dir / "job.json.tmp"
    with temporary.open("w") as stream:
        json.dump(data, stream, allow_nan=False)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, job.dir / "job.json")
    fd = os.open(job.dir, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def recover() -> None:
    global _loaded_root, _journal_lock
    with _lock:
        if _loaded_root == WORK_ROOT:
            return
        WORK_ROOT.mkdir(parents=True, exist_ok=True)
        if _journal_lock is not None:
            _journal_lock.close()
        _journal_lock = (WORK_ROOT / ".worker.lock").open("a")
        fcntl.flock(_journal_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for marker in WORK_ROOT.glob("*/job.reaped"):
            _remove_reaped(marker.parent)
        recovered = {}
        for journal in sorted(WORK_ROOT.glob("*/job.json")):
            data = json.loads(journal.read_text())
            if data["job_id"] != journal.parent.name or Path(data["image_path"]).name != data["image_path"]:
                raise ValueError("Invalid job journal: " + str(journal))
            data["image_path"] = journal.parent / data["image_path"]
            job = Job(**data)
            if job.status not in {"queued", "running", "done", "error"}:
                raise ValueError("Invalid job state: " + str(journal))
            if not job.image_path.is_file():
                raise ValueError("Missing accepted job input: " + str(journal))
            if job.status == "running" and job.provider_state is not None:
                job.status = "queued"
                job.stage = "Reconnecting to the previous GPU execution"
                _persist(job)
            if job.status == "running":
                job.status = "error"
                job.stage = "interrupted" if job.remote_started is not False and not job.remote_finished else "failed"
                job.error = ("Reconstruction interrupted by a service restart before submission or after remote completion. Your reference is saved and can be retried." if job.stage == "failed" else "Reconstruction interrupted by a service restart. Your reference is saved. Retry is held until the previous GPU session is confirmed stopped.")
                job.finished_at = time.time()
                job.collected = job.abandoned
                _persist(job)
            if job.status == "done" and not job.stl_path.is_file():
                raise ValueError("Missing completed job output: " + str(journal))
            # A crash can separate committing the marker from the journal.
            # Resolve it before this process can enqueue work.
            if _withdrawn(job.job_id) and not job.abandoned:
                _abandon(job)
            recovered[job.job_id] = job
        _jobs.clear()
        _jobs.update(recovered)
        while not _pending.empty():
            _pending.get_nowait()
            _pending.task_done()
        for job in sorted(recovered.values(), key=lambda j: j.created_at):
            if job.status == "queued":
                _pending.put(job.job_id)
        _loaded_root = WORK_ROOT


def recovery_held() -> bool:
    recover()
    with _lock:
        return any(j.stage == "interrupted" and not j.reconciled for j in _jobs.values())


def reconcile(job_id: str) -> None:
    """Operator-only after confirming the old provider session is stopped."""
    with _lock:
        job = get(job_id)
        if job is None or job.stage != "interrupted":
            raise ValueError("No interrupted job")
        job.reconciled = True
        _persist(job)
    ensure_worker()


def acknowledge(job_id: str) -> None:
    with _lock:
        job = get(job_id)
        if job is None or job.status not in {"done", "error"}:
            raise ValueError("Job is not terminal")
        job.collected = True
        _persist(job)


def abandon(job_id: str) -> None:
    # Admission can be waiting for capability proof off the HTTP event loop.
    # A concurrent deletion must observe the published job or a refusal.
    with _admission_lock, _lock:
        job = get(job_id)
        if job is not None:
            _abandon(job)


def _abandon(job: Job) -> None:
    job.abandoned = True
    # Restart also queues reconnects. Keep observing any possible remote
    # execution, even after deletion, until its own receipt proves stop.
    state = job.provider_state
    if job.status == "queued" and (state is None or (isinstance(state, dict) and state.get("submitted") is False)):
        job.status, job.stage = "error", "cancelled"
        job.error = "Project deleted before reconstruction started."
        job.finished_at = time.time()
    if job.status in {"done", "error"}:
        job.collected = True
    _persist(job)


def _marker(key: uuid.UUID) -> Path:
    # Keep only the canonical ID outside all reaped artifact directories.
    return WORK_ROOT / (".withdrawn-" + key.hex)


def _withdrawn(job_id: str) -> bool:
    try:
        _marker(uuid.UUID(job_id)).lstat()
    except FileNotFoundError:
        return False
    return True


def withdraw(job_id: str) -> None:
    """Close new admission permanently after the app has committed deletion."""
    global _storage_error
    key = uuid.UUID(job_id)
    if job_id not in {key.hex, str(key)}:
        raise ValueError("Expected a canonical or legacy job ID")
    with _admission_lock, _lock:
        recover()
        if _storage_error:
            raise RuntimeError(_storage_error)
        # Server-assigned legacy IDs use hex, client-assigned IDs use hyphens.
        matches = [j for alias in (key.hex, str(key)) if (j := _jobs.get(alias))]
        if len(matches) > 1:
            raise RuntimeError("Ambiguous reconstruction ID")
        try:
            # Repeat both syncs even when retrying an uncertain response.
            fd = os.open(_marker(key), os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
            fd = os.open(WORK_ROOT, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        except OSError:
            _storage_error = "Withdrawal persistence failed; operator recovery required"
            raise
        for job in matches:
            _abandon(job)


def activity() -> dict:
    recover()
    if _storage_error:
        raise RuntimeError(_storage_error)
    with _lock:
        return {"active": sum(j.status in {"queued", "running"} for j in _jobs.values()),
                "uncollected": sum(j.status == "done" and not j.collected for j in _jobs.values()),
                "recovery_held": recovery_held()}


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
    request_id: str | None = None,
) -> Job:
    with _admission_lock:
        return _admit(image_bytes, filename, seed, resolution, ss_sampling_steps,
                      decimation_target, target_max_mm, allow_voxel_remesh, request_id)


def _admit(image_bytes, filename, seed, resolution, ss_sampling_steps,
           decimation_target, target_max_mm, allow_voxel_remesh, request_id):
    recover()
    if _storage_error:
        raise RuntimeError(_storage_error)
    job_id = str(uuid.UUID(request_id)) if request_id else uuid.uuid4().hex
    with _lock:
        existing = _jobs.get(job_id)
        if existing:
            if (existing.image_path.read_bytes() != image_bytes or
                (existing.seed, existing.resolution, existing.ss_sampling_steps, existing.decimation_target,
                 existing.target_max_mm, existing.allow_voxel_remesh) !=
                (seed, resolution, ss_sampling_steps, decimation_target, target_max_mm, allow_voxel_remesh)):
                raise ValueError("Request identifier already belongs to different input")
            return existing
        if _withdrawn(job_id):
            raise ValueError("Reconstruction request withdrawn")
    if recovery_held():
        raise RuntimeError("GPU recovery pending; no new reconstruction was accepted.")
    provider_state = durable_trellis.admission_state(job_id, trellis.TRELLIS_URL)
    if _storage_error or recovery_held():
        raise RuntimeError("Reconstruction admission unavailable during recovery")
    job_dir = WORK_ROOT / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    fd = os.open(WORK_ROOT, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

    suffix = Path(filename).suffix.lower() or ".png"
    image_path = job_dir / f"reference{suffix}"
    with image_path.open("wb") as stream:
        stream.write(image_bytes)
        stream.flush()
        os.fsync(stream.fileno())

    job = Job(
        job_id=job_id,
        remote_started=False,
        image_path=image_path,
        seed=seed,
        resolution=resolution,
        ss_sampling_steps=ss_sampling_steps,
        decimation_target=decimation_target,
        target_max_mm=target_max_mm,
        allow_voxel_remesh=allow_voxel_remesh,
        provider_state=provider_state,
    )
    with _lock:
        _persist(job)
        _jobs[job_id] = job
    _pending.put(job_id)
    ensure_worker()
    log.info("queued job %s (queue depth %d)", job_id, _pending.qsize())
    return job


def get(job_id: str) -> Job | None:
    recover()
    with _lock:
        return _jobs.get(job_id)


def queue_depth() -> int:
    return _pending.qsize()


def ensure_worker() -> None:
    global _worker
    recover()
    with _lock:
        if _worker is not None and _worker.is_alive():
            return
        _worker = threading.Thread(target=_run_forever, name="mesh-worker", daemon=True)
        _worker.start()


def _run_forever() -> None:
    while True:
        if _storage_error or recovery_held():
            time.sleep(1)
            continue
        try:
            job_id = _pending.get(timeout=30)
        except queue.Empty:
            _reap()
            continue
        job = get(job_id)
        if job is None or job.status != "queued":
            _pending.task_done()
            continue
        try:
            _process(job)
        except Exception as exc:  # one bad job must not kill the worker
            log.exception("job %s failed", job_id)
            with _lock:
                job.status = "error"
                job.stage = "interrupted" if job.remote_started is not False and not job.remote_finished else "failed"
                job.error = str(exc)
                job.finished_at = time.time()
                job.collected = job.abandoned
                _persist(job)
        finally:
            _pending.task_done()


def _process(job: Job) -> None:
    with _lock:
        if job.status != "queued":
            return
        job.status = "running"
        _persist(job)
    log.info("starting job %s", job.job_id)

    def progress(stage: str, fraction: float) -> None:
        job.stage = stage
        job.progress = fraction
        _persist(job)

    def session_starting() -> None:
        # Persist before submit: losing its response must never permit replay.
        job.remote_started = True
        _persist(job)

    glb = job.dir / "reconstruction.glb"
    if job.provider_state is not None:
        session_starting()
        try:
            durable_trellis.reconstruct(
                job.image_path, glb, job.provider_state, checkpoint=lambda: _persist(job),
                progress=progress, retry_allowed=lambda: not job.abandoned, seed=job.seed, resolution=job.resolution,
                ss_sampling_steps=job.ss_sampling_steps, decimation_target=job.decimation_target,
            )
        except durable_trellis.StoppedExecutionError:
            job.remote_finished = True
            _persist(job)
            raise
    else:
        trellis.reconstruct(
            job.image_path,
            glb,
            seed=job.seed,
            resolution=job.resolution,
            ss_sampling_steps=job.ss_sampling_steps,
            decimation_target=job.decimation_target,
            progress=progress,
            session_starting=session_starting,
        )

    job.remote_finished = True
    progress("conditioning mesh", 0.8)
    with surface_work_lock:
        report = condition(glb, job.stl_path, target_max_mm=job.target_max_mm,
                           allow_voxel_remesh=job.allow_voxel_remesh)
    job.report = report.as_dict()
    if job.provider_state and "export_mode" in job.provider_state:
        # The app archives this report against the saved generation.
        job.report["export_mode"] = job.provider_state["export_mode"]

    if not job.stl_path.exists():
        raise RuntimeError("Conditioning finished but wrote no STL.")

    for artifact in (job.stl_path, glb):
        if artifact.exists():
            with artifact.open("rb") as stream:
                os.fsync(stream.fileno())
    with _lock:
        job.collected = job.abandoned
        job.status = "done"
        job.stage = "done"
        job.progress = 1.0
        job.finished_at = time.time()
        _persist(job)
    log.info(
        "finished job %s: watertight=%s faces %s->%s",
        job.job_id,
        report.watertight,
        report.faces_in,
        report.faces_out,
    )


def _reap() -> None:
    """Drop finished jobs, and their files, once the app has had time to collect."""
    global _storage_error
    cutoff = time.time() - RETENTION_S
    with _lock:
        stale = [
            job
            for job in _jobs.values()
            if job.finished_at is not None and job.finished_at < cutoff and job.collected
            and (job.stage != "interrupted" or job.reconciled)
        ]
        for job in stale:
            # Commit removal before touching artifacts. A restart can finish
            # cleanup without interpreting partial deletion as job corruption.
            try:
                os.replace(job.dir / "job.json", job.dir / "job.reaped")
                fd = os.open(job.dir, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
            except OSError:
                _storage_error = "Job reap commit failed; operator recovery required"
                log.exception("could not commit reap for %s", job.job_id)
                return
            _jobs.pop(job.job_id, None)
            _remove_reaped(job.dir)


def _remove_reaped(directory: Path) -> None:
    try:
        for child in sorted(directory.rglob("*"), reverse=True):
            if child.name != "job.reaped":
                child.unlink() if child.is_file() else child.rmdir()
        (directory / "job.reaped").unlink()
        directory.rmdir()
    except OSError as exc:
        log.warning("could not reap %s: %s", directory, exc)
