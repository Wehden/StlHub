# Local CI

Run these commands in an isolated checkout without `.env` files. The local
runner strips application credentials, uses a fresh SQLite/storage directory
for each run, and never runs live inference, GPU jobs or cluster integration.
It runs on Linux using Python's standard library, Node/npm and the mesh venv.
Use Node 22 and Python 3.12 to match the hosted lane; other installed versions
are recorded in the results, not claimed as version parity.

```sh
# First run: explicit dependency installation into this checkout.
npm run ci:local -- --install

# Repeat: reuse installed packages and build caches.
npm run ci:local

# Fast feedback: omit production build and HTTP smoke, retain all test suites.
npm run ci:quick

# Explicit supported alternative for restricted Turbopack worker environments.
npm run ci:local -- --webpack
```

`--install` uses the existing `npm ci --ignore-scripts` policy and installs
`mesh/requirements.txt`, pytest and pytest-cov in `mesh/.venv-ci`. It requires
package registry access. Ordinary runs install nothing. Re-run installation
after a lockfile/requirements change; npm's package inventory and `pip check`
detect missing/inconsistent installations, but reused dependencies are not a
fresh reproducibility check. A custom prepared venv can be selected with
`--mesh-python /absolute/path/to/venv/bin/python`; it is never modified by
`--install`. Do not point at another active checkout's mutable dependencies.

Full CI runs dependency inventories, CI failure-injection tests, ESLint, the
mocked application regressions, a production build, standalone-server HTTP
checks and TypeScript checking, followed by mesh dependency consistency,
compilation and every mesh test. The HTTP check serves the built deployment
artifact, requires successful SQLite/OpenSCAD health, requests the home page
and its script/style assets, then terminates the server. OpenSCAD must be
installed for full CI, together with a working X display for the PNG probe.
On a headless host, install OpenSCAD, Xvfb and xauth, then run
`xvfb-run -a npm run ci:local`. The runner preserves only DISPLAY and XAUTHORITY
in addition to its existing host environment allowlist. The HTTP check waits for
the first asynchronous render probe, but fails on an actual render error.
It exercises a small PNG render, not paid/model endpoints or browser interaction.

Quick CI substitutes `next typegen` for the build and omits HTTP checks. Both
profiles run mesh tests serially with native numerical thread counts fixed at
one; latency assertions are not competing with an app build. No test selection,
skip condition, numerical tolerance or coverage threshold is relaxed.

Each run creates a unique ignored `.ci/` directory with `receipt.json`, individual
logs, mesh JUnit and coverage XML, and temporary app data. The receipt contains
the source commit, dirty status, source content hash (including untracked source),
profile/build engine, dependency reuse/install mode and measured check durations.
A source edit during a run makes the result fail. `--output` accepts a new
directory; existing output is refused. A checkout lock prevents concurrent runs
from corrupting build/coverage state. Tests continue after independent failures;
the final status remains failed. Per-check timeouts default to 900 seconds and
can be set with `--timeout`. Cancellation terminates the check's process group
and leaves a cancelled receipt when the process can handle the signal.

The full build currently needs Google Fonts access because `layout.tsx` uses
`next/font/google`. In a Codex sandbox, request normal host execution for the
loopback smoke/server and test-client sockets. The socket preflight fails promptly
when ordinary local sockets are prohibited. Turbopack can still fail on an
internal worker bind in this environment; `--webpack` is an explicit different
build engine, recorded in the receipt. There is no automatic retry or green
fallback for a failed build. A quick pass is not a full pass.

## Relation to CFD and hosted CI

CFDPlayground's checked-in architecture was inspected at `a1426e4`, plus its
`codex/ci-worker-distribution` checkout (`746e8f0`). A self-hosted GitHub runner
dispatches source into short-lived Kubernetes workers on Standpunkt; it is not
simply a shell runner doing tests in its own filesystem. Its distribution tools
also support duration-balanced groups and source/collection/result receipts.
CFD's recorded single-worker qualification took 508.423 seconds for its own
2,247 unit IDs plus standalone gates, excluding preparation/prefetch. That is
historical evidence for CFD, not an STL speed claim or a fresh live observation.

