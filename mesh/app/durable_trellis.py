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


class StoppedExecutionError(RuntimeError):
    """Provider positively confirmed termination, including its cleanup."""


def enabled() -> bool:
    return os.environ.get("TRELLIS_PROTOCOL", "gradio") == "durable-v1"


def initial_state(job_id: str, url: str) -> dict:
    return {"version": 1, "url": url.rstrip("/"), "execution_id": f"stlhub-{job_id}-0",
            "attempt": 0, "submitted": False}


def reconstruct(image: Path, destination: Path, state: dict, *, checkpoint, progress,
                seed: int, resolution: str, ss_sampling_steps: int, decimation_target: int,
                retry_allowed=lambda: True):
    # State is persisted before every submit. A missing receipt after that point
    # is ambiguous (including provider storage loss) and MUST NOT cause a submit.
    if state.get("version") != 1 or type(state.get("attempt")) is not int or not 0 <= state["attempt"] <= MAX_RETRIES:
        raise ValueError("Invalid durable GPU execution journal")
    with httpx.Client(timeout=httpx.Timeout(30, connect=5), follow_redirects=False) as client:
        while True:
            request = {"execution_id": state["execution_id"], "kind": "stl_reference",
                       "seed": seed, "resolution": int(resolution), "ss_sampling_steps": ss_sampling_steps,
                       "decimation_target": decimation_target, "texture_size": 1024}
            endpoint = state["url"] + "/cfd/jobs/" + state["execution_id"]
            try:
                if not state["submitted"]:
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
                if receipt.get("execution_id") != request["execution_id"] or any(
                    receipt.get("settings", {}).get(k) != v for k, v in request.items()
                ):
                    raise ValueError("GPU receipt identity or settings do not match")
                status = receipt.get("status")
                if status == "succeeded" and receipt.get("stopped") is True:
                    artifact = receipt.get("artifacts", {}).get("glb", {})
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
