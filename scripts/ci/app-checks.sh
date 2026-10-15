#!/usr/bin/env bash
# App checks. Identical in both CI lanes and runnable by hand, so a failure on
# the runner reproduces locally with one command.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

echo "::group::npm ci"
# --ignore-scripts on purpose. better-sqlite3's install script is `node-gyp
# rebuild`, which downloads Node headers from nodejs.org and compiles — a network
# dependency and a cold start the CI image exists to avoid. The package ships
# prebuilt bindings for linux-x64, which load fine without the rebuild. It also
# cannot succeed in the worker pod: the pod drops ALL capabilities, and node-gyp
# fchowns while extracting the headers.
npm ci --ignore-scripts
echo "::endgroup::"

echo "::group::eslint"
npm run lint
echo "::endgroup::"

echo "::group::mocked model selection regressions"
npm test
echo "::endgroup::"

echo "::group::CI failure handling"
python3 -m unittest discover -s scripts/ci/tests -v
python3 -m unittest discover -s scripts/cd/tests -v
echo "::endgroup::"

echo "::group::next build"
# Before tsc, not after: the build generates Next's route types (LayoutProps and
# friends), and a typecheck that runs first fails on a clean checkout for a
# reason that has nothing to do with the code.
npm run build
echo "::endgroup::"

echo "::group::tsc --noEmit"
npx tsc --noEmit
echo "::endgroup::"
