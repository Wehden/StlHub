# STL.Hub dependency and API coverage · Gate 3 draft

## Overview

On 29 December 2026 at 13:20 PT Karl approved the [Gate 2 requirements](requirements.md) at `a112e954dacce3ef64d6bfa01613eda6804dc817` with “Approve both Gate 2 requirements” via organization coordination. This design covers STL.Hub dependency discovery, CI routing, 39 HTTP operations and the three existing bumps. Gate 3 awaits review and approval. Everything marked proposed or **+** remains unimplemented.

## Architecture (components, responsibilities, and boundaries)

### Dependency updates (REQ-001, REQ-002)

Keep the weekly npm `/`, pip `/mesh` and github-actions `/` entries, groups, limits and pip increase strategy. Add **one** weekly entry to [dependabot.yml](../.github/dependabot.yml) following the existing PR limit.

```yaml
- package-ecosystem: docker
  directories: ["/", "/mesh", "/welcome", "/k8s/ci-image", "/k8s/runner"]
  exclude-paths: ["**/runner.yaml", "**/ci-runners.yaml"]
  schedule:
    interval: weekly
  open-pull-requests-limit: 3
```

Each directory contains one `Dockerfile`. Avoid recursive discovery across deployment manifests. In the runner directory exclude the two image-bearing YAML files under both basename and nested path matching. The two RBAC files contain no images. Check the [shared Docker fetcher](https://github.com/dependabot/dependabot-core/blob/fab0c91/docker/lib/dependabot/shared/shared_file_fetcher.rb) and [path filtering](https://github.com/dependabot/dependabot-core/blob/fab0c91/common/lib/dependabot/file_fetchers/base.rb#L574-L610) against the next real job.

| Inputs | Design and next evidence |
|---|---|
| App, welcome, mesh | Verify all three root Node stages and welcome use `node:22-bookworm-slim`, mesh uses `python:3.12-slim-bookworm`. Internal stage aliases need no updates. |
| [CI image](../k8s/ci-image/Dockerfile) | Propose `FROM node:22-bookworm-slim AS node_source` before the unchanged Python stage. Replace both external copies with `COPY --from=node_source`, preserving paths, order and final stage. This exposes Node to the FROM parser. CI owner checks both copies with every Node update. |
| [Runner](../k8s/runner/Dockerfile) | Preserve global `RUNNER_BASE`, its override and `FROM ${RUNNER_BASE}`. Check recognition of `ghcr.io/actions/actions-runner:latest` separately. The floating default gives no version assurance. Runner owner checks the effective build input and kubectl download, treating the digest comment as guidance. |
| Private digests and embedded tools | Preserve CD ownership of `k8s/{app,mesh,welcome,backup}.yaml`, operator ownership of `k8s/runner/{runner,ci-runners}.yaml` and CI `WORKER_IMAGE`. Owners compare outputs to their build receipts. Release owner checks Crane in `scripts/cd/release.py`, image owners check inline and OS installs when reviewing toolchains. These are outside the Docker base update. |
| npm | Match root `package.json` dev dependency and override to the `package-lock.json` link, `tools/minimatch-compat/package.json` and lock entry for `minimatch-modern` → `npm:minimatch@^11.0.19`. Check installed target name and version against the lock in `toolchain` after `npm ci --ignore-scripts`. Check both root TypeScript aliases against their targets too. |
| pip and Actions | Verify `mesh/requirements.txt` floor proposals, keep `trimesh==5.0.0` separate pending remeasurement. Match five external actions to `.github/workflows/{ci,cd}.yml`. `ci-capacity-acceptance.yml` has no action references. |

Use the [Gate 2 discovery records](requirements.md#dependency-inventory-and-exceptions). Job 51486371732 saw the npm wrapper path and alias in a snapshot. An older security job 50538123286 could not find bare `minimatch`. Neither establishes canonical target updates. Leave alias checks with the dependency maintainer until a job explicitly checks the canonical package for that path or a generated diff updates its alias and lock. A second npm stream would share the lock and leave parser behavior unresolved. Pip job 51486371824 and Actions job 51486371586 establish discovery, with #96/#97 and historical #50 showing changes. Docker observations remain pending for each path.

### CI selection (REQ-004)

[CI](../.github/workflows/ci.yml) retains PR `opened`, `synchronize`, `reopened`, `ready_for_review` and `push` to `main`, without path filters. The current actor check can miss a bot-authored PR reopened by a maintainer. In a synthetic same-repo reopen with fresh idle capacity, the Python function `choose()` in `scripts/ci/route.py` returned local. Leave that capacity function unchanged. No such live incident was observed.

In `ci.yml`, keep the actor check. Require `github.event.pull_request.user.login != 'dependabot[bot]'` alongside same-repo equality in both YAML conditions, the `route` job’s `choose` step and the `local` job. Use the exact inverse of the full eligibility expression for the `route` job’s `hosted` step. Extend `scripts/ci/tests/test_route.py`'s `test_fork_cannot_execute_checkout_router_or_force_local_lane` to evaluate all three expressions with independent actor and author, including maintainer reopen, bot actor, fork, ordinary internal PR, main and manual events. Verify excluded PRs skip checkout router execution and local assignment even with a forced local output. Retain parent validation, checkout identity and fallback behavior.

## Data Flow (step-by-step; include a Mermaid sequence diagram when useful)

1. Compare tracked paths and inputs to configuration. For each dependency record parser support, observed job/path, proposed diff and unresolved owner checks separately.
2. CI routes app and mesh checks to hosted or the validated child. Independent lifecycle runs once on the parent. Match actual checkouts and steps to the source head and base.
3. App tests send Web requests to compiled methods. Identity and ownership precede SQLite admission. The handler parses input, commits or rejects work and releases admission. Inspect response, rows, files and side effects before any worker tick.
4. Mesh tests send multipart requests or reads through FastAPI. Inspect journal-backed job state, activity and artifact responses in temporary storage. For operations, substitute only the worker process and observe the HTTP result and lock release.

## Public Interfaces (APIs, CLIs, schemas, config)

The method tables below retain existing paths and payloads. The inventory counts explicit handlers, excluding framework-generated methods. Use `tsconfig.tests.json` output, the existing `@/` resolver, real `Request` and promised route params. Use TestClient or the existing loopback fixture for FastAPI. No new public endpoint, CLI, auth protocol or product export.

### 6. Boundary Artifact Schemas

[interfaces.json](interfaces.json) v1.0.0 maps module paths to descriptions, `public_exports` (name, kind, signature) and `internal_only` names. Next.js signatures describe callable Web contracts including promised params, with Response covering subclasses. Python entries record registered callables and the ASGI app. Tests and configuration have empty public lists. [module-boundaries.json](module-boundaries.json) v1.0.0 lists module prefixes with descriptions and allowed and forbidden repository import prefixes after alias resolution. Command invocation, fixture data and third-party packages are outside import prefixes. Node tests consume `.test-build/` and production routes consume `src/lib/`. A specific prohibition wins over an allowed parent path. Neither service imports the other's implementation.

## Data Model & Storage (including migrations and idempotency)

No migrations or irreversible production changes. Set temporary `STORAGE_ROOT` before loading app modules and `MESH_WORK_ROOT` before mesh imports. Compare SQLite rows by project and task ID, saved retry key and file bytes. Rebuild each consumed request for replay. Compare the same mesh UUID, options and bytes against one journal and queue entry. Use synthetic projects per case. Close databases, clients and fixture processes before removing temporary roots.

## Concurrency, Ordering, and Consistency (if relevant)

- New `tests/build-admission.test.cjs` uses the established isolated Node process. Set a temporary truthy `globalThis.__stlhubBuildWorker` sentinel before enqueue or polling. The internal worker function reads that global directly. Restore it in teardown. Keep actual `withAuthenticatedAdmission`, `withAdmission`, `enqueueBuildRequest` and SQLite uniqueness checks intact. Spy on request readers to see one live admission during parsing and zero reads on pre-admission rejection. Assert zero outstanding admissions after success and errors.
- In `test_service.py`, before the first `app.main` import, disable `jobs.ensure_worker` in the fixture and replace `trellis.reachable` with a controlled fake. Let the real daemon enter the fake and park on an event for the process lifetime. Bound the wait for its arrival, keep `test_the_reachability_probe_runs_in_the_background` exercising the actual thread, and set cached readings deterministically. Apply initialization to the thread test even when run alone. In `test_restart.py` stub reachability in the child before importing main. Keep the existing fake in `fixtures/restart_server.py`.
- Reuse `test_restart_http.py`'s isolated server with `FIXTURE_NO_WORKER=1` for queued cases. Extend its existing running/done replacement phases for interrupted and completed jobs. Preserve the original no-replay assertions before reconciliation. No shared live journals or real reconstruction.

## Failure Modes & Recovery (timeouts, retries, circuit breakers, degraded modes)

Use deterministic mesh client errors for failed abandonment and readiness. Verify the project survives and the drain stays owned. GET readiness failure returns 503. POST control conflicts return 409. Retry only synthetic work with confirmed safe state. For mesh operations substitute `subprocess.Popen` **and** `os.killpg` together within the test. Record cleanup without signaling a real PID. Simulate a failed process or raise `TimeoutExpired` on timed wait and allow the final wait. On success write fixture baseline, output and report to the supplied temporary paths. Verify source bytes, process-group cleanup and unlocked state. Preserve the MeshFix subprocess boundary.

Only confirmed capacity failure permits hosted fallback after local selection. Keep test failures and ambiguous dispatches visible. Do not retry against live services.

## Security Model (authn/z, permissions, secrets handling, injection defenses)

Use synthetic headers and credentials. Consume the [canonical owner contract](requirements.md#security--privacy) over HTTP only (LaminarAuth 0.1.0, owner record `54a740d`). Its owner retains CA-008/009/023 ForwardAuth. STL.Hub tests session and approved-directory consumption, including offline fallback. Keep the admin allowlist, optional Basic health visibility and release bearer distinct. Clear provider credentials, deny unexpected network calls with counted fakes, and isolate catalog lookup, watcher, preview recovery, rendering and mesh transport. Never log tokens, request bodies or file contents. No permission or branch-setting changes.

## Observability (signals, dashboards, alerts; what you will measure)

Use existing CI logs and lifecycle receipts. In `scripts/ci/mesh-checks.sh` replace pytest `-q` with `-v`, retaining `-p no:warnings -rs` to show case names and skips. Report installed numpy, manifold3d and trimesh using the selected venv's `importlib.metadata`. Distinguish prebuilt environments from candidate installs. Preserve TAP names. Record event, head, base, checkout, attempt, run/job IDs, selected path, child identity if used, failures and skips. No new telemetry. Workflow execution and the [observed empty required check list](requirements.md#observability) are separate evidence.

## Rollout Plan (staged rollout, feature flags, backout)

After design approval, carry the bounded changes through System2 planning and review. Verify isolated fixtures and configuration before evaluating normal CI receipts. Use existing main evidence until an authorized main event occurs. Observe Docker discovery only when an updater runs on the configured revision. Revert the corresponding config, stage or test diff independently if needed. No feature flag, merge, main push, CD, image build, deployment, live test, backup acceptance, spend or cluster assignment here.

## Alternatives Considered (at least 2, with pros/cons)

- **Do nothing / smaller change.** Docker paths alone cost less and leave image recipes untouched. This misses both external Node copies and leaves the routing and HTTP gaps open.
- **Browser-only coverage.** Existing journeys test service replacement well. Intercepted calls cannot exercise admission or establish persisted state. Keep lifecycle and add direct handler cases for those outcomes.

## Open Design Questions

- **Discovery Needed** — Dependency maintainer checks the next update logs for `.github/dependabot.yml` against every Docker path, runner exclusions, alias targets and `tools/minimatch-compat/package.json`. Track unsupported aliases manually until demonstrated.
- **Discovery Needed** — STL.Hub owner refreshes #96–98 receipts against current main and identifies any superseding baseline. Geometry owner evaluates #97 independently. No change to the shared auth contract is proposed.

## Simplicity Budget (maximum new modules, maximum new public interfaces, dependency addition policy, and a required "do nothing / smaller change" alternative that was evaluated)

At most one new test module, zero production modules, zero new public interfaces, zero dependencies or additional workflows. Extend existing suites for all other cases. The smaller change above leaves measurable gaps.

## Rejected Abstractions (abstractions considered and explicitly rejected with rationale)

No separate API harness, mock admission service or copied auth client. They would reproduce behavior the existing handlers must demonstrate. No duplicate update job, generated coverage service or parallel CI pipeline.

## Verification Strategy (mapping to requirements and test strategy)

**REQ-001 and REQ-002.** Compare `git ls-files` to the proposed four updater entries. Check literal Docker directories, runner exclusions, public image references, unchanged build paths and private digests. Verify linked package and alias lock resolutions with `toolchain`'s “patched minimatch retains callable and object APIs for lint consumers” and “native TypeScript checks code while the compatibility API remains available” in app CI. Credit each discovery only with path-specific updater evidence. Configuration, local installation and parser support alone leave discovery open.

**REQ-003.** The [baseline receipts](context.md#observability--telemetry-expectations) give full heads and [job IDs](requirements.md#observability). All three runs passed hosted and lifecycle, skipped local and tested merges on `e3c0c97`. The right-hand merge SHAs below have parents `ddf1649` and the respective PR head. None has matching CI in those receipts.

| Existing PR and head | Run | Tested → current merge | Owner assessment |
|---|---|---|---|
| #96 `e21056c` | 51486574285 | `cb81b2a2` → `bd25de20` | Review numpy floor 2.5.4 → 2.5.5 on current base. |
| #97 `956652b` | 51486582755 | `23fcf011` → `33a36f34` | Keep manifold3d 3.5.2 → 4.0.0 separate for geometry review. |
| #98 `f534324` | 51486585662 | `9b9c9c6a` → `e88bea31` | Review Next and eslint-config-next 16.5.3 and Playwright ^1.66.1 with lock, Node 22 checks and lifecycle. Local Node 26 checks cover a subset. |

Main, #96 and #97 lifecycle already resolved numpy 2.5.5 and manifold3d 4.0.0. Hosted #98 used Next 16.5.3. Recheck heads, base, actual checkout and installed versions before a later decision. Advisory references do not establish deployed exposure without an installed inventory tied to the deployed image.

For #97 vary only manifold3d 3.5.2 versus 4.0.0. Hold app and mesh code, fixture inputs, Python, numpy, trimesh 5.0.0 and all other installed versions constant within each pair. Record versions, measured results and pass/fail/skip reasons per fixture. Use the existing assertions below.

| Fixture under `mesh/tests/` | Existing acceptance criteria |
|---|---|
| `test_condition.py::test_speckle_bodies_are_triaged_out` | Keep one body, drop one. Absolute retained volume matches 8000 with relative tolerance 0.02. |
| `test_solidify.py::test_solidify_fills_cavity_and_requires_acknowledgement` | Watertight, one surface component, volume > 950, extents `[10, 10, 10]` by `np.allclose` with `atol=0.25`. Zero below screening distance, material change flagged, save allowed, source bytes unchanged. |
| `test_operations.py::test_repair_closes_small_hole_without_resampling` | Watertight and savable, 12 output faces, no reported volume change percentage for the open input, source bytes unchanged. |
| `test_operations.py::test_orientation_preserves_shape_and_open_topology` | Open with ten faces before and after, area and sorted extents preserved and minimum Z zero by existing `pytest.approx` comparisons. Savable without material change, source bytes unchanged. |
| `test_condition.py::test_voxel_remesh_closes_an_unmendable_mesh` | Applied result must be watertight with no component increase. The fixture skips rung results `refused` or `failed`, including the observed one-to-twelve-body refusal. Assertion failures remain failures. |

The earlier 20 passes and one skip per combination cover a subset. No direct manifold3d calls were identified in `mesh/app`. These checks compare environments without attributing a result to a specific library call. Geometry review and print acceptance remain open.

**REQ-004 and REQ-005.** Match the following tests to step logs by name and checkout. Baseline main run 51988258260 has hosted job 160740329750 (177 Node, 109 mesh passed, one mesh skip) and lifecycle 160740273264 (12 Playwright plus replacement). Existing quiet pytest summaries lack per-case receipts. Keep unobserved named results pending, including every proposed case.

| Table key | Execution path |
|---|---|
| A | `hosted` app step or validated `local-execution` child app step → `scripts/ci/app-checks.sh` → `npm test` → `tests/<suite>.test.cjs`. Also runs CI/CD unittests, including routing and R1 `ControlWaitTests` and `test_unconfirmed_drain_never_races_a_resume`. |
| M | Same selected job, mesh step → `scripts/ci/mesh-checks.sh` → pytest `mesh/tests/test_<suite>.py`. |
| L | Independent `lifecycle` → Playwright and `scripts/diagnostics/workflow_lifecycle.py` main function over HTTP, without live flags. Keep 30-minute hosted and 20-minute lifecycle budgets. |

For each qualifying PR event verify the tested merge matches the current head and base. For main verify the push SHA. Count CI as successful when routing succeeds, A and M pass on the selected path and L passes on the same checkout. Dependabot and forks must use hosted. Report the unused path as skipped. Missing or skipped named cases remain coverage gaps even on a green run. Retain separate observations for PR and main.

### App member, administrator and operator cases

Each row lists the suite and unique existing test title prefix, or **+** for a proposed test title. **Extend** adds assertions to the named test. All rows run in A. L denotes additional HTTP evidence. Use the suite and title together to match TAP output.

Apply `privacy`'s “every private API refuses missing identity” to every REQ-006 through REQ-008 row, extending its method list for import, review, tasks, candidate, retry and both mesh methods. Check missing and invalid identities (401) and private, no-store on successes and errors. Use “cross-owner mutations refuse” for PATCH, DELETE and build POSTs, extending it for review. Assert 404 for foreign project, job or file access before protected work. An invalid version submitted inside one's own mesh project retains its existing 422. Check persisted state, unchanged foreign data and admission cleanup for mutations. Extend named tests with private header assertions wherever absent.

| REQ | Method and path | Named handler evidence and proposed assertions |
|---|---|---|
| REQ-006 | GET `/api/auth/session` | privacy “every private API refuses missing identity” and welcome “the session endpoint has an empty response” verify 204 and cache headers. |
| REQ-006 | GET `/api/activity` | privacy “lists and activity contain only” verifies owner events. Extend with empty account. |
| REQ-006 | GET `/api/projects` | privacy “lists and activity contain only” verifies owner and empty lists. |
| REQ-006 | POST `/api/projects` | privacy “new project owner comes only” and L verify 201. **+** “invalid project edits leave ownership and data intact” checks invalid model 400. |
| REQ-006 | GET `/api/projects/[id]` | privacy “project reads require the parent owner” and L poll. Extend with returned project ID. |
| REQ-006 | PATCH `/api/projects/[id]` | privacy “new project owner comes only” verifies rename and immutable owner. **+** “invalid project edits leave ownership and data intact” checks blank name and invalid model 400. |
| REQ-006 | DELETE `/api/projects/[id]` | privacy “new project owner comes only” verifies removal. **+** “failed mesh cleanup retains project” checks 503 on failed abandonment. |
| REQ-006 | POST `/api/projects/import` | stl-import “import preserves bytes” 201, “unauthenticated or invalid imports” 400, “release drain blocks import” 503. Extend “streaming limit works” through POST with 64 MiB + 1, 400 and no persisted change. |
| REQ-006 | GET `/api/files/[id]/stl` | privacy “STL reads require” and L. Extend with exact STL bytes, media type and missing file 404. |
| REQ-006 | GET `/api/files/[id]/thumbnail` | privacy “thumbnail reads require” and L. Extend with PNG bytes, media type and missing file 404. |
| REQ-006 | GET `/api/files/[id]/preview` | privacy “color preview reads require”. Extend with saved parts, missing source 404 and failed preview 503. |
| REQ-007 | POST `/api/projects/[id]/chat` | **+** build-admission “chat admission” checks text, blank and malformed JSON 400. |
| REQ-007 | POST `/api/projects/[id]/generate` | **+** build-admission “generate admission” checks description or ready candidate, no description/brief, unknown model/method and disabled parametric 400, absent, foreign or unready candidate 404. L covers drain. |
| REQ-007 | POST `/api/projects/[id]/image` | **+** build-admission “image admission” checks multipart at small configured limit, limit + 1 returns 413, missing/empty file, malformed form and openscad 400. L covers 202. |
| REQ-007 | POST `/api/projects/[id]/engineering-review` | **+** build-admission “review admission” checks owned STL, malformed JSON 400, absent, foreign or non-STL generation 404. |
| REQ-008 | GET `/api/projects/[id]/tasks` | build-tasks “queue status is private” verifies owner access. **+** build-admission “poll returns only task metadata” checks only `tasks` and no stored body. |
| REQ-008 | GET `/api/projects/[id]/references/[candidateId]` | reference-choices “candidate image reads and selection” checks isolation. Extend with ready bytes and media type, unavailable 404. |
| REQ-008 | GET `/api/jobs/[id]` | privacy “job reads require” and “a job cannot disclose a generation” plus L denial. Extend with owned job status. |
| REQ-008 | GET `/api/jobs/[id]/reference` | privacy “reference reads require”. Extend with saved PNG bytes and missing file 404. |
| REQ-008 | POST `/api/jobs/[id]/retry` | release-control “saved-reference retry rejects” 404/409 and “never-confirmed submission retries” pending recovery. **+** build-admission “safe retry reuses task” checks confirmed stop, saved bytes, 202 and replay through POST. |
| REQ-008 | GET `/api/projects/[id]/mesh` | mesh-operations “preview does not create a version”, “cross-owner preview” and “incomplete repairs cannot be saved” verify original, ownership and expired 404. Extend with edited bytes before save. |
| REQ-008 | POST `/api/projects/[id]/mesh` | mesh-operations “preview does not create a version”, “cross-owner preview”, “orientation validates” and “material changes require” verify idempotent save, parent bytes, denial, rotation 400 and acknowledgment 422. |
| REQ-009 | GET `/api/admin/users` | admin “an admin sees aggregate counts” and “admin roster includes approved users” verify cross-owner counts and directory available/unavailable. |
| REQ-009 | GET `/api/admin/activity` | admin “activity summary rolls up errors” verifies cross-owner feed and summary. |
| REQ-009 | DELETE `/api/admin/users/[identity]` | admin “deleting a user requires confirmIdentity” and “cleanup failure retains” verify 400 mismatch, targeted files and data removed only on exact match, partial failures and retry. |
| REQ-010 | GET `/api/health` | L healthy. **+** release-control “health limits configuration visibility” checks 200 and preview failure 503 with Basic enabled, anonymous config hidden and valid credentials revealing config. |
| REQ-010 | GET `/api/internal/release` | release-control “release collection acknowledges” and L verify collection and readiness. **+** release-control “release readiness requires bearer” checks denial, busy/ready and failed mesh query 503. |
| REQ-010 | POST `/api/internal/release` | L drain and resume. **+** release-control “only the owning release can resume” checks denial, malformed JSON or wrong types 400, drain, competing ID 409 and successful resume. |

For **each** proposed REQ-007 test, seed a fresh project. Expect 202 and exactly one stored queued task matching response ID, project and kind (`chat`, `generate`, `image`, `review`) without returning its stored body. Replay identical work for the same ID. Change valid work, including a second owned STL for review, for 409. Test owner during drain (503, `Retry-After: 30`), missing/invalid identity and foreign project during drain (401/404). Check no body reads for these early exits, no new task on rejection and no provider calls. Retain R2 finalized selection and duplicate protection in reference-choices “three different models share” as separate logic coverage.

Extend admin “admin routes refuse anonymous and non-admin callers” across all REQ-009 methods for private error headers and no side effects (401/403). For each release method and mesh reconcile check missing bearer, wrong bearer and member headers alone (403) before protected activity. Use a synthetic release token of at least 32 characters and separate fixtures without pending work for ready-state assertions.

### Mesh client cases

All rows run in M. Only reconciliation requires an application bearer. `replacement` below abbreviates restart_http `test_http_job_and_artifact_survive_process_replacement`. Keep `test_durable_provider_work_survives_mesh_kill_without_duplicate_submit` for same-execution recovery.

| REQ | Method and path | Named handler evidence and proposed assertions |
|---|---|---|
| REQ-011 | GET `/livez` | service `test_liveness_never_touches_trellis` and L verify local 200. |
| REQ-011 | GET `/healthz` | service `test_liveness_never_touches_trellis`, `test_healthz_reports_the_background_reading`. Extend for cached false with OK readiness, age and queue depth. |
| REQ-011 | POST `/jobs` | replacement verifies 202. **+** restart_http `test_job_admission_and_replay` checks file at configured limit, UUID replay, changed input 409, empty file or bad resolution 400, one byte over 413. Extend interrupted replacement with fresh admission 503. |
| REQ-011 | GET `/jobs/{job_id}` | replacement and L verify status. Extend `test_job_admission_and_replay` with unknown ID 404. |
| REQ-011 | GET `/jobs/{job_id}/stl` | replacement verifies persistence. Extend for exact bytes, model/stl, unknown 404, queued 409 and removed after completion 410. |
| REQ-011 | GET `/jobs/{job_id}/original` | Extend replacement with GLB bytes before/after, model/gltf-binary and the same 404/409/410 cases. Remove only fixture artifacts after restart assertions. |
| REQ-011 | GET `/activity` | replacement covers recovery hold and uncollected counts. Extend for queued active count, abandonment and released hold. |
| REQ-011 | DELETE `/jobs/{job_id}` | Extend queued replacement for 200, cancelled job and no active work. |
| REQ-011 | POST `/jobs/{job_id}/ack` | replacement verifies terminal acknowledgment survives restart. Extend for queued conflict 409. |
| REQ-011 | POST `/jobs/{job_id}/reconcile` | replacement checks missing credentials. Extend for remaining 403 cases, wrong stage 409 and authorized interrupted recovery 200 with hold cleared. |
| REQ-012 | POST `/operations` | service `test_mesh_operation_refuses_during_conditioning_without_blocking_health` verifies 429. **+** service `test_operation_http_validation` checks bad rotation, operation, strength and suffix 400, empty and over 64 MiB 413. **+** service `test_operation_http_worker` checks decoded `source_stl`, `stl`, report, unchanged original, failure 422 and timeout 504. |

Keep boundary uploads sequential. Use a temporary file for the oversized multipart operation and a small `MAX_UPLOAD_BYTES` for image limits. Test job artifacts against the fixture directory while the server is running. Count only real HTTP or exported-method assertions as handler evidence.
