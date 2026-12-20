# Self-hosted GitHub Actions runner for STL.Hub, on standpunkt.
#
# This runner DISPATCHES work; it does not do it. Following CFDPlayground's
# pattern, the job it runs creates a short-lived worker pod from a pinned image,
# collects the result and deletes it. So this image carries only kubectl and a
# Python interpreter for the dispatcher — the toolchain lives in the worker
# image (k8s/ci-image), which is what actually runs the checks.
#
# The runner has no Docker socket, so GitHub `container:` jobs cannot work here;
# dispatching is also how CFD works around that.
ARG RUNNER_BASE=ghcr.io/actions/actions-runner:latest
FROM ${RUNNER_BASE}

USER root

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        git curl ca-certificates python3 \
    && rm -rf /var/lib/apt/lists/*

# kubectl, pinned to the cluster's minor version (K3s v1.36).
ARG KUBECTL_VERSION=v1.36.3
RUN curl -fsSLo /usr/local/bin/kubectl \
        "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl" \
    && chmod 0755 /usr/local/bin/kubectl \
    && kubectl version --client=true --output=yaml >/dev/null

COPY stlhub-runner /usr/local/bin/stlhub-runner
RUN chmod 0755 /usr/local/bin/stlhub-runner

USER 1001:1001
ENTRYPOINT ["/usr/local/bin/stlhub-runner"]
