# STL.Hub dependency and API coverage · Gate 4 draft

## Task Graph Overview

Karl approved the [Gate 3 design](design.md) at `20d6d684e055f9f28bb1dd4457dc3c53892389bd` on 29 December 2026 at 13:41 PT via organization coordination (“Approve both + local Ray fixture”). Only the STL.Hub design applies here. **Gate 4 awaits approval.** This plan records proposed work and verification. It makes no new acceptance claims.

After approval, TASK-001 establishes the baseline. Dependencies below permit independent work on configuration (002–006, 018), app (007–013), mesh (014–017) and bump reviews (020–021). Serialize writers in one checkout, including shared suites. Join the implementation at 019 for full local validation. At 022 reconcile actual event and updater evidence, leaving unavailable observations pending. Independent review follows the existing System2 sequence in Execution Notes.

## Tasks

Each heading gives the goal. **After** lists prerequisites by task number. Each budget gives `max_files / max_new_symbols / interface_policy` in that order. The anchored `write_lease` lists all permitted tracked outputs, one regex per line. `[]` means read-only with no tracked output. Verification keys N, P, A, M and L are defined below.

### TASK-001 · Freeze the review baseline

**After** Gate 4 approval · **Recommended Mode** executor · **Budget** 0 / 0 / none · **Risk** Med, stale bases or overlapping work invalidate results.

**write_lease** `[]`

- Check `git status --short --branch`, `git rev-parse HEAD`, `git diff HEAD --stat`, worktree ownership, open PRs and existing owner work. Verify approved inputs are unchanged. Inventory manifests, Docker stages, image pins and workflows with `git ls-files` and `git grep`. Compare exported methods and FastAPI decorators to [interfaces](interfaces.json), [boundaries](module-boundaries.json) and the design tables. Read AGENTS.md and the installed Route Handlers guide.
- **Verify** four ecosystem inventories, 23 route files with 28 explicit exports and 11 mesh operations. Record tool versions, known gaps, targeted baseline test outcomes and clean source identity before edits. Reuse matching receipts. Investigate drift before touching affected files.
- **Backout** discard only owned scratch data and invalidate stale comparisons.

### TASK-002 · Expose the CI Node base

**After** 001 · **Recommended Mode** executor · **Budget** 1 / 0 / none · **Risk** Med, changing the final stage or copy paths breaks the worker.

**write_lease**
```text
^k8s/ci-image/Dockerfile$
```

- Add the design’s Node 22 `node_source` stage before Python 3.12. Point both copies at that stage.
- **Verify** `git diff HEAD -- k8s/ci-image/Dockerfile` and inspect FROM/COPY lines. Match both original image tags, order, Node binary and module paths, final Python stage and remaining instructions exactly. Static evidence only. No image build or pin change.
- **Backout** restore the two external copies together with removal of the new stage.

### TASK-003 · Configure one weekly Docker update

**After** 002 · **Recommended Mode** executor · **Budget** 1 / 0 / none · **Risk** Med, recursive matching could include private outputs.

**write_lease**
```text
^\.github/dependabot\.yml$
```

- Apply the approved Docker entry with limit 3 and exactly `/`, `/mesh`, `/welcome`, `/k8s/ci-image`, `/k8s/runner`. Exclude `**/runner.yaml` and `**/ci-runners.yaml`.
- **Verify** parse YAML locally and compare with `git ls-files`. Expect exactly five Dockerfiles, each once, no deployment YAML targets. Check three root Node stages, welcome Node, mesh Python, both CI stages, runner ARG and FROM. Compare existing npm, pip and Actions entries to HEAD unchanged, including groups, limits, increase strategy and separate trimesh review. Actual updater matching awaits 022.
- **Backout** remove just the Docker entry.

### TASK-004 · Check wrapper and alias resolution

**After** 001 · **Recommended Mode** test-engineer · **Budget** 1 / 5 / none · **Risk** Med, wrapper and target versions can differ.

**write_lease**
```text
^tests/toolchain\.test\.cjs$
```

- Extend both named toolchain cases in the design. Trace root devDependency, override, lock link and nested manifest through `minimatch-modern` → `npm:minimatch@^11.0.19` at baseline. Match installed canonical name and version to the resolved lock. Check `@typescript/native` → `typescript` and `typescript` → `@typescript/typescript6` likewise. Preserve behavioral checks.
- **Verify** `npm ci --ignore-scripts` in isolated scratch, then N(toolchain). Confirm no manifest/lock edits, no second npm stream. Local resolution cannot demonstrate updater capability.
- **Backout** remove the additional resolution assertions only.

