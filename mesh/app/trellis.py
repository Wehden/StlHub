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
import urllib.error
import urllib.request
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


def reconstruct(
    image_path: Path,
    out_glb: Path,
    *,
    seed: int = 0,
    resolution: str = "512",
    ss_sampling_steps: int = 30,
    decimation_target: int = 200_000,
    texture_size: int = 1024,
    progress=lambda stage, fraction: None,
) -> Path:
    """Run one image through TRELLIS and write the extracted GLB to `out_glb`.

    Defaults measured 2026-09-18 by sweeping one reference image, counting
    connected components in the result (fewer is better — a printable part is one
    body):

        resolution  ss_steps   components   wall
        1024        12            1,939      118s   <- the old defaults
        512         12              587       50s
        1024        30              667      141s
        512         30              445       62s   <- these defaults
        512         50              891      122s

    So `resolution=512` with 30 sparse-structure steps is 4.4x less fragmented
    AND half the wall time. More steps past 30 got worse, and shape-latent steps
    made no difference (455 components at 30). Rendered side by side, 512 loses no
    visible detail against 1024 — the sparse structure converges better at the
    coarser grid rather than resolving more.

    `decimation_target` stays well below the Gradio UI's 500k: raising it to 500k
    produced 3,418 components, so more faces here buys more fragments, not detail.
    """
    client = _client()

    progress("starting session", 0.05)
    try:
        client.predict(api_name="/start_session")
    except Exception as exc:
        raise TrellisError(f"/start_session failed: {exc}") from exc

    progress("preprocessing image", 0.1)
    try:
        prepared = client.predict(
            image=handle_file(str(image_path)),
            api_name="/preprocess_image_1",
        )
    except Exception as exc:
        raise TrellisError(f"/preprocess_image_1 failed: {exc}") from exc

    progress("reconstructing geometry", 0.2)
    try:
        client.predict(
            image=handle_file(prepared),
            seed=seed,
            resolution=resolution,
            ss_sampling_steps=ss_sampling_steps,
            api_name="/image_to_3d",
        )
    except Exception as exc:
        raise TrellisError(f"/image_to_3d failed: {exc}") from exc

    progress("extracting mesh", 0.7)
    try:
        extracted = client.predict(
            decimation_target=decimation_target,
            texture_size=texture_size,
            api_name="/extract_glb",
        )
    except Exception as exc:
        raise TrellisError(f"/extract_glb failed: {exc}") from exc

    # /extract_glb returns two outputs (the viewer copy and the download copy);
    # either is the same file on disk.
    glb_source = extracted[0] if isinstance(extracted, (list, tuple)) else extracted
    if not glb_source or not Path(glb_source).exists():
        raise TrellisError("TRELLIS reported success but produced no GLB file.")

    out_glb.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(glb_source, out_glb)
    return out_glb
