# STL.Hub dependency and API coverage · Gate 1 draft

## Problem Statement

At `ddf1649548f8cac2c0c5eb8965750db99cefeac4`, Dependabot has three weekly jobs and no Docker job. CI exercises parts of both HTTP services. Several tests call helpers or intercept browser requests, leaving gaps at admission, validation and error handling.

**Assumption:** Use the documented STL.Hub use cases and their implemented contracts as the baseline because this revision contains no tracked STL.Hub System2 specification or constitution. The local review copy at `/tmp/stl-review76/spec/requirements.md` provides historical context only.

## Goals

- Account for every tracked dependency manifest, workflow and image reference. Show what the updater actually reads and explain exceptions.
- Trace each supported operation to a use case, actual handler test and CI job on pull requests and pushes to `main`. Identify uncovered cases explicitly.
- Reconcile existing bumps against their exact heads and the current base without duplicating them.

## Non-Goals / Out of Scope

No merge, release, deployment, backup acceptance, paused features, external comments, security settings, cluster work, paid calls, GPU tests, destructive tests against real data or changes outside STL.Hub. No product, geometry or authentication redesign.

## Users & Use-Cases

Baseline counts are 28 explicit method exports in 23 `src/app/api/**/route.ts` files and 11 FastAPI operations in `mesh/app/main.py`. The table lists representative evidence and remaining checks. App filenames refer to `tests/*.test.cjs`, mesh filenames to `mesh/tests/test_*.py`. Job names are defined below.

| User need and source | Existing test → job | Boundary to verify at the API |
|---|---|---|
| Members manage private projects, files, activity and sessions ([privacy](../docs/privacy.md)) | `privacy`, `welcome`, `stl-import`, `reference-choices`, `mesh-operations` → app | Retain owner success, 401 missing identity, 404 foreign data, private/no-store errors, rejected mutations without side effects and invalid previews. |
| Members queue chat, generation, upload and [review](../docs/engineering-review.md), then poll [tasks](../docs/background-builds.md) | `privacy` covers denial for three submissions. `build-tasks` exercises task GET and queue helpers. `engineering-review` exercises review logic. Lifecycle exercises image POST. | Exercise all four POST exports, especially review. Check 202 and task identity, duplicate reuse, conflicting 409, malformed 400, upload limit and limit + 1 (413), missing or foreign version 404 and unauthenticated 401. |
| Admins inspect usage and manage accounts ([README](../README.md)) | `admin` → app | Preserve aggregate reads, 401/403, confirmation mismatch 400 and isolated deletion with synthetic users. |
| Operators check health, drain and recover jobs ([CD](../docs/cd.md)) | `release-control` → app, `workflow_lifecycle.py` → lifecycle | Retain successful replacement and retry coverage. Check degraded health 503 and config visibility, release GET/POST missing token 403, invalid request 400 and blocked admission 503. |
| Mesh clients submit and collect reconstructions ([mesh API](../mesh/README.md), `mesh/app/main.py`) | `service`, `restart_http` → mesh cover probes, job creation, restart, STL, acknowledgment and reconcile denial | Cover upload validation, 409 conflict, admission failure 503, STL and original GLB success and 404/409/410, activity, abandonment, acknowledgment conflict and authorized reconciliation. |
| Members preview mesh changes before saving ([guided inspection](../docs/guided-inspection.md)) | `mesh-operations` → app, `operations` and `service` → mesh | FastAPI POST `/operations` already tests busy 429. Exercise successful output, invalid rotation 400, empty input 413 and worker failure 422 without real reconstruction. |

The historical System2 requirements have the following coverage on main.

- **R1** bounds polling and sleeps after Kubernetes `FailureTarget` to 30 seconds, retains the reason and withholds resume until termination. `scripts/cd/tests/test_release.py` exercises this in `ControlWaitTests` and `test_unconfirmed_drain_never_races_a_resume` via app CI.
- **R2** describes owner progress, metadata-only status and one explicit selection from a finalized set. `build-tasks` and `reference-choices` exercise privacy, candidate outcomes and selection via app CI. GET `/api/projects/[id]/tasks` returns only `tasks`. Live progress without reload remains outside this review.