### TASK-005 · Preserve hosted routing for bot authors and actors

**After** 001 · **Recommended Mode** executor with test-engineer verification · **Budget** 2 / 4 / none · **Risk** High, misrouting could execute excluded checkout code locally.

**write_lease**
```text
^\.github/workflows/ci\.yml$
^scripts/ci/tests/test_route\.py$
```

- Extend `test_fork_cannot_execute_checkout_router_or_force_local_lane` first. Reproduce a maintainer reopening a same-repo Dependabot PR with idle capacity. Evaluate the actual choose, hosted fallback step and local job expressions for independent actor/author, bot actor, forks, ordinary internal PRs, main push, main/non-main dispatch and unsupported events. Force local output to check the second boundary.
- Require non-bot PR author with same-repo equality in both eligibility conditions. Keep actor guard and exact inverse hosted step. Preserve capacity selection, parent and immutable checkout validation, permissions, jobs and budgets.
- **Verify** `python3 -m unittest discover -s scripts/ci/tests -v`. Excluded PRs must skip checkout router execution and assignment, select hosted and retain lifecycle. Confirm that only a verified capacity failure permits fallback after selection. Test failures and ambiguous assignment stay failed. Inspect PR actions, main trigger and absence of path filters per 022.
- **Backout** revert the paired workflow and test changes together, retaining the failed scenario in evidence.

### TASK-006 · Make mesh results attributable

**After** 001 · **Recommended Mode** executor · **Budget** 1 / 0 / none · **Risk** Low, an incorrect interpreter could misreport packages.

**write_lease**
```text
^scripts/ci/mesh-checks\.sh$
```

- Use the selected venv’s `importlib.metadata` for numpy, manifold3d and trimesh. Replace pytest quiet mode with `-v`, preserving `-p no:warnings -rs`, compile and install behavior.
- **Verify** `bash -n scripts/ci/mesh-checks.sh`, then M at 019. Match versions against that venv’s inventory, named cases and skip reasons against pytest. Distinguish prebuilt from fresh installs.
- **Backout** undo logging and verbosity changes.

### TASK-007 · Cover member identity, projects and activity

**After** 001 · **Recommended Mode** test-engineer · **Budget** 1 / 12 / none · **Risk** High, foreign reads or mistaken cleanup can expose or remove data.

**write_lease**
```text
^tests/privacy\.test\.cjs$
```

- Extend the named privacy denial table across **all 22** member methods, including import, review, tasks, candidate, retry and both mesh methods. Apply the common member checks below. Include review in cross-owner mutations.
- Exercise empty session 204, owner-only activity and lists including a new account, create 201, owned read by ID, rename without owner reassignment and deletion. Add the design’s invalid model/blank edit 400 and failed mesh cleanup 503 cases. Inject only the failed abandonment, retaining the project.
- **Verify** N(privacy, welcome). Check returned IDs, database rows, unchanged foreign records and zero residual admissions. Confirm session 204/401 at the consumer.
- **Backout** undo this privacy extension only.

### TASK-008 · Verify import, downloads and preview

**After** 007 · **Recommended Mode** test-engineer · **Budget** 2 / 8 / none · **Risk** Med, large uploads and artifacts require isolated storage.

**write_lease**
```text
^tests/privacy\.test\.cjs$
^tests/stl-import\.test\.cjs$
```

- Extend streaming validation through the actual POST. Check byte-preserving 201, malformed and 64 MiB + 1 rejection 400 without persisted changes, cancellation and drain 503 before reading. Check exact owned STL and PNG bytes and media types, absent files 404, preview parts, absent source 404 and preview failure 503.
- **Verify** N(stl-import, privacy) sequentially with row and filesystem comparisons including failure paths.
- **Backout** remove only import and file additions.

### TASK-009 · Exercise admission on all four build POSTs

**After** 007 · **Recommended Mode** test-engineer · **Budget** 1 / 24 / none · **Risk** High, real workers could consume tasks or contact providers.

**write_lease**
```text
^tests/build-admission\.test\.cjs$
```

