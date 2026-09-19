#!/usr/bin/env bash
# Build and push the CI image, then print the digest to pin in the workflow.
#
# The image bakes the dependency set, so the build context needs the manifests
# they come from. They are copied in here rather than committed, so there is one
# source of truth for each.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
repo=$(git rev-parse --show-toplevel)
tag="${1:?usage: build.sh <tag>}"
image="laminarflow:30500/stlhub/ci:${tag}"

trap 'rm -f package.json package-lock.json requirements.txt' EXIT
cp "$repo/package.json" "$repo/package-lock.json" "$repo/mesh/requirements.txt" .

docker build -t "$image" .
docker push "$image"
digest=$(docker inspect --format='{{index .RepoDigests 0}}' "$image" | sed 's/.*@//')
echo
echo "Pin this in .github/workflows/ci.yml:"
echo "  laminarflow:30500/stlhub/ci@${digest}"