STL.Hub already has the same dispatcher/worker design in `dispatch.py` and its
GitHub workflow. This change extends it instead of introducing a second cluster
orchestrator. Dispatch now requires an immutable image, committed source and a
new output directory. Only the exact commit's Git archive is transferred;
untracked environments, local secrets and generated files are not traversed.
It uses pod creation rather than upsert, never deletes a pod after a name
collision, and requires every expected step exactly once, zero worker exit,
successful log transport and confirmed cleanup before reporting success.
Cancellation and log collection are bounded. CI regression tests inject missing,
duplicate and failed receipts, cleanup failure, name collision, timeout and
child-process leakage. These tests also run in the existing app-checks script.

GitHub routing conditions and its routing variable, runners, cluster manifests
and branch protections are unchanged. This work neither registers a runner nor
changes credentials, access or network policy. The hardened dispatcher has local failure-injection validation and a successful
manual Standpunkt app/mesh canary (see below). Live cluster cancellation remains
unmeasured. The local command itself needs no Kubernetes access.

A read-only GitHub check on 2026-10-04 found the existing `stlhub-standpunkt`
runner online and idle, with `self-hosted`, `Linux`, `X64`, `stlhub-local` and
`standpunkt` labels. `STLHUB_LOCAL_CI_ENABLED` was already `true`. Those values
were not changed by this work. They confirm current routing/runner availability,
not execution of the updated branch or a successful worker canary.

## Measurement boundaries

An integrated development run with the selector changes passed the full webpack
profile in 31.811 seconds on Stepwise using Node 26.3.1 / Python 3.14.6 and reused
dependencies. It included 17 mocked app tests, CI failure checks, production
build, loopback health/home requests and 15 passed / 1 skipped mesh tests.
The earlier Turbopack attempt failed on a worker bind; it remains a failed run.
The final full profile passed in 21.844 seconds with a warm build cache,
9 CI regression tests, 17 app tests, 15 passed / 1 skipped mesh tests, healthy
SQLite/OpenSCAD, the standalone home page and all 9 referenced static assets.
The final quick profile passed in 12.358 seconds, excluding build and HTTP smoke.
The restrictive-sandbox negative control failed in 0.040 seconds at the socket
preflight. An interrupted earlier sandbox test run retained a cancelled receipt.
These are individual observations on the same development session, not percentiles.

Mesh coverage measured 63% of 530 Python statements in that sample, with
`condition.py` at 79%. The existing skipped voxel-remesh case was reported as
refused (12 bodies from 1). Coverage is an in-process measurement: it does not
instrument the separate MeshFix child or real TRELLIS, and is not total product
or UI coverage. No arbitrary percentage gate is introduced. Dependency setup,
image pulls, hosted queue time and real inference are outside the warm timings.
There is no matched hosted baseline or statistically established speedup here.


## Standpunkt canary, 2026-10-04

The committed integrated source `f3ec28e2f99f0ac77bc247e725bd29fdca8afacb`
was dispatched directly through the existing namespace and pinned image, without
publishing the branch or registering anything. The actual worker node was
`standpunkt`, its image ID matched the configured digest, and its service-account
token mount was disabled. The existing runner was left untouched.

The worker ran `app-checks.sh` and `mesh-checks.sh`: npm installation, lint,
17 mocked app regressions, 9 CI failure tests, the normal **Turbopack** production
build, TypeScript, mesh compilation and 15 passed / 1 skipped mesh tests.
Both step exits and the worker exit were zero. Dispatch through confirmed
cleanup took **37.917 seconds**; an independent `kubectl get --ignore-not-found`
confirmed the exact pod no longer existed. See the [raw receipt](local-ci-standpunkt.json).

This verifies direct dispatch on Standpunkt, not a GitHub-triggered workflow.
It does not include the additional local standalone HTTP smoke or coverage
instrumentation, because it deliberately ran the existing workflow's exact
app/mesh commands. No real inference, production rollout or security changes
were performed. Npm reported six dependency audit findings (five high, one
critical); dependency upgrades remain outside this CI/selector change.