- Create the only new test module. Use the admission isolation described below. For **each** named admission test, queue a fresh project’s valid work, expect 202 and one stored queued task with matching ID, project and kind, no stored body in response. Replay a fresh identical request for the same ID. Change valid work for 409, including a second owned STL for review.
- For each handler test owner during drain (503, `Retry-After: 30`) and missing/invalid identity or foreign project during drain (401/404). Count zero body reads on early rejection, one live admission during parsing, zero after success or error, no extra task or provider call.
- **Verify** N(build-admission, privacy). Chat text succeeds, blank/malformed JSON 400. Generate from description or ready candidate, reject absent description without brief, invalid method/model and disabled parametric 400, missing/foreign/unready candidate 404. Multipart image at configured limit succeeds, +1 byte 413, missing/empty image, invalid form or OpenSCAD mode 400. Review owned STL, malformed JSON 400 and absent/foreign/non-STL generation 404.
- **Backout** withdraw this module after its dependents, preserving rejection evidence.

### TASK-010 · Poll and retry without duplicating work

**After** 009 · **Recommended Mode** test-engineer · **Budget** 2 / 9 / none · **Risk** High, unsafe retries can duplicate work.

**write_lease**
```text
^tests/build-admission\.test\.cjs$
^tests/privacy\.test\.cjs$
```

- Add “poll returns only task metadata” and “safe retry reuses task”. Confirm the sole tasks field, no stored request, owned job status, generation isolation, saved reference PNG and missing file 404. Verify confirmed stop and saved bytes, actual retry POST 202 and replay with the same retry key and task ID.
- **Verify** N(build-admission, build-tasks, privacy, release-control). Retain missing/foreign job 404, unconfirmed stop 409 and never-confirmed submission recovery. Distinguish queue helper assertions from handler evidence.
- **Backout** remove only polling, job and retry additions.

### TASK-011 · Check reference selection and mesh preview

**After** 007 · **Recommended Mode** test-engineer · **Budget** 2 / 6 / none · **Risk** Med, preview must preserve the source.

**write_lease**
```text
^tests/reference-choices\.test\.cjs$
^tests/mesh-operations\.test\.cjs$
```

- Check ready candidate bytes/type and unavailable 404. Preserve R2 finalized-set selection and duplicate protection separately. Compare original and edited downloads before saving, expired preview 404, invalid rotation 400, invalid generation inside own project and unacknowledged material change 422. Exercise separate idempotent save.
- **Verify** N(reference-choices, mesh-operations, privacy). Compare version count, parent bytes and ownership before and after each action.
- **Backout** undo additional assertions only.

### TASK-012 · Check administrator boundaries

**After** 001 · **Recommended Mode** test-engineer · **Budget** 1 / 7 / none · **Risk** High, deletion must stay confined to synthetic targets.

**write_lease**
```text
^tests/admin\.test\.cjs$
```

- Check all three handlers for anonymous 401 and non-admin 403 without changes, private/no-store success and errors, aggregate counts and activity across owners, approved directory and offline fallback. Exercise mismatched confirmation 400, exact targeted deletion, partial failure reporting and retry.
- **Verify** N(admin) against isolated users, database and files. Compare other accounts and ensure denied calls perform no protected work.
- **Backout** undo these admin assertions.

### TASK-013 · Distinguish health visibility from release control

**After** 001 · **Recommended Mode** test-engineer · **Budget** 1 / 12 / none · **Risk** High, release state and credentials must remain isolated.

**write_lease**
```text
^tests/release-control\.test\.cjs$
```

- Exercise health 200 and degraded preview 503 with Basic enabled, anonymous config withheld and valid credentials revealing config. For both release methods verify private responses and bearer denial before body or mesh work. Check collection, busy and empty ready states, failed mesh readiness 503 retaining drain, malformed JSON/types 400, competing release 409 and owning drain/resume.
- **Verify** N(release-control) and the CD unit suite in A including R1’s 30-second FailureTarget bound and no premature resume. Compare drain owner, calls and admissions.
- **Backout** remove fixture and assertion changes.

### TASK-014 · Isolate mesh startup and probes

**After** 001 · **Recommended Mode** test-engineer · **Budget** 2 / 7 / none · **Risk** High, import starts a worker and reachability daemon.

**write_lease**
```text
^mesh/tests/test_service\.py$
^mesh/tests/test_restart\.py$
```