## Constraints & Invariants

- Follow `AGENTS.md` and the installed Next.js route-handler guide. Use exported methods with Web requests and promised route parameters, or loopback HTTP. Use FastAPI TestClient or loopback HTTP for mesh. Keep actual admission and response handling under test. Mock providers and isolate storage, workers and startup probes.
- Preserve owner isolation, separate release authorization, disabled parametric submission, exact `trimesh==5.0.0` pending remeasurement and the MeshFix child-process boundary. LaminarAuth owns the shared contract. Consume its canonical package in coordination with that owner. Do not duplicate its implementation.
- Retain [CI routing](../docs/ci-capacity-routing.md) and CD gates. Dependabot and fork PRs use hosted CI. Keep live checks separate.

## Success Metrics & Acceptance Criteria

| Dependency source | Existing coverage and evidence needed |
|---|---|
| `package.json`, `package-lock.json`, `tools/minimatch-compat/package.json` | npm `/` updates root. The [npm fetcher at fab0c91](https://github.com/dependabot/dependabot-core/blob/fab0c91/npm_and_yarn/lib/dependabot/npm_and_yarn/file_fetcher.rb) follows path dependencies. Discovery of the linked `minimatch-modern` alias remains unobserved. Verify root lock consistency. |
| `mesh/requirements.txt` | pip `/mesh` raises floors. Preserve separate review for the exact trimesh pin. |
| `.github/workflows/{ci,cd,ci-capacity-acceptance}.yml` | github-actions `/` updated CI and CD in [#50](https://github.com/Wehden/StlHub/commit/4ddb844be7a4fa647f7265bb348394a5024fa72d). Capacity acceptance has no `uses` entries. |
| `Dockerfile`, `mesh/Dockerfile`, `welcome/Dockerfile`, `k8s/ci-image/Dockerfile`, `k8s/runner/Dockerfile` | The [Docker parser at fab0c91](https://github.com/dependabot/dependabot-core/blob/fab0c91/docker/lib/dependabot/docker/file_parser.rb) reads `FROM` including global `ARG`. Verify Node, Python and floating `RUNNER_BASE` discovery. Manually track the CI image’s external Node `COPY --from`, which this parser omits. The runner digest in a YAML comment is build guidance. |
| Private app, mesh, welcome, backup and runner digests in `k8s/`, CI `WORKER_IMAGE`, Crane in `scripts/cd/release.py` | Preserve release and operator ownership of internal outputs. Record these and the Python-embedded tool pin outside Dockerfile discovery. Historical receipts and examples are evidence only. |

- Require updater logs or generated diffs naming actual paths for discovery claims. Mark unobserved jobs pending. Report any advisory separately from affected installed-version evidence.
- Verify `.github/workflows/ci.yml` on PR open, synchronize, reopen, ready-for-review and main push. Both `hosted` and the validated `local-execution` child use `scripts/ci/app-checks.sh` (npm test) and `mesh-checks.sh` (pytest). Independent `lifecycle` runs Playwright and `scripts/diagnostics/workflow_lifecycle.py`. Confirm the selected path ran, record skipped alternatives, and distinguish branch protection from workflow configuration.
- For every operation, record the applicable success, failure, denial and limit scenarios with test names and jobs or remaining gaps. Browser interceptions and direct helper calls alone cannot establish handler coverage.

## Risks & Edge Cases

The local prebuilt Python environment can differ from the candidate requirements. Lower bounds do not identify installed versions. A green build cannot establish mesh quality. For manifold3d 4, retain geometry review against existing body count, volume, topology and source-preservation tests. Do not infer printability.

## Observability / Telemetry expectations

Record head, base, tested checkout, run ID, job outcomes, skips and sanitized failures. Keep credentials and user content out of receipts. Existing GitHub evidence follows. All three PRs branch from `e3c0c97`, two commits behind `ddf1649` (main CI [51988258260](https://github.com/Wehden/StlHub/actions/runs/51988258260)). Hosted and lifecycle passed on each PR, with local skipped as expected.

| PR head | Change | CI run | Tested → current synthetic merge |
|---|---|---|---|
| #96 `e21056cd043c0e556fd8add22d7619f2aaa54364` | numpy floor 2.5.4 → 2.5.5 | [51486574285](https://github.com/Wehden/StlHub/actions/runs/51486574285) | `cb81b2a2` → `bd25de20` |
| #97 `956652b143f916a8851eeaf734c39796107214c2` | manifold3d floor 3.5.2 → 4.0.0 | [51486582755](https://github.com/Wehden/StlHub/actions/runs/51486582755) | `23fcf011` → `33a36f34` |
| #98 `f5343241b1bb77d479659df073b31d32a0ffc058` | Next and eslint-config-next 16.5.3, Playwright ^1.66.1 | [51486585662](https://github.com/Wehden/StlHub/actions/runs/51486585662) | `9b9c9c6a` → `e88bea31` |

None of the runs tested the current synthetic merge. Lifecycle jobs on [main](https://github.com/Wehden/StlHub/actions/runs/51988258260/job/160740273264), [#96](https://github.com/Wehden/StlHub/actions/runs/51486574285/job/159111788646) and [#97](https://github.com/Wehden/StlHub/actions/runs/51486582755/job/159111815961) all installed numpy 2.5.5, manifold3d 4.0.0 and trimesh 5.0.0. [#98 hosted](https://github.com/Wehden/StlHub/actions/runs/51486585662/job/159111930438) used Next 16.5.3. These observations cover CI environments only.

Local evidence at `ddf1649` includes 40 passing tests across `build-tasks`, `privacy`, `reference-choices` and `stl-import`, six CI routing passes and four R1 passes. On the current #98 synthetic merge `e88bea31`, local `npm ci --ignore-scripts` and TypeScript test compilation succeeded. Those four suites plus `toolchain` passed 43/43 on Node 26.3.1. Hosted CI specifies Node 22.

Four local Python 3.12.13 environments used identical `ddf1649` mesh code and all other package versions. Each ran operations, service liveness and busy handling, low-poly and open-surface solidification, and torn-sphere conditioning.

| Dependency combination | numpy | manifold3d | Passed / skipped |
|---|---|---|---|
| Main floors | 2.5.4 | 3.5.2 | 20 / 1 |
| #96 `bd25de20` floors | 2.5.5 | 3.5.2 | 20 / 1 |
| #97 `33a36f34` floors | 2.5.4 | 4.0.0 | 20 / 1 |
| Both raised | 2.5.5 | 4.0.0 | 20 / 1 |

The voxel step refused 12 bodies from one, also skipped in [main](https://github.com/Wehden/StlHub/actions/runs/51988258260/job/160740329750) and [#97](https://github.com/Wehden/StlHub/actions/runs/51486582755/job/159111876109). No direct manifold3d calls appear in `mesh/app`. These checks leave geometry and print acceptance open.

## Rollout & Backward Compatibility

Prepare reviewable config and test changes after System2 approval. Keep the existing PRs separate. Recheck their heads and base before any later decision. Successful main push CI can trigger CD. No main push or live validation belongs to this review.

## Open Questions

- **STL.Hub owner** — Identify any current baseline beyond the historical R1/R2 review. Review #96 and #98 against current main and keep #97 separate pending geometry evidence.
- **LaminarAuth owner** — Confirm the canonical package, version and consumption instructions before any integration. [Approved-directory contract at d04815c7](https://github.com/Wehden/LaminarAuth/blob/d04815c7/docs/stlhub-approved-directory.md) documents the interface. That revision contains no Node SDK.
- **Dependency maintainer** — Confirm nested npm and Docker discovery from update-job evidence when available. Record unresolved exceptions with their owner.

## Minimal Change Intent

Use `.github/dependabot.yml`, existing `tests/` and `mesh/tests/` suites and existing CI scripts or workflow only where a demonstrated gap requires it. Keep API paths, payloads, status codes, auth behavior, storage and release pins unchanged. No new service, test framework or parallel CI pipeline.

## Glossary

**Handler coverage** exercises a real HTTP entry point. **Discovery** means an updater recognized a dependency in the named file. **Head** identifies the proposed commit. A PR run may check out a separate synthetic merge commit.