## GitHub action runtimes

The CI workflow uses the current Node 24-native release tags:
`checkout@v7.0.1`, `upload-artifact@v7.0.1`, `setup-node@v7.0.0`, and
`setup-python@v7.0.0`. Version tags preserve this repository's existing reference
style while selecting the exact releases inspected on 2026-10-04. All four
published `action.yml` files declare `runs.using: node24`.

The installed Standpunkt runner was checked directly with
`/runner/bin/Runner.Listener --version`: **2.337.0**, Linux x64, Ubuntu 24.04.4.
This exceeds the Node 24 minimum of 2.327.1 documented by checkout/setup-node
(and the 2.329.0 minimum for authenticated Git inside Docker actions, which this
workflow does not use). No runner upgrade or credential change was required.
The hosted application toolchain stays Node 22 / Python 3.12; action runtime
selection does not change the app's Node version or the worker image.

Official references: [Node 20 retirement](https://github.blog/changelog/2025-09-19-deprecation-of-node-20-on-github-actions-runners/),
[checkout release](https://github.com/actions/checkout/releases/tag/v7.0.1),
[checkout compatibility](https://github.com/actions/checkout#whats-new-2),
[upload-artifact release](https://github.com/actions/upload-artifact/releases/tag/v7.0.1),
[setup-node release](https://github.com/actions/setup-node/releases/tag/v7.0.0), and
[setup-python release](https://github.com/actions/setup-python/releases/tag/v7.0.0).

## TypeScript compiler and tooling API

`tsc` is TypeScript 7 from the `@typescript/native` npm alias. Lint tooling imports
`typescript`, which aliases the TypeScript 6 compatibility API. This follows
[TypeScript's side-by-side guidance](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-6-0).
Keep both packages: typescript-eslint needs the API that TypeScript 7 does not
provide. The test build uses Node16 resolution and explicit `.ts` extensions for
dynamic local imports. The test compiler rewrites these to `.js` for Node; Next
can still bundle the original TypeScript modules.
Next builds also run their own type check; the final CI `tsc --noEmit` uses 7.
`tests/toolchain.test.cjs` checks compiler identity, API availability, and rejection
of an intentional type error. Do not replace these checks with build-error ignores.

## ESLint compatibility and patched glob matching

ESLint 10 uses `@eslint/compat` around Next's plugin rules. The React, import, and
accessibility plugins still declare older ESLint peers, so scoped peer overrides
select the root ESLint version. Keep the negative lint probe in
`tests/toolchain.test.cjs`: it must report React, accessibility, and TypeScript
rule violations. A clean lint run alone would not prove those rules are active.

The `minimatch` override points to `tools/minimatch-compat`, a callable CommonJS
adapter over patched upstream `minimatch-modern` (an npm alias for minimatch 11).
Older plugins call the package directly; modern consumers use its named exports.
The adapter supports both without retaining vulnerable minimatch implementations.
It also adapts `defaults()` recursively. The Docker dependency stage copies this
local package before `npm ci`. Keep its upstream alias current and run the adapter
tests plus the full lint run when changing it. Do not suppress the advisory or
force a modern object export into a caller expecting a function.


## Guided inspection browser checks

After `npm ci` and `npm run build`, install the headless Chromium shell with
`npx playwright install --only-shell chromium`, then run `npm run test:browser`.
The suite starts its own app on loopback port 3317 with an isolated storage root.
Project and mesh responses are deterministic browser fixtures; external providers
are not called. These checks cover session state, version targeting, late preview
responses, material-change acknowledgement, save/discard, service errors, downloads,
and a narrow-screen keyboard path. They do not qualify real geometry repair.
The lifecycle CI job runs these checks alongside the existing HTTP/service
replacement acceptance and preserves browser traces on failure. Real mesh behavior
and production acceptance still need their existing tests and release evidence.
