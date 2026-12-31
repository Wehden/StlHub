# CI image for STL.Hub: every dependency the checks need, baked in.
#
# CFDPlayground pins a ci-shadow image with a wheelhouse for the same reason —
# a cold runner should not spend its first minutes downloading a toolchain and
# re-resolving a dependency tree that has not changed.
#
# Python 3.12 base to match the mesh service exactly, with Node copied in rather
# than installed from a third-party apt repo.
FROM node:22-bookworm-slim AS node_source

FROM python:3.12-slim-bookworm

COPY --from=node_source /usr/local/bin/node /usr/local/bin/node
COPY --from=node_source /usr/local/lib/node_modules /usr/local/lib/node_modules

# git for checkout; the three libs are what trimesh and rtree load at import.
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        git curl ca-certificates build-essential \
        libgl1 libglib2.0-0 libspatialindex6 \
    && rm -rf /var/lib/apt/lists/*

ENV STLHUB_CI_ROOT=/opt/stlhub-ci \
    npm_config_cache=/opt/stlhub-ci/npm-cache \
    MESH_CI_VENV=/opt/stlhub-ci/venv \
    NEXT_TELEMETRY_DISABLED=1

WORKDIR /opt/stlhub-ci

# Warm the npm cache from this lockfile, then throw the tree away: `npm ci` in a
# checkout still does a real install, but resolves and unpacks from cache instead
# of the network. Refresh this image when package-lock.json changes materially.
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts >/dev/null 2>&1 || true \
    && rm -rf node_modules

# The mesh venv is fully built here, so mesh-checks.sh installs nothing.
COPY requirements.txt ./
RUN python3 -m venv "$MESH_CI_VENV" \
    && "$MESH_CI_VENV/bin/pip" install --quiet --upgrade pip \
    && "$MESH_CI_VENV/bin/python" --version \
    && "$MESH_CI_VENV/bin/pip" --version \
    && "$MESH_CI_VENV/bin/pip" install --quiet -r requirements.txt pytest \
    && touch "$MESH_CI_VENV/.stlhub-ci-prebuilt"

WORKDIR /workspace
