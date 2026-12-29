# STL.Hub dependency and API coverage · Gate 2 draft

Karl approved the [Gate 1 context](context.md) on 29 December 2026 at 12:15 PT with “Approve both Gate 1 contexts” per organization coordination. The STL.Hub approval covers the dependency inventory, CI and HTTP coverage baseline and existing bump review at `6a0a6bb7a749e7f2037e4d4e4b5944e2304c3237` on `codex/stl-deps-api-coverage`. That commit adds only the context to `ddf1649548f8cac2c0c5eb8965750db99cefeac4`. Gate 2 requirements await review and approval.

## Functional Requirements

- **REQ-001** The STL.Hub update configuration shall cover the supported dependencies in the inventory below, preserve existing weekly npm, pip and Actions coverage, and include all five Dockerfiles without duplicate update streams.
- **REQ-002** When reporting coverage, the reviewer shall distinguish configured paths, parser support, observed updater discovery and actual changes. Each unresolved or unsupported reference shall have a reason, owner and next check.
- **REQ-003** When reviewing #96, #97 and #98, the reviewer shall match the current PR head, base and tested checkout, distinguish installed versions from declared ranges and assess #97 geometry separately.
- **REQ-004** When a PR opens, synchronizes, reopens or becomes ready for review, or a push lands on `main`, CI shall retain the existing app, mesh and independent lifecycle checks, including hosted execution for Dependabot and forks.
- **REQ-005** For every explicit operation below, the coverage record shall identify its use case, method and path, named entry-point tests for each applicable outcome, executing job and evidence, or a specific outstanding gap. Helper tests and intercepted browser requests alone shall receive no handler credit.
- **REQ-006** When members manage projects, activity, sessions and files, handler tests shall verify private access, owner isolation, validation and persisted effects under the [privacy contract](../docs/privacy.md).
- **REQ-007** When members submit [background builds](../docs/background-builds.md) or [engineering review](../docs/engineering-review.md), tests shall exercise admission, validation, task identity, retries and conflicts through each of the four POST exports.
- **REQ-008** When members poll progress, choose references, retry jobs or [inspect meshes](../docs/guided-inspection.md), tests shall verify owner-only results, safe retries and preservation of the source version.
- **REQ-009** When administrators use the [account and activity APIs](../README.md), tests shall verify aggregate visibility, access denial, exact confirmation and isolated cleanup.
- **REQ-010** When operators check health or control [release drain](../docs/cd.md), tests shall verify availability reporting, configuration visibility, authorization and admission state.
- **REQ-011** When clients use the [mesh service](../mesh/README.md), HTTP tests shall verify admission, job recovery, artifact collection, abandonment, reconciliation and local probe behavior.
- **REQ-012** When clients request mesh operations, HTTP tests shall verify output, validation, contention and worker failure responses while preserving the original.

## Data & Interface Contracts

### Dependency inventory and exceptions

The [baseline config](../.github/dependabot.yml) has no Docker entry. The five Dockerfile paths below all need coverage.

