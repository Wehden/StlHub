#!/usr/bin/env bash
# App checks. Identical in both CI lanes and runnable by hand, so a failure on
# the runner can be reproduced locally with one command.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

echo "::group::npm ci"
# `npm ci` honours the allowScripts allowlist in package.json, which npm 12
# requires before it will run better-sqlite3's install script.
npm ci
echo "::endgroup::"

echo "::group::eslint"
npm run lint
echo "::endgroup::"

echo "::group::tsc --noEmit"
# Runs AFTER the build below would normally generate route types, so it is run
# second — see the build step. Kept separate to report type errors distinctly.
npx tsc --noEmit || {
  echo "typecheck failed before build; retrying after build generates route types"
  npm run build >/dev/null
  npx tsc --noEmit
}
echo "::endgroup::"

echo "::group::next build"
npm run build
echo "::endgroup::"