- Before importing main in service tests disable `jobs.ensure_worker` and park the real daemon inside controlled `trellis.reachable` on a process-lifetime event. Bound the initial wait. Stub reachability before the restart child imports main. Keep the loopback server’s existing fake.
- **Verify** P(test_service.py::test_the_reachability_probe_runs_in_the_background) alone, then P(test_service.py, test_restart.py). Check daemon execution, local 200 without inline provider calls, cached false still ready, age and queue depth.
- **Backout** undo the fixture changes together and isolate any remaining probe-dependent runs.

### TASK-015 · Verify mesh submission and recovery

**After** 014 · **Recommended Mode** test-engineer · **Budget** 1 / 7 / none · **Risk** High, replay and recovery must preserve accepted work.

**write_lease**
```text
^mesh/tests/test_restart_http\.py$
```

- Add `test_job_admission_and_replay` using the existing server, `FIXTURE_NO_WORKER=1` and small `MAX_UPLOAD_BYTES`. Verify multipart at limit 202, identical UUID/options/bytes reuse one job, journal and queue entry, changed input 409, empty/bad resolution 400, +1 byte 413, status and unknown 404.
- Extend interrupted replacement. Preserve no-replay checks before reconciliation, new admission 503 while held, reconciliation credential denials, authorized wrong stage 409 and interrupted recovery 200 releasing the hold.
- **Verify** P(test_restart_http.py). Check activity and retain durable same-execution recovery without duplicate submission.
- **Backout** withdraw admission and recovery extensions.

### TASK-016 · Verify collection and abandonment across replacement

**After** 015 · **Recommended Mode** test-engineer · **Budget** 1 / 5 / none · **Risk** Med, deleting a fixture too early invalidates restart evidence.

**write_lease**
```text
^mesh/tests/test_restart_http\.py$
```

- Extend queued, done and collected phases. Check active count, queued acknowledgment conflict 409 before abandonment 200 and cancellation, zero remaining active work, terminal acknowledgment and uncollected counts across restart.
- **Verify** P(test_restart_http.py). For STL and original GLB separately check exact fixture bytes before/after replacement, `model/stl` and `model/gltf-binary`, unknown 404, queued 409 and missing 410. Remove only completed fixture artifacts after persistence checks while serving.
- **Backout** undo only these additional phase assertions.

### TASK-017 · Exercise mesh operation outcomes over HTTP

**After** 014 · **Recommended Mode** test-engineer · **Budget** 1 / 10 / none · **Risk** High, process-group cleanup must never signal real PIDs during simulation.

**write_lease**
```text
^mesh/tests/test_service\.py$
```

- Add `test_operation_http_validation` and `test_operation_http_worker`. Verify invalid rotation, operation, strength or suffix 400, empty or over 64 MiB 413 and busy 429. Use a temporary file for oversized multipart input.
- Substitute `subprocess.Popen` and `os.killpg` together within the test. Write baseline, output and report to supplied paths. Simulate failing worker 422 and timed wait raising TimeoutExpired 504, allowing final wait.
- **Verify** P(test_service.py). Compare decoded source and result STL, report and unchanged original. Assert group cleanup, final wait, unlocked state and responsive health. Preserve MeshFix child isolation.
- **Backout** withdraw new cases with their scoped process fakes.

### TASK-018 · Repair the local compiler invocation

**After** 004 · **Recommended Mode** executor with test-engineer verification · **Budget** 2 / 4 / none · **Risk** Med, the wrong executable blocks the full receipt.

**write_lease**
```text
^scripts/ci/local\.py$
^scripts/ci/tests/test_ci\.py$
```

