# Self-hosted GitHub Actions runner for STL.Hub, on standpunkt.
#
# Modelled on CFDPlayground's runner (tools/ci/runner.yaml + its image), minus the
# Kubernetes dispatcher: that exists so CFD can run tests inside a pinned Job with
# a controlled numerical environment. STL.Hub's checks are npm and pytest with no
# GPU and no cluster access, so they run directly in the runner.
FROM ghcr.io/actions/actions-runner:latest

USER root

# git/curl for checkout; python3-venv for mesh-checks.sh; the three libs are what
# trimesh and rtree load at import time (same set as the mesh service image).
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        git \
        curl \
        ca-certificates \
        python3 \
        python3-venv \
        python3-dev \
        build-essential \
        libgl1 \
        libglib2.0-0 \
        libspatialindex6 \
    && rm -rf /var/lib/apt/lists/*

COPY stlhub-runner /usr/local/bin/stlhub-runner
RUN chmod 0755 /usr/local/bin/stlhub-runner

USER 1001:1001
ENTRYPOINT ["/usr/local/bin/stlhub-runner"]
