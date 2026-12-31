#!/usr/bin/env bash
# Exercise affected images on the hosted runner, independently of the baseline CI lane.
set -euo pipefail

test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
if [[ $GITHUB_EVENT_NAME == pull_request ]]; then
    base=$(git rev-parse --verify HEAD^1)
elif [[ $BEFORE =~ ^[0-9a-f]{40}$ ]] && git cat-file -e "$BEFORE^{commit}" 2>/dev/null; then
    base=$BEFORE
else
    echo "::warning::Push base unavailable, checking all image inputs."
    base=$(git hash-object -t tree /dev/null)
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
echo "Checking $base..$GITHUB_SHA"
git diff --no-renames --name-only -z "$base" HEAD -- > "$tmp/paths"
declare -A images=()
while IFS= read -r -d '' path; do
    case "$path" in
        Dockerfile) images[app]=1 ;;
        mesh/Dockerfile) images[mesh]=1 ;;
        k8s/ci-image/Dockerfile) images[worker]=1 ;;
        k8s/runner/Dockerfile) images[runner]=1 ;;
        welcome/Dockerfile) images[welcome]=1 ;;
        package.json|package-lock.json|tools/minimatch-compat/*) images[app]=1; images[worker]=1 ;;
        mesh/requirements.txt) images[mesh]=1; images[worker]=1 ;;
        .github/workflows/ci.yml|scripts/ci/candidate-runtime.sh) images[app]=1; images[mesh]=1; images[worker]=1 ;;
    esac
done < "$tmp/paths"
if (( ${#images[@]} == 0 )); then
    echo "No candidate runtime inputs changed."
    exit 0
fi

sqlite='const db = require("better-sqlite3")(":memory:"); console.log(db.prepare("select sqlite_version()").get()); db.close()'
if [[ ${images[app]:-} ]]; then
    docker build --pull --progress=plain -t stlhub-app .
    docker run --rm --entrypoint sh stlhub-app -ec '
        node --version
        npm --version
        node -e "$1"
    ' sh "$sqlite"
fi
if [[ ${images[mesh]:-} ]]; then
    docker build --pull --progress=plain -t stlhub-mesh mesh
    docker run --rm --entrypoint sh stlhub-mesh -ec '
        python --version
        python -m pip --version
        python -m pip check
        python -m pip list
    '
fi
if [[ ${images[worker]:-} ]]; then
    # Match ci-image/build.sh without publishing. Its cache warm-up tolerates npm errors.
    mkdir "$tmp/worker"
    cp -P k8s/ci-image/{Dockerfile,.dockerignore} package.json package-lock.json mesh/requirements.txt "$tmp/worker/"
    docker build --pull --progress=plain -t stlhub-worker "$tmp/worker"
    git archive HEAD | docker run --rm -i --entrypoint sh stlhub-worker -ec '
        tar xf -
        python="$MESH_CI_VENV/bin/python"
        "$python" --version
        "$python" -m pip --version
        "$python" -m pip check
        "$python" -m pip list
        node --version
        npm --version
        npm ci --ignore-scripts
        npm ls --depth=0
        node -e "$1"
    ' sh "$sqlite"
fi
if [[ ${images[welcome]:-} ]]; then
    docker build --pull --progress=plain -t stlhub-welcome -f welcome/Dockerfile .
    docker run --rm --entrypoint sh stlhub-welcome -ec 'node --version && node --check server.mjs'
fi
if [[ ${images[runner]:-} ]]; then
    docker build --pull --progress=plain -t stlhub-runner k8s/runner
    docker run --rm --entrypoint sh stlhub-runner -ec 'python3 --version && kubectl version --client'
fi