- **New since design, proposed for Gate 4.** Local preflight reproduced exit 1 (`MODULE_NOT_FOUND`) for `node node_modules/typescript/bin/tsc --noEmit`. That compatibility package provides `tsc6`. The native compiler reported 7.0.2. Align this one invocation with [local CI](../docs/local-ci.md#typescript-compiler-and-tooling-api) and toolchain tests via `node node_modules/@typescript/native/bin/tsc --noEmit`. Leave the CLI, receipt format, aliases and CI ordering unchanged.
- **Verify** add a LocalTests regression exercising actual command construction with isolated output and a controlled check runner. Verify exact compiler arguments, success and propagated nonzero typecheck failure in receipt and exit status. Run `python3 -m unittest discover -s scripts/ci/tests -p test_ci.py -v` before and after. A standalone compiler run cannot replace the successful full profile at 019.
- **Backout** revert this invocation and regression together, report the profile blocked.

### TASK-019 · Validate the complete local candidate

**After** 002–018 · **Recommended Mode** test-engineer · **Budget** 0 / 0 / none · **Risk** High, stale environments or shared browser data would invalidate results.

**write_lease** `[]`

- Run the full receipt profile, A, M and L in Execution Notes on stable source. Share equivalent results only for the same inputs, command and environment. Check static configuration, leases, diff, interfaces and boundaries. Exercise every named handler case, routing and recovery, including unrelated existing tests in those suites.
- **Verify** review command exit codes, source hashes, timing, install inventory, TAP, JUnit, coverage, pytest names and skips, browser and replacement receipts. Require full pass for each claimed suite. Record blocked, failed, skipped, flaky and missing results separately with changed files, repro and owner. Keep failed evidence through reruns.
- **Backout** stop owned fixtures only, retain receipts and invalidate mismatched runs.

### TASK-020 · Reconcile existing dependency PRs

**After** 001 · **Recommended Mode** test-engineer · **Budget** 0 / 0 / none · **Risk** Med, a green head run can cover an older base.

**write_lease** `[]`

- STL.Hub owner checks current PR state, base, exact head, diff, synthetic merge parents, tested SHA, attempt and job logs against the [recorded heads](context.md#observability--telemetry-expectations) and [job IDs](requirements.md#observability). Baseline runs #96 `51486574285`, #97 `51486582755`, #98 `51486585662` tested older merges on `e3c0c97`. Refresh before any decision.
- **Verify** use isolated current merge checkouts where available. For #96 compare numpy 2.5.4 and 2.5.5 with other versions fixed using full mesh tests. For #98 check manifest and lock against installed Next, eslint-config-next and Playwright, full Node 22 A and L including matching Chromium. For #97 require 021 separately. Reuse exact matching evidence. Keep independent PRs separate from the coverage branch.
- Compare advisory references (#69/#66 where available) against existing deployed inventory tied to image digest, component, installed version and affected range. Report unknown when missing. CI installs, floors and advisories alone establish no deployed exposure. No live probes.
- **Backout** quarantine mismatched comparisons, leaving all PRs untouched.

### TASK-021 · Qualify the #97 geometry comparison independently

**After** 020 identifies source and fixtures · **Recommended Mode** test-engineer · **Budget** 0 / 0 / none · **Risk** High, a skipped topology case can mask incompatibility.

**write_lease** `[]`

- Geometry owner compares isolated Python 3.12 environments using identical source, fixtures, options, numpy, trimesh 5.0.0 and every other installed version except manifold3d 3.5.2 versus 4.0.0. Verify frozen inventory differences and `python -m pip check` for both. Use the shared code with compatible dependency constraints, recording any baseline-floor override. Never describe the lower version as satisfying #97.
- **Verify** run P on the full mesh suite in both environments and extract every parameter of the five named fixtures below. Planning preflight (`.ci/plan-geometry-jYmvqw/`) matched mesh app/test trees against `33a36f34` and collected 13 cases per environment, including nine rotations. This verifies selection only. Recheck both sets of node IDs before comparison. Reuse those runs for the matrix. Capture measured values and pass/fail/skip reason per side using existing fixtures and local observation where pytest omits values. Preserve [design tolerances](design.md#verification-strategy-mapping-to-requirements-and-test-strategy). Report missing measurements explicitly.

| Fixture under mesh/tests | Compare on both sides |
|---|---|
| `test_condition.py::test_speckle_bodies_are_triaged_out` | One kept, one removed, absolute volume 8000 within 2% relative. |
| `test_solidify.py::test_solidify_fills_cavity_and_requires_acknowledgement` | Watertight single component, volume >950, extents [10,10,10] with allclose atol 0.25, zero below screening distance, material change, save allowed and unchanged source. |
| `test_operations.py::test_repair_closes_small_hole_without_resampling` | Watertight, savable, 12 faces, no open-input volume change percentage, unchanged source. |
| `test_operations.py::test_orientation_preserves_shape_and_open_topology` | Open ten-face topology, area and sorted extents preserved, minimum Z zero with existing approx comparisons, savable without material change, unchanged source. |
| `test_condition.py::test_voxel_remesh_closes_an_unmendable_mesh` | Applied result watertight with no component increase. Refused/failed rung skips remain unresolved, including historical one-to-twelve-body refusal. Assertion failures stay failed. |

- **Backout** discard noncomparable environments after retaining receipts. Keep #97 separate for owner review. These fixtures establish neither print acceptance nor direct library causation.

### TASK-022 · Reconcile updater and CI execution evidence

**After** 019–021 for final reconciliation, observations as available · **Recommended Mode** test-engineer · **Budget** 0 / 0 / none · **Risk** High, unsupported discovery or missing execution may look green.

**write_lease** `[]`

- Dependency maintainer separates configured path, parser support, observed check and generated diff for each manifest. Compare actual update logs or diffs to the configured revision. Check each Dockerfile, both CI bases, runner ARG/override and actual exclusions. Runner owner checks floating `latest` and kubectl. CI owner checks both Node copies. CD/operator owners retain private app, mesh, welcome, backup, runner and WORKER_IMAGE digests. Release/image owners retain Crane, inline and OS installs. Preserve runner digest guidance.
- Reconcile pip `51486371824` (#96/#97), Actions `51486371586` (five actions in CI/CD, capacity workflow has no uses, historical #50) and npm `51486371732` (#98). The nested snapshot and older `50538123286` lookup failure leave target updates unresolved. Require a canonical check for the nested path or generated alias and lock diff. Otherwise track manually with dependency maintainer, including TypeScript aliases where unobserved.
- **Verify** inspect existing GitHub events read-only. Separate `pull_request` opened, synchronize, reopened, ready_for_review and `push` to main. Record actor/author category, head/base, actual checkout, merge parents or push SHA, attempt, run/job IDs, selected path and step outcomes. Match route success, A/M on hosted or validated child with parent identity and cleanup, plus L independently on the same checkout. Expect hosted for bots/forks and record unused paths as skipped. Confirm fallback only after confirmed capacity failure. Compare trigger configuration to observed execution and required checks separately.
- Link each design row and outcome to exact TAP title or pytest node, job/step and result, including additional L evidence. Baseline main `51988258260` and older PRs cannot cover new tests. Mark missing events, unavailable logs, skips, cancellations and failures individually with owner and next check. Observe the next authorized event or update job without triggering it.
- **Backout** withdraw any unsupported claim and retain the original evidence.

## Definition of Done Checklist

- [ ] Approved scope, clean attribution, ≤1 new test module, no product, public interface, dependency, additional workflow, shared auth or release changes. Account for every lease and budget.
- [ ] All tracked manifests, five Dockerfiles and excluded pins have path-level evidence or an explicit pending status, reason, owner and next check. Existing bumps have current head/base assessments and separate geometry results.
- [ ] All 39 operations mapped to named handler outcomes, negative cases, private boundaries and persisted effects where applicable. No helper-only or intercepted request credit.
- [ ] Full local receipt and supplemental A/M/L checks reviewed. Preserve R1/R2, skips, failures, coverage and independent paired measurements. Document any unverified result.
- [ ] Report local readiness separately from actual hosted and main observations. Claim execution only for matched steps. Keep missing checks open even on a passing workflow.
- [ ] Existing post-execution review and Gate 5 decision recorded with any overrides. No merge, publication or deployment implied.

## Execution Notes

**Authority and scope.** The Codex role contracts permit executor project config and test-engineer test edits. The compiled reference regexes omit nested Dockerfiles and `.test.cjs` tests. They are advisory in this Codex distribution. The exact paths above explicitly define the proposed scope here. An enforcing runner would need those paths resolved before affected tasks. No permission edits. The sole new module is `tests/build-admission.test.cjs`. Keep [interfaces](interfaces.json) and [boundaries](module-boundaries.json) unchanged. The two local CI files in 018 are internal commands/tests. No new project Markdown output. Roll back only owned hunks in reverse dependency order, preserving prior work.

**Checkpoints.** After Gate 4 approval use the executor contract, targeted checks first, recording before/after behavior and actual changed files, new symbols and interface delta per lease. Reuse named tests instead of duplicating assertions. Keep failures and report out-of-scope fixes. The parent records execution and approved overrides in `spec/post-execution-log.md` per System2. After executor success obtain the existing post-execution plan decision. Sequence independent test-engineer verification, triggered simplification and security review, eval/docs review if triggered, then final code review and Gate 5. Review affected checks after corrections. No external comments, feature or backup work, security settings, image build, live testing, paid calls, GPU, cluster dispatch, main push, merge or deployment.

**Isolation.** Use fresh owned checkouts or scratch paths with no user environment files, provider keys or real stores. Preserve existing `.ci/` including `.ci/pr98`. Set temporary STORAGE_ROOT and MESH_WORK_ROOT before imports. Close DBs, clients and owned processes before cleanup. Serialize boundary uploads. Keep real admission, SQLite, journal and response handling. Stub only external edges, startup probes, rendering, watchers, catalog lookup and transport as needed, counting unexpected calls. Keep receipts free of credentials and user content.

**Member and operator checks.** Use compiled Next exports with Web Requests, the established alias resolver and promised params, or loopback HTTP. Use FastAPI TestClient or loopback for mesh. Every member method checks missing/invalid identity 401, foreign resources 404 where applicable, private/no-store including errors, no unauthorized effects, and released admissions after mutations. Set and restore the truthy `globalThis.__stlhubBuildWorker` sentinel before enqueue/poll in build-admission. Rebuild consumed requests. Use synthetic release secrets ≥32 characters. Both release verbs and mesh reconciliation require 403 for absent, wrong and member-only credentials before protected work. Reconciliation alone requires an application bearer in mesh. Consume LaminarAuth 0.1.0 via the [owner’s HTTP contract](requirements.md#security--privacy) at `54a740d`. Owner retains CA-008/009/023 ForwardAuth. No SDK, copied implementation or live identity calls.

**Commands and receipts.** Recheck Node 22 via `/usr/bin/node` (preflight 22.22.1, shell default 26.3.1), npm version and Python via `uv python find --offline 3.12`. Use a clean PATH so child commands resolve the same tools. Check OpenSCAD, Xvfb, xauth, matching Chromium shell and free loopback ports/display. Use available isolated local CPU resources for complete suites. No dependency on cluster capacity.

- **N** run `node_modules/.bin/tsc -p tsconfig.tests.json` then `node --test --test-concurrency=1 tests/<suite>.test.cjs` listing each named suite explicitly. **P** from mesh use the selected isolated interpreter with `python -m pytest tests/<file-or-node> -v -p no:warnings -rs` or `tests/` for all.
- **Full profile** run `python3 scripts/ci/local.py --install` in a fresh isolated candidate checkout with Python 3.12, no quick flag. Existing comparison venvs lack pip/pytest-cov. Validate source commit, hash, dirty diff, build engine and each exit status in the fresh receipt directory. Retain lint, CI tests, npm test, production build, loopback HTTP, native typecheck, mesh inventory/check, compile, pytest, JUnit and coverage XML. A smoke pass alone is insufficient.
- **A** selected app step `bash scripts/ci/app-checks.sh`. Verify clean install, lint, full `npm test`, both `python3 -m unittest discover -s scripts/ci/tests -v` and `python3 -m unittest discover -s scripts/cd/tests -v`, build then `npx tsc --noEmit`. **M** selected mesh step `bash scripts/ci/mesh-checks.sh` with fresh MESH_CI_VENV and verbose names. Keep these separate from the receipt profile where the commands differ. Both use hosted or validated local-execution, hosted budget 30 minutes.
- **L** independent lifecycle, 20 minutes on CI. Use a separate isolated `npm ci`, Python 3.12 venv with mesh requirements, pytest and httpx, and `npm run build`. Run all `npm run test:browser` cases with an ignored temporary config overlay via `-- --config <overlay>` retaining repository testDir, server cwd and options while assigning fresh storage/output. Preserve existing `/tmp/stlhub-guided-browser`, never reuse another server. With display `:198` free, run `python scripts/diagnostics/workflow_lifecycle.py <fresh-receipt-directory>` without live flags. Verify source, owner isolation, replacement, persistence, preview and drain results. Preserve failure traces privately.

## Traceability

| Requirement | Tasks | Verification |
|---|---|---|
| REQ-001 | TASK-001, TASK-002, TASK-003, TASK-004, TASK-022 | Inventory, Docker stage and config checks, A toolchain, updater evidence |
| REQ-002 | TASK-001, TASK-003, TASK-004, TASK-022 | Per-path discovery, alias and exception records |
| REQ-003 | TASK-020, TASK-021, TASK-022 | Exact merge and install evidence, geometry pairs |
| REQ-004 | TASK-005, TASK-006, TASK-018, TASK-019, TASK-022 | Routing, native compiler, A/M/L event receipts |
| REQ-005 | TASK-001, TASK-006, TASK-007–017, TASK-018, TASK-019, TASK-022 | Named cases, step logs and gaps below |
| REQ-006 | TASK-007, TASK-008 | A privacy, welcome, stl-import |
| REQ-007 | TASK-007, TASK-009 | A privacy, build-admission |
| REQ-008 | TASK-007, TASK-010, TASK-011 | A privacy, build-admission, build-tasks, reference-choices, release-control, mesh-operations |
| REQ-009 | TASK-012 | A admin |
| REQ-010 | TASK-013 | A release-control, CD unit tests |
| REQ-011 | TASK-014, TASK-015, TASK-016 | M service, restart, restart_http |
| REQ-012 | TASK-017 | M service |

Each operation below inherits the exact named tests and outcomes in the matching [app](design.md#app-member-administrator-and-operator-cases) or [mesh](design.md#mesh-client-cases) design row. TASK-007 adds the common member denials. TASK-019 and TASK-022 apply to every row. L indicates supplementary lifecycle evidence only.

| Requirement | Method and path | Primary task | Job |
|---|---|---|---|
| REQ-006 | GET `/api/auth/session` | TASK-007 | A |
| REQ-006 | GET `/api/activity` | TASK-007 | A |
| REQ-006 | GET `/api/projects` | TASK-007 | A |
| REQ-006 | POST `/api/projects` | TASK-007 | A + L |
| REQ-006 | GET `/api/projects/[id]` | TASK-007 | A + L |
| REQ-006 | PATCH `/api/projects/[id]` | TASK-007 | A |
| REQ-006 | DELETE `/api/projects/[id]` | TASK-007 | A |
| REQ-006 | POST `/api/projects/import` | TASK-008 | A |
| REQ-006 | GET `/api/files/[id]/stl` | TASK-008 | A + L |
| REQ-006 | GET `/api/files/[id]/thumbnail` | TASK-008 | A + L |
| REQ-006 | GET `/api/files/[id]/preview` | TASK-008 | A |
| REQ-007 | POST `/api/projects/[id]/chat` | TASK-009 | A |
| REQ-007 | POST `/api/projects/[id]/generate` | TASK-009 | A + L |
| REQ-007 | POST `/api/projects/[id]/image` | TASK-009 | A + L |
| REQ-007 | POST `/api/projects/[id]/engineering-review` | TASK-009 | A |
| REQ-008 | GET `/api/projects/[id]/tasks` | TASK-010 | A |
| REQ-008 | GET `/api/projects/[id]/references/[candidateId]` | TASK-011 | A |
| REQ-008 | GET `/api/jobs/[id]` | TASK-010 | A + L |
| REQ-008 | GET `/api/jobs/[id]/reference` | TASK-010 | A |
| REQ-008 | POST `/api/jobs/[id]/retry` | TASK-010 | A |
| REQ-008 | GET `/api/projects/[id]/mesh` | TASK-011 | A |
| REQ-008 | POST `/api/projects/[id]/mesh` | TASK-011 | A |
| REQ-009 | GET `/api/admin/users` | TASK-012 | A |
| REQ-009 | GET `/api/admin/activity` | TASK-012 | A |
| REQ-009 | DELETE `/api/admin/users/[identity]` | TASK-012 | A |
| REQ-010 | GET `/api/health` | TASK-013 | A + L |
| REQ-010 | GET `/api/internal/release` | TASK-013 | A + L |
| REQ-010 | POST `/api/internal/release` | TASK-013 | A + L |
| REQ-011 | GET `/livez` | TASK-014 | M + L |
| REQ-011 | GET `/healthz` | TASK-014 | M |
| REQ-011 | POST `/jobs` | TASK-015 | M |
| REQ-011 | GET `/jobs/{job_id}` | TASK-015 | M + L |
| REQ-011 | GET `/jobs/{job_id}/stl` | TASK-016 | M |
| REQ-011 | GET `/jobs/{job_id}/original` | TASK-016 | M |
| REQ-011 | GET `/activity` | TASK-016 | M |
| REQ-011 | DELETE `/jobs/{job_id}` | TASK-016 | M |
| REQ-011 | POST `/jobs/{job_id}/ack` | TASK-016 | M |
| REQ-011 | POST `/jobs/{job_id}/reconcile` | TASK-015 | M |
| REQ-012 | POST `/operations` | TASK-017 | M |
