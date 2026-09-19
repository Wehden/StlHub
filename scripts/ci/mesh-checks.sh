#!/usr/bin/env bash
# Mesh conditioning checks.
#
# Deliberately needs no GPU, no cluster and no network beyond installing wheels:
# every fixture is built from trimesh primitives. The tests that would need the
# LAN (TRELLIS, the vision endpoints, the qwen pool) are not here on purpose.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../mesh"

VENV="${MESH_CI_VENV:-.venv-ci}"

echo "::group::python deps"
python3 -m venv "$VENV"
"$VENV/bin/pip" install --quiet --upgrade pip
"$VENV/bin/pip" install --quiet -r requirements.txt pytest
echo "::endgroup::"

echo "::group::compile"
"$VENV/bin/python" -m compileall -q app
echo "::endgroup::"

echo "::group::pytest"
"$VENV/bin/python" -m pytest tests/ -q -p no:warnings
echo "::endgroup::"