| Source at Gate 1 | Expected coverage and evidence |
|---|---|
| `package.json`, `package-lock.json`, `tools/minimatch-compat/package.json` | npm `/` handles root updates (#98). Check the `file:tools/minimatch-compat` link, override, nested `minimatch-modern` alias for `npm:minimatch@^11.0.19` and matching root lock resolution. Require evidence naming the alias and nested path before crediting discovery. |
| `mesh/requirements.txt` | pip `/mesh` raises floors (#96, #97). Preserve separate review and remeasurement for `trimesh==5.0.0`. |
| `.github/workflows/{ci,cd,ci-capacity-acceptance}.yml` | github-actions `/` covers `uses` in CI and CD ([#50](https://github.com/Wehden/StlHub/commit/4ddb844be7a4fa647f7265bb348394a5024fa72d)). Capacity acceptance has no `uses`. |
| `Dockerfile`, `welcome/Dockerfile` | Verify `node:22-bookworm-slim` in all three app stages and welcome. App stage aliases are internal. |
| `mesh/Dockerfile`, `k8s/ci-image/Dockerfile` | Verify `python:3.12-slim-bookworm` in both. CI also copies Node from `node:22-bookworm-slim` twice. The [baseline Docker parser](https://github.com/dependabot/dependabot-core/blob/fab0c91/docker/lib/dependabot/docker/file_parser.rb) omits external `COPY --from`. CI owner checks both copies alongside Node updates. |
| `k8s/runner/Dockerfile` | Verify global `ARG RUNNER_BASE=ghcr.io/actions/actions-runner:latest` used by `FROM`. Recognition of a floating tag gives no version bump assurance. Runner owner reviews the actual build input. The digest comment in `k8s/runner/runner.yaml` is guidance. |
| `k8s/{app,mesh,welcome,backup}.yaml`, `k8s/runner/{runner,ci-runners}.yaml`, `ci.yml` `WORKER_IMAGE` | Private release and operator outputs stay digest-pinned under CD and operator ownership. Their updates require the corresponding build evidence. No pin changes here. |
| `scripts/cd/release.py` Crane digest, runner kubectl download, OS packages and inline install commands | Outside Docker base-image discovery. Release and image owners review these with the relevant toolchain. Examples and historical receipts are evidence only. |

The [npm fetcher](https://github.com/dependabot/dependabot-core/blob/fab0c91/npm_and_yarn/lib/dependabot/npm_and_yarn/file_fetcher.rb#L500-L540) follows local links. The [parser](https://github.com/dependabot/dependabot-core/blob/fab0c91/npm_and_yarn/lib/dependabot/npm_and_yarn/file_parser.rb#L348-L374) skips `npm:` aliases by default unless `dealias_packages` is enabled. Its setting here is unknown. A second directory alone cannot demonstrate alias coverage. The dependency maintainer should check updater evidence and track the alias manually if unsupported.

The [npm update job](https://github.com/Wehden/StlHub/actions/runs/51486371732/job/159111130932) at `e3c0c97` created #98. Its snapshot includes `tools/minimatch-compat` and `minimatch-modern`, with no bare `minimatch` or logged update check for the target. An older [security job](https://github.com/Wehden/StlHub/actions/runs/50538123286/job/155939559232) at `d074fad7` reported `security_update_dependency_not_found` for `minimatch`. The wrapper was then 11.0.1 and the locked target 11.0.19. Both are now 11.0.19. Snapshot visibility leaves target update capability unresolved. The [pip job](https://github.com/Wehden/StlHub/actions/runs/51486371824/job/159111132037) generated #96 and #97. The [Actions job](https://github.com/Wehden/StlHub/actions/runs/51486371586/job/159111130986) listed all five external actions.

### Handler acceptance cases

Paths in the first table are relative to `/api`. The baseline is 28 methods across 23 [Next.js routes](../src/app/api). Each member operation includes the denial cases under Security & Privacy. Success means the expected response and corresponding stored state.

| Requirement | Method and path | Cases to demonstrate |
|---|---|---|
| 006 | GET `/auth/session`, `/activity`, `/projects` | Empty 204 session, owner-only activity and projects, empty new account. |
| 006 | POST `/projects`, GET/PATCH/DELETE `/projects/[id]` | Create 201, read, rename and delete. Owner cannot be reassigned. Invalid model or blank rename 400. Failed mesh cleanup 503. |
| 006 | POST `/projects/import`, GET `/files/[id]/{stl,thumbnail,preview}` | Import 201 preserves bytes. Malformed or oversized STL 400 (64 MiB limit). Verify owned downloads and preview, missing source/file 404 and preview failure 503. |
| 007 | POST `/projects/[id]/chat` | Text queues `chat`. Blank message or malformed JSON 400. |
| 007 | POST `/projects/[id]/generate` | Valid description or ready project candidate queues `generate`. Missing description without brief, unknown method/model or disabled parametric method 400. Missing, foreign or unready candidate 404. |
| 007 | POST `/projects/[id]/image` | Multipart image at the configured limit queues `image`. One byte over 413. Missing or empty image, invalid form or disabled OpenSCAD mode 400. |
| 007 | POST `/projects/[id]/engineering-review` | Own STL generation queues `review`. Malformed JSON 400. Absent, foreign or non-STL generation 404. |
| 008 | GET `/projects/[id]/tasks`, `/projects/[id]/references/[candidateId]` | Only `tasks` metadata, no stored request body. Ready candidate image bytes and media type, unavailable candidate 404. Retain historical R2 finalized-set selection and duplicate protection tests separately. |
| 008 | GET `/jobs/[id]`, `/jobs/[id]/reference`, POST `/jobs/[id]/retry` | Owned status and saved image, no foreign generation, missing image 404. Safe retry 202 with same task on replay, unconfirmed stop 409. Preserve existing pending-submission recovery. |
| 008 | GET/POST `/projects/[id]/mesh` | Preview and download before separate idempotent save. Invalid rotation 400, expired preview read 404, unacknowledged material change 422. |
| 009 | GET `/admin/users`, `/admin/activity`, DELETE `/admin/users/[identity]` | Aggregate reads, anonymous 401, non-admin 403, confirmation mismatch 400, exact match removes only target data and reports partial failures. |
| 010 | GET `/health`, GET/POST `/internal/release` | Healthy 200, degraded 503, anonymous config withheld when auth enabled, authorized visibility. Authenticated drain, readiness and resume, wrong payload types 400, competing drain 409, readiness query failure 503. |

Each REQ-007 success returns 202 with one persisted task matching the project, kind and returned ID, without its stored body. An identical active request reuses that ID. Different valid work on the busy project returns 409. Verify these through [real admission](../src/lib/releaseControl.ts) and [queue persistence](../src/lib/buildTasks.ts) before any inference.

The [mesh app](../mesh/app/main.py) exposes 11 operations. Only reconciliation has an application-level release token check here.

| Requirement | Method and path | Cases to demonstrate |
|---|---|---|
| 011 | GET `/livez`, `/healthz` | Local liveness, cached reachability and queue depth. Unreachable TRELLIS leaves readiness OK. |
| 011 | POST `/jobs`, GET `/jobs/{job_id}` | Multipart image at limit 202, same UUID and input reuse job, changed input 409. Empty or invalid resolution 400, one byte over 413, recovery hold 503. Read status, unknown job 404. |
| 011 | GET `/jobs/{job_id}/stl`, `/jobs/{job_id}/original` | STL and GLB bytes and media types. For both, unknown 404, unfinished 409, missing after completion 410. |
| 011 | GET `/activity`, DELETE `/jobs/{job_id}`, POST `/jobs/{job_id}/ack` and `/jobs/{job_id}/reconcile` | Check active, uncollected and recovery state. Abandon queued job, acknowledge terminal job, reconcile interrupted job. Invalid acknowledgment or reconciliation state 409. |
| 012 | POST `/operations` | Valid `source_stl`, `stl` and `report`. Invalid rotation, operation, strength or file type 400. Empty or over 64 MiB 413, busy 429, failed worker 422, timeout 504. |

## Error Handling & Recovery

Verify all four build handlers reject an owner during drain with 503 and `Retry-After: 30`. Authentication, ownership and drain checks precede body reads. Rejections leave no new task, provider call or outstanding admission. Successful and failed mutations release admission. Retain replacement tests and historical R1 checks for the 30-second `FailureTarget` bound and no premature resume.

Preserve [CI routing](../docs/ci-capacity-routing.md). Only confirmed capacity failure allows hosted fallback after local selection. Accepted failures and ambiguous outcomes remain failures.

## Performance & Scalability

Use isolated CPU fixtures, controlled workers, storage and startup probes. Simulate timeouts without waiting for real providers. Keep existing workflow budgets (30 minutes hosted, 20 minutes lifecycle) and shared checks. No additional pipeline or live integration.

## Security & Privacy

Check private, no-store responses including errors. Missing or invalid member identity returns 401. Foreign resources return 404 before protected work. Both release methods and mesh reconciliation reject missing or incorrect bearer credentials with 403, including member identity alone. Use synthetic accounts, tokens and data. Keep receipts free of secrets and user content.

The LaminarAuth owner record at local commit `54a740d656c2620ad5bbf50e1a11c91cc808be6c` in `spec/central-auth/coverage.md` identifies version `0.1.0`, `src/laminarauth` tree `1f3efd34555edef7ae91ee62e5960171284f5dc7`. STL.Hub consumes it over HTTP only. LaminarAuth owns CA-008/009/023 ForwardAuth coverage for `/app` and `/api/auth/session`. STL.Hub exercises its consumer handlers, including session 204/401 and the admin directory response. There is no client SDK to add. Preserve the existing contract without reimplementation.

## Observability

Record event, source head, base, tested SHA, run and job IDs, selected path, failures and skips. Keep workflow configuration, observed execution and branch protection distinct. The [Gate 1 receipts](context.md#observability--telemetry-expectations) give full heads and tested versus current synthetic merges.

| Baseline | CI run | Hosted job | Lifecycle job |
|---|---|---|---|
| main `ddf1649` | 51988258260 | [160740329750](https://github.com/Wehden/StlHub/actions/runs/51988258260/job/160740329750) | [160740273264](https://github.com/Wehden/StlHub/actions/runs/51988258260/job/160740273264) |
| #96 `e21056c` numpy | 51486574285 | 159111850504 | 159111788646 |
| #97 `956652b` manifold3d | 51486582755 | 159111876109 | 159111815961 |
| #98 `f534324` Next, eslint-config-next, Playwright | 51486585662 | 159111930438 | 159111825572 |

GitHub reports `main` protected in `branches/main`, with `required_status_checks.enforcement_level` set to `off` and empty contexts. `rules/branches/main` returned `[]`. These workflows ran, but GitHub lists no required merge checks. No settings changed.

Each hosted job passed 177 Node and 109 mesh tests with one mesh skip. Each lifecycle job passed 12 Playwright tests and the HTTP replacement exercise. Local was skipped. The PR runs correspond to their heads on the older base `e3c0c97`. None tested the current merge with `ddf1649`.

The main, #96 and #97 lifecycle installs already resolved numpy 2.5.5 and manifold3d 4.0.0. Hosted #98 used Next 16.5.3. Lower bounds, a prebuilt local environment and advisory references do not establish deployed exposure. Report affected versions only against a matching installed inventory and image identity.

## Backward Compatibility & Migration

Preserve all routes, status codes, data formats, ownership rules, disabled parametric submission, storage, release gates and the MeshFix child-process boundary. No migration. Keep existing bumps separate.

## Compliance / Policy Constraints

Scope ends at STL.Hub coverage. No paused features, backup acceptance, external comments, merges, deployment, security changes, paid calls, cluster submissions, GPU runs or real-data destructive tests. A successful `main` push can trigger CD. Use existing evidence for that path.

## Validation Plan

TAP numbers below refer to the hosted app step in main job `160740329750`. HTTP lifecycle evidence comes from job `160740273264`.

| Requirement | Test or evidence → job | Outstanding verification |
|---|---|---|
| 001–002 | Compare tracked files and `.github/dependabot.yml` with updater logs or generated diffs naming each dependency and path. Check lock consistency with `npm ci --ignore-scripts`. | Dependency maintainer verifies alias target update capability and Docker discovery. Mark unobserved paths pending. |
| 003 | Reconcile the receipts above against current head, base and tested merge. Compare candidate versions in the actual environment. | STL.Hub owner reviews #96 and #98 on current base. For #97 compare body count, volume, topology and source preservation across versions. Keep the one-to-twelve-body voxel skip visible. Geometry and print acceptance remain open. |
| 004–005 | Inspect [CI](../.github/workflows/ci.yml), routing tests and run logs. Match each named case to its step and checkout. | Verify future changes on normal PR and main events when available. Report any missing runs or skipped tests explicitly. |
| 006 | App · `privacy` TAP 117–119 list, ownership and project read, 122–124 files, 125/126 missing identity and foreign access. `stl-import` 153/154/156 import, denial and drain. `welcome` 172 session GET. | Verify invalid project edits, cleanup and preview failures and import limits through handlers. |
| 007 | App · `privacy` 125/126 deny chat, generate and image. `build-tasks` 16/21 test queue and disabled parametric helpers. Lifecycle exercises image 202 and generate 503. | Prove each POST’s admission, duplicate, conflict, drain and input boundaries. Include review success and denial. `engineering-review` logic alone leaves its route unverified. |
| 008 | App · `build-tasks` 17 task GET, `mesh-operations` 51/52 preview, save and isolation, `reference-choices` 131 candidate read, `release-control` 139 retry denial. | Verify retry success and replay at POST. TAP 138 tests the queue helper. Check remaining task, reference and preview boundaries. |
| 009 | App · `admin` 3 anonymous and non-admin denial, 12 roster. | Match aggregate activity, confirmation and partial deletion assertions to named handler tests. |
| 010 | App · `release-control` 137 tests the token helper. `scripts/cd/tests/test_release.py` covers R1. Lifecycle exercises health, drain and resume over HTTP. | Verify config visibility, degraded health, release GET/POST token denial, malformed requests and readiness failures at the handlers. |
| 011–012 | `test_service.py`, `test_restart_http.py` → mesh. Existing probes, restart, STL, acknowledgment, reconciliation denial and busy response are partial coverage. | Verify remaining job, GLB, recovery and operations cases over HTTP. `test_operations.py` alone exercises geometry logic. |

App means `scripts/ci/app-checks.sh` running `npm test` over `tests/*.test.cjs` and `*.test.mjs`, plus CI/CD unit suites. Mesh means `scripts/ci/mesh-checks.sh` running pytest over `mesh/tests/`. Both run in `hosted` or the validated `local-execution` child. `lifecycle` independently runs Playwright and `scripts/diagnostics/workflow_lifecycle.py` without generated-brief mode. Use actual Next.js exports with Web requests and promised params or loopback HTTP, and FastAPI TestClient or loopback HTTP. Retain real admission and response handling.

## Traceability Matrix

| Requirement | Design Section | Task IDs |
|---|---|---|
| REQ-001–003 | Pending Gate 2 approval | Pending design |
| REQ-004–005 | Pending Gate 2 approval | Pending design |
| REQ-006–010 | Pending Gate 2 approval | Pending design |
| REQ-011–012 | Pending Gate 2 approval | Pending design |

## Open Requirements

No new product requirements proposed. The STL.Hub owner should identify any superseding specification. Historical R1 and R2 remain regression references. Updater observations and current-base qualification remain evidence gaps.
