"""Reconnect to a durable GPU execution; never infer completion from idleness."""
from __future__ import annotations

import hashlib
import json
import os
import time
from pathlib import Path

import httpx

POLL_S = 5
MAX_RETRIES = 1
SURFACE_MODE = "surface-v1"


class ExportUnavailable(RuntimeError):
    """A new job has not been admitted to the mesh queue."""


class StoppedExecutionError(RuntimeError):
    """Provider positively confirmed termination, including its cleanup."""


def enabled() -> bool:
    return os.environ.get("TRELLIS_PROTOCOL", "gradio") == "durable-v1"


def initial_state(job_id: str, url: str, export_mode: str | None = None) -> dict:
    state = {"version": 1, "url": url.rstrip("/"), "execution_id": f"stlhub-{job_id}-0",
             "attempt": 0, "submitted": False}
    if export_mode is not None:
        if export_mode != SURFACE_MODE:
            raise ValueError("Invalid STL export mode")
        # A v1-only worker must not be able to replay this as a legacy export.
        state.update(version=2, export_mode=export_mode)
    return state


def admission_state(job_id: str, url: str) -> dict | None:
    """Only called for new identities. Never renegotiate a saved execution."""
    mode = os.environ.get("STL_TRELLIS_EXPORT_MODE")
    if mode is None:
        return initial_state(job_id, url) if enabled() else None
    if mode != SURFACE_MODE or not enabled():
        raise ExportUnavailable("STL surface export requires surface-v1 and durable-v1.")
    try:
        response = httpx.get(url.rstrip("/") + "/cfd/status", timeout=5, follow_redirects=False)
        response.raise_for_status()
        status = response.json()
    except (httpx.HTTPError, ValueError, RecursionError) as exc:
        raise ExportUnavailable("Could not verify GPU provider support for surface-v1.") from exc
    modes = status.get("stl_export_modes") if isinstance(status, dict) else None
    if (not isinstance(modes, list) or mode not in modes
            or status.get("stl_reference") is not True or status.get("ready") is not True):
        raise ExportUnavailable("GPU provider is not ready for surface-v1.")
    return initial_state(job_id, url, mode)


def reconstruct(image: Path, destination: Path, state: dict, *, checkpoint, progress,
                seed: int, resolution: str, ss_sampling_steps: int, decimation_target: int,
                retry_allowed=lambda: True):
    # State is persisted before every submit. A missing receipt after that point
    # is ambiguous (including provider storage loss) and MUST NOT cause a submit.
    if (not isinstance(state, dict) or type(state.get("submitted")) is not bool
            or type(state.get("version")) is not int):
        raise ValueError("Invalid durable GPU execution journal")
    mode = state.get("export_mode")
    legacy = state.get("version") == 1 and "export_mode" not in state
    surface = state.get("version") == 2 and mode == SURFACE_MODE
    if not (legacy or surface) or type(state.get("attempt")) is not int or not 0 <= state["attempt"] <= MAX_RETRIES:
        raise ValueError("Invalid durable GPU execution journal")
    with httpx.Client(timeout=httpx.Timeout(30, connect=5), follow_redirects=False) as client:
        while True:
            request = {"execution_id": state["execution_id"], "kind": "stl_reference",
                       "seed": seed, "resolution": int(resolution), "ss_sampling_steps": ss_sampling_steps,
                       "decimation_target": decimation_target, "texture_size": 1024}
            if surface:
                request["export_mode"] = mode
            endpoint = state["url"] + "/cfd/jobs/" + state["execution_id"]
            try:
                if not state["submitted"]:
                    if not retry_allowed():
                        raise StoppedExecutionError("Project deleted before GPU submission.")
                    state["submitted"] = True
                    checkpoint()
                    response = client.post(state["url"] + "/cfd/jobs",
                                           data={"request": json.dumps(request)},
                                           files={"image": (image.name, image.read_bytes(), "application/octet-stream")})
                    if response.status_code == 422:
                        # Provider validates before queue admission. A definitive
                        # rejection needs no GPU retry and must reach the user.
                        raise StoppedExecutionError("GPU provider rejected the reference or reconstruction settings: " + response.text[:500])
                else:
                    response = client.get(endpoint)
                response.raise_for_status()
                receipt = response.json()
                # Identity and parameters bind proof to THIS execution, not a
                # different job, an idle GPU, or a response from an older API.
                if not isinstance(receipt, dict) or not isinstance(receipt.get("settings"), dict):
                    raise ValueError("Malformed GPU receipt")
                if "export_mode" in receipt["settings"] and not surface:
                    raise ValueError("Unexpected export mode on legacy receipt")
                if receipt.get("execution_id") != request["execution_id"] or any(
                    type(receipt["settings"].get(k)) is not type(v) or receipt["settings"][k] != v
                    for k, v in request.items()
                ):
                    raise ValueError("GPU receipt identity or settings do not match")
                status = receipt.get("status")
                if status in ("succeeded", "failed", "interrupted") and receipt.get("stopped") is True and not retry_allowed():
                    raise StoppedExecutionError("Project deleted. Previous GPU execution confirmed stopped.")
                if status == "succeeded" and receipt.get("stopped") is True:
                    artifacts = receipt.get("artifacts")
                    artifact = artifacts.get("glb") if isinstance(artifacts, dict) else None
                    if not isinstance(artifact, dict):
                        raise ValueError("Malformed GPU artifact receipt")
                    data = client.get(endpoint + "/artifacts/glb")
                    data.raise_for_status()
                    if len(data.content) != artifact.get("bytes") or hashlib.sha256(data.content).hexdigest() != artifact.get("sha256"):
                        raise ValueError("GPU artifact does not match its completion receipt")
                    destination.write_bytes(data.content)
                    return destination
                if status in {"failed", "interrupted"} and receipt.get("stopped") is True:
                    if state["attempt"] >= MAX_RETRIES or not retry_allowed():
                        raise StoppedExecutionError("GPU reconstruction failed after one automatic retry: " + str(receipt.get("error")))
                    # Save the termination evidence and next attempt atomically.
                    # A crash before its submit can resume it; a crash after an
                    # uncertain submit can only query that same execution ID.
                    state["previous_stop"] = {"execution_id": state["execution_id"],
                                               "instance_id": receipt.get("instance_id"),
                                               "status": status, "reason": receipt.get("stopped_reason")}
                    state["attempt"] += 1
                    state["execution_id"] = state["execution_id"].rsplit("-", 1)[0] + f'-{state["attempt"]}'
                    state["submitted"] = False
                    checkpoint()
                    progress("Previous GPU job stopped; retrying saved reference once", 0.1)
                    continue
                progress("GPU " + str(receipt.get("phase", status or "status unknown")) + "; retaining the same execution", 0.2)
            except StoppedExecutionError:
                raise
            except (httpx.HTTPError, ValueError, KeyError, TypeError):
                # Network failure, 404, malformed proof, or unavailable artifact
                # is not evidence that an execution stopped. Keep its identity.
                progress("Checking previous GPU execution; retry held until completion is confirmed", 0.2)
            time.sleep(POLL_S)
