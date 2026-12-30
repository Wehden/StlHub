# stlhub-mesh: TRELLIS image-to-3D driver + mesh conditioning ladder.
#
# Slim Debian rather than Alpine: the mesh wheels (trimesh, scipy, rtree,
# manifold3d, pymeshfix) are manylinux builds and would otherwise compile from
# source against musl.

FROM python:3.12-slim-bookworm AS base

# GRADIO_ANALYTICS_ENABLED / HF_HUB_DISABLE_TELEMETRY / DO_NOT_TRACK: gradio_client
# and huggingface_hub otherwise make outbound telemetry calls from this pod, which
# has no business talking to anything but TRELLIS.
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    GRADIO_ANALYTICS_ENABLED=False \
    HF_HUB_DISABLE_TELEMETRY=1 \
    DO_NOT_TRACK=1

WORKDIR /srv

# libgl/libglib: trimesh's export and geometry paths pull them in transitively.
# libspatialindex: rtree's native index.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libgl1 \
        libglib2.0-0 \
        libspatialindex6 \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
# Patch the base image installer before processing application distributions.
RUN python -m pip install --no-cache-dir --upgrade pip==26.3 \
    && python --version \
    && python -m pip --version \
    && python -m pip install --no-cache-dir -r requirements.txt

COPY app/ ./app/

# /work holds one directory per job: the reference image, the GLB, the STL.
# Mount a persistent volume: accepted inputs, the journal and uncollected
# outputs must survive pod replacement. Collected results are reaped later.
RUN groupadd -g 10001 app \
    && useradd -u 10001 -g app -m -s /usr/sbin/nologin app \
    && mkdir -p /work \
    && chown -R app:app /work /srv

USER 10001:10001
EXPOSE 8000

# One worker. The job queue is in-process and strictly serial because TRELLIS is
# a single GPU holding per-session state between /image_to_3d and /extract_glb —
# a second uvicorn worker would break that, not speed it up.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
