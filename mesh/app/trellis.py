"""Gradio client for the cluster's TRELLIS image-to-3D deployment.

The endpoint surface was read from `/gradio_api/info` on 2026-09-17:

    /start_session
    /preprocess_image_1  image                      -> cleaned image prompt
    /get_seed            randomize_seed, seed       -> seed
    /image_to_3d         image, seed, resolution, 12 sampling params -> preview
    /extract_glb         decimation_target, texture_size -> GLB filepath

Call order is start_session -> preprocess_image_1 -> image_to_3d -> extract_glb.
`image_to_3d` holds server-side state that `extract_glb` reads, so the two must
run on the same session and cannot be interleaved with another caller's job — one
more reason the queue upstream is strictly serial.

TRELLIS runs on thorzero: one Jetson AGX Thor, ONE GPU, ONE replica.
"""

from __future__ import annotations

import os
import shutil
import time
import urllib.error
import urllib.request
from concurrent.futures import TimeoutError as FutureTimeout
from pathlib import Path

from gradio_client import Client, handle_file

TRELLIS_URL = os.environ.get("TRELLIS_URL", "http://trellis2.trellis2.svc.cluster.local:7860")
# A cold Jetson generation is minutes; this is the ceiling for one whole job.
TRELLIS_TIMEOUT_S = float(os.environ.get("TRELLIS_TIMEOUT_S", "1800"))
# Probes must return fast even when the Jetson is saturated.
REACHABLE_TIMEOUT_S = float(os.environ.get("TRELLIS_REACHABLE_TIMEOUT_S", "5"))


class TrellisError(RuntimeError):
    pass


def _client() -> Client:
    try:
        return Client(TRELLIS_URL, verbose=False)
    except Exception as exc:  # gradio_client raises a variety of transport errors
        raise TrellisError(f"Could not connect to TRELLIS at {TRELLIS_URL}: {exc}") from exc


def reachable() -> bool:
    """Cheap liveness read on the Gradio server.

    Deliberately a plain HTTP GET rather than constructing a `Client`: building
    one fetches the app config AND makes an outbound call to huggingface.co
    (observed 2026-09-17), and this runs on every liveness/readiness probe. A
    probe must not depend on an external service, or do that much work every 10
    seconds.
    """
    try:
        req = urllib.request.Request(TRELLIS_URL, method="GET")
        with urllib.request.urlopen(req, timeout=REACHABLE_TIMEOUT_S) as resp:
            return 200 <= resp.status < 500
    except urllib.error.HTTPError as exc:
        # It answered, which is all this proves.
        return exc.code < 500
    except Exception:
        return False


def _call(client: Client, deadline: float, api_name: str, *, before_submit=lambda: None, **kwargs):
    """One Gradio call, bounded by what is left of the job's deadline.

    `client.predict` blocks with no timeout at all, so a stalled Gradio request
    would hold the only worker forever while /healthz kept reporting the service
    live and every queued job silently stopped. `submit` returns a handle that
    can be waited on with a timeout and cancelled.
    """
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TrellisError(f"{api_name} not started: the job's {TRELLIS_TIMEOUT_S:.0f}s budget is spent")
    before_submit()
    job = client.submit(api_name=api_name, **kwargs)
    try:
        return job.result(timeout=remaining)
    except FutureTimeout as exc:
        job.cancel()
        raise TrellisError(
            f"{api_name} exceeded the job's {TRELLIS_TIMEOUT_S:.0f}s budget and was cancelled"
        ) from exc
    except Exception as exc:
        raise TrellisError(f"{api_name} failed: {exc}") from exc


def reconstruct(
    image_path: Path,
    out_glb: Path,
    *,
    seed: int = 0,
    resolution: str = "1024",
    ss_sampling_steps: int = 12,
    decimation_target: int = 200_000,
    texture_size: int = 1024,
    progress=lambda stage, fraction: None,
    session_starting=lambda: None,
) -> Path:
    """Run one image through TRELLIS and write the extracted GLB to `out_glb`.

    Defaults are TRELLIS's own (resolution 1024, 12 sparse-structure steps).

    An earlier sweep here claimed 512/30 was "4.4x less fragmented and half the
    wall time". That measurement was wrong: it counted connected components after
    welding vertices without merge_tex/merge_norm, so it was counting UV seams,
    not topology. On correct counts the stock defaults give ONE component for a
    mechanical part and 512/30 gives three — the stock settings are better, and
    the sweep is void.

    `decimation_target` stays below the UI's 500k because a smaller mesh is
    cheaper to condition, not because of any measured fragmentation effect.
    """
    client = _client()
    # ONE deadline for the whole reconstruction, shared by every call below.
    deadline = time.monotonic() + TRELLIS_TIMEOUT_S

    progress("starting session", 0.05)
    _call(client, deadline, "/start_session", before_submit=session_starting)

    progress("preprocessing image", 0.1)
    prepared = _call(client, deadline, "/preprocess_image_1", image=handle_file(str(image_path)))

    progress("reconstructing geometry", 0.2)
    _call(
        client, deadline, "/image_to_3d",
        image=handle_file(prepared),
        seed=seed,
        resolution=resolution,
        ss_sampling_steps=ss_sampling_steps,
    )

    progress("extracting mesh", 0.7)
    extracted = _call(
        client, deadline, "/extract_glb",
        decimation_target=decimation_target,
        texture_size=texture_size,
    )

    # /extract_glb returns two outputs (the viewer copy and the download copy);
    # either is the same file on disk.
    glb_source = extracted[0] if isinstance(extracted, (list, tuple)) else extracted
    if not glb_source or not Path(glb_source).exists():
        raise TrellisError("TRELLIS reported success but produced no GLB file.")

    out_glb.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(glb_source, out_glb)
    return out_glb
