#!/usr/bin/env bash
# Mesh conditioning checks.
#
# Needs no GPU, no cluster and no network: every fixture is built from trimesh
# primitives. The checks that DO need the LAN live in integration-checks.sh.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../mesh"

VENV="${MESH_CI_VENV:-.venv-ci}"

if [[ -f "$VENV/.stlhub-ci-prebuilt" ]]; then
  echo "using the prebuilt venv from the CI image: $VENV"
else
  echo "::group::python deps (no prebuilt venv — building one)"
  python3 -m venv "$VENV"
  "$VENV/bin/pip" install --quiet --upgrade pip
  "$VENV/bin/pip" install --quiet -r requirements.txt pytest
  echo "::endgroup::"
fi

echo "::group::compile"
"$VENV/bin/python" -m compileall -q app
echo "::endgroup::"

echo "::group::pytest"
"$VENV/bin/python" - <<'PYTHON'
from importlib.metadata import version

for package in ("numpy", "manifold3d", "trimesh"):
    print(f"{package}=={version(package)}")
PYTHON
"$VENV/bin/python" -m pytest tests/ -v -p no:warnings -rs
echo "::endgroup::"
