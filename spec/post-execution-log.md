# STL.Hub coverage verification

## Run 2026-12-29 22:42 UTC

Karl approved [Gate 4](tasks.md) at `e98e3861250c3e49b269c49b4b3313db15a78b26` including TASK-018. No scope overrides. The tested implementation is `3af39c28dc58c7bc1c66d25594888e26f4f8e0ed` on main `ddf1649548f8cac2c0c5eb8965750db99cefeac4` plus the four planning commits. This log is subsequent evidence only. Independent post-execution review awaits its existing plan decision.

### Execution and scope

TASK-001 confirmed a clean dedicated checkout, four ecosystems, five Dockerfiles, 28 Next exports in 23 files and 11 FastAPI operations. The existing working tree, paused features and backup acceptance stayed separate. No workload submission, deployment, branch setting, provider request or image build.

| Tasks | Executor evidence and local commits | Checks |
|---|---|---|
| 002–006, 018 | CI executor succeeded at `b341a6c`, `0bd72c6`. Eight files covering Docker, CI selection, alias checks, compiler and mesh receipts. | The old workflow admitted a maintainer reopening a Dependabot PR. The regression now exercises ten cases through both route expressions and the local job including forced assignment. The missing compiler path failed before the fix. Simulated compiler exit 0 and 2 both propagate correctly. All three toolchain tests pass. |
| 007–013 | App test engineer succeeded at `3af39c2`. Seven test files including one new admission suite. | Focused combined run 100 passed, up from 87. A new cache header expectation was corrected to retain max-age=0. A previously unstubbed acknowledgment is now intercepted and checked. |
| 014–017 | Mesh test engineer succeeded at `558864f`. Three test files. | Affected tests increased from 48 to 60. Real loopback replacement, journal and queue, simulated worker outcomes and process-group cleanup. No real provider or process signal for the worker simulations. |

Compared the integrated patch with the branch and each delegated diff. All 18 paths match the union of the anchored leases, 1,052 additions and 216 deletions. No public interface, production code, lockfile, shared auth, dependency or CD edits. The [boundaries](module-boundaries.json) still separate production and test imports. No assertion was intentionally weakened.

File counts and reported symbol use versus caps follow. For app tests the counts conservatively include top-level bindings. Inspected named functions and nested helpers separately. Changes to shared suites were integrated together, so per-task attribution within those files uses the authors’ breakdown.

| Task | Files used / cap | Symbols used / cap |
|---|---|---|
| 002, 003, 006 each | 1/1 | 0/0 |
| 004 | 1/1 | 3/5 |
| 005 | 2/2 | 0/4 |
| 007 | 1/1 | 2/12 |
| 008 | 2/2 | 3/8 |
| 009 | 1/1 | 23/24 |
| 010 | 2/2 | 0 new top-level bindings/9 |
| 011 | 2/2 | 4/6 |
| 012 | 1/1 | 2/7 |
| 013 | 1/1 | 3/12 |
| 014 | 2/2 | 4/7 |
| 015 | 1/1 | 3/7 |
| 016 | 1/1 | 2/5 |
| 017 | 1/1 | 5/10 |
| 018 | 2/2 | 2/4 |

TASK-001 and 019–022 had no tracked edits. This workflow record is maintained by the coordinator.

### Local candidate evidence

TASK-019 used four independent clean checkouts of the same commit, Node 22.22.1, npm 10.9.9 and Python 3.12.13. System npm 9.2.0 rejected the existing local file override. The clean npm 10 installs succeeded. Fresh mesh installs resolved numpy 2.6.0, manifold3d 4.0.0 and trimesh 5.0.0. These differ from the controlled floor comparison below.

| Command or job equivalent | Result |
|---|---|
| `python3 scripts/ci/local.py --install` under Xvfb | 16/16 checks passed in 81.832 s, clean source. Health 200 with SQLite and OpenSCAD PNG, home 200, nine static assets, native typecheck. JUnit and coverage XML written. Mesh statement coverage 69% in the measured process. Subprocess tests are separate evidence. |
| A · `bash scripts/ci/app-checks.sh` | Lint, all 190 Node tests, 45 CI tests, 26 CD tests, build and typecheck passed. Includes FailureTarget timing and unconfirmed drain, three-model selection, both routing and compiler regressions. |
| M · `bash scripts/ci/mesh-checks.sh` | 121 passed, one explicit skip. All 121 names match the full JUnit run. Dependency check passed. |
| L · isolated install and build, `npm run test:browser` with fresh storage overlay, `scripts/diagnostics/workflow_lifecycle.py` | 12 passed. Fixture HTTP receipt confirms mesh and app replacement, preview, owner isolation and persistent drain. STL SHA-256 `44aa6d575ee8c22e8e9f3e0d1ae5ea3088cdab9a22355db9e257b4d62b5ba07e`. No image generation. |

The full run also reports 54 scikit-image NumPy deprecation warnings. Turbopack reports two existing dynamic filesystem tracing warnings in meshOperations.ts. No failed local check was ignored.

**REQ-004–012.** Cross-checked the [39-row task map](tasks.md#traceability) against [named handler expectations](design.md#app-member-administrator-and-operator-cases), exported methods, decorators and passing local test names. A and M refer to the selected app and mesh steps. L is supplementary. TAP numbers apply to this checkout only. The same 190 TAP titles appeared in both local runs.

| Requirement | Local evidence in A or M |
|---|---|
| 004–005 | A CI routing matrix, native compiler receipt and fallback handling. M prints versions and case names. All 39 operations linked to 65 distinct passing test cases including shared denials. |
| 006 | A 123–127, 130–135, 166–169, 185. All 22 member methods checked for both missing and invalid identity, unchanged data and private responses. |
| 007 | A 16–19, 134–135. Four POST exports test 202, replay, conflict, validation, drain before body read and foreign denial. No model dispatch. |
| 008 | A 20–21, 23, 57–59, 62, 67, 128–129, 134, 136–137, 141, 152, 160. Tasks, jobs, reference access, confirmed retry, preview and separate save. |
| 009 | A 3–6, 9, 12. Admin denials, activity, confirmed cleanup, partial failure, directory and offline fallback. Canonical LaminarAuth 0.1.0 HTTP consumer only. |
| 010 | A 145–147, 153. Health visibility, bearer denial, collection, busy and ready state, failed mesh, drain conflict and resume. |
| 011 | M service probes, restart_http admission and replay, queued/running/done/collected replacement and durable restart. Covers exact STL and GLB bytes, cancellation, collection, acknowledgment, denied and authorized reconciliation. |
| 012 | M operation HTTP validation, busy contention and worker success, failure and timeout. Source preserved, lock released and health responsive. |

Full receipt SHA-256 `dc62e8247e0231ea4b92a8022b7019d8756fe8608d4ea60874e1d6112bce1497`. Local operation index SHA-256 `2264875864c7b375a0618e337e25a315efc5002b36444d8fad6cb681405bc88f`. Source patch from Gate 4 SHA-256 `2329f020633abc619df83b85353469fed39602fde030d8721c6283b412f79d05`.

### Hosted and updater evidence

**REQ-001–002, TASK-022.** Static inventory passed for all five [Docker paths](design.md#dependency-updates-req-001-req-002), including both CI bases and two preserved Node copy paths. No Docker job has run on this configuration. Dependency maintainer to verify every path and both exclusions on the next eligible update. Runner owner retains the floating ARG and kubectl input. CI and deployment owners retain private image digests and embedded tools.

- [npm run 51486371732](https://github.com/Wehden/StlHub/actions/runs/51486371732), job 159111130932, lists both tools/minimatch-compat and minimatch-modern in the snapshot. [Older job](https://github.com/Wehden/StlHub/actions/runs/50538123286/job/155939559232) reports security_update_dependency_not_found. Local checks confirmed canonical minimatch 11.0.19, TypeScript 7.0.2 and the TypeScript 6 compatibility API. The dependency maintainer still needs an explicit target check or generated alias/lock diff. No second npm stream.
- [pip](https://github.com/Wehden/StlHub/actions/runs/51486371824/job/159111132037) names both bumps for /mesh. [Actions](https://github.com/Wehden/StlHub/actions/runs/51486371586/job/159111130986) names checkout, setup-node, setup-python, upload-artifact and download-artifact. Existing npm, pip and Actions entries are unchanged.

**REQ-003–005, TASK-020 and 022.** Checked GitHub job logs, attempt 1, both hosted and lifecycle checkout SHAs. All four runs passed routing, 177 Node, 109 mesh with one skip, 12 browser and fixture HTTP replacement. Local execution was skipped. All PR checkouts used e3c0c97 as base. Current merge refs instead have ddf1649 as first parent and the exact PR head as second parent.

| Revision | Prior hosted checkout | Current merge tested locally | Hosted A/M and L job IDs |
|---|---|---|---|
| [96](https://github.com/Wehden/StlHub/actions/runs/51486574285) e21056cd | cb81b2a217cadeb135e743a67ec9d19ad0818182 | bd25de2070e4eaba0b1e3f20c534fa2c24a7d136 | 159111850504, 159111788646 |
| [97](https://github.com/Wehden/StlHub/actions/runs/51486582755) 956652b1 | 23fcf0112848b7ff35fe41096cefbad6964637ef | 33a36f34bf366483c2870ae0219f83b6084e98fb | 159111876109, 159111815961 |
| [98](https://github.com/Wehden/StlHub/actions/runs/51486585662) f5343241 | 9b9c9c6ac9b82f19cfd3b9dee3955377f90f22eb | e88bea319ab889b0c4500d96ce57bfec26ecb7cc | 159111930438, 159111825572 |
| [main push](https://github.com/Wehden/StlHub/actions/runs/51988258260) | ddf1649548f8cac2c0c5eb8965750db99cefeac4 | baseline | 160740329750, 160740273264 |

The CI owner still needs actual candidate PR and main receipts. No new event triggered. Opened, synchronize, reopened and ready_for_review are configured, with push to main and no path filters. No observed candidate event for any of these five triggers. Confirm tested parents and child identity where applicable. GitHub reported no enforced status contexts or branch rules for main. No settings changed.

For #98 the separate local merge passed A including 177 Node, 44 CI and 26 CD tests. L passed 12 browser cases with matching Chromium shell 1260 and HTTP replacement. Next and eslint-config-next 16.5.3 and Playwright 1.66.1 matched the lock. #69 and #66 are closed PRs reconciled by [#74](https://github.com/Wehden/StlHub/pull/74). No matching installed app package list in the checked release receipt. No advisory exposure conclusion from PR text.

**TASK-021.** All four combinations of numpy 2.5.4/2.5.5 and manifold3d 3.5.2/4.0.0 passed dependency checks. Matching Python 3.12.13 and trimesh 5.0.0, identical remaining packages and mesh source/test trees. Controls use main constraints. #96 varies numpy at manifold3d 3.5.2 and #97 varies manifold3d at numpy 2.5.4. Each full suite passed 109 with one identical skip. All four sets of 13 measurements had SHA-256 `67d7c51d00a9d242fa0f3e261f9845d5270601d381538ca99bc5f629137ff58b`.

- Kept one body of volume 8000 and removed one speck. Cavity fill gave one watertight component of volume 1030.149235 with extents 10.116996 per axis, no samples below the screen and acknowledgment required. Repair closed 11 faces to 12 without an open-input volume estimate.
- Nine rotations kept 10 open faces, area 1600, sorted dimensions 10/20/30 and minimum Z zero. Sources stayed unchanged. Independent uninstrumented rerun of the 13 cases on both #97 environments reproduced 12 passes and one skip each. All 33 paired STL files were byte-identical.
- Geometry owner retains the skipped torn-shell case. Remeshing one body into twelve was refused on all four combinations. No successful topology result for that case, direct library causation or physical print acceptance.

**Separate CD observation.** [Main CD](https://github.com/Wehden/StlHub/actions/runs/51988656469/job/160741567604) failed the mesh package audit and skipped deployment. Artifact 17927539172 flags Pillow 13.0.0 under CVE-2026-137940 with no fix listed in that report. [Previous successful release](https://github.com/Wehden/StlHub/actions/runs/50697804330) at e3c0c97 has receipt 17395851493, mesh digest sha256:bcd5be86c33f76c7e4a76e1ad40769ad890c6c9f2f3c473b0acd439bb605ab85 and inventory 17395136131 listing Pillow 13.0.0, numpy 2.5.5, manifold3d 4.0.0 and trimesh 5.0.0. This is historical installation evidence only. Release owner to reconcile a supported update and rerun the existing audit separately. No live checks or exemptions.

### Next decision

Awaiting System2 post-execution plan approval. Run independent test engineering, simplification (18 files), security review (identity, bearer and routing), then final code review. No eval or docs-release step proposed because no model behavior, user-facing API, command interface or documentation changed. The API paths under test and internal spec records are unchanged contracts. No overrides or corrective cycles. Gate 5 remains open.

## Post-execution review

Karl approved the four-step review plan on 29 December at 15:10 Pacific. Review began at 23:11 UTC on the implementation at `3af39c2` and its evidence at `b919434`. The original implementation patch, local profile receipt and operation index hashes matched. The default branch was still `ddf1649`. The log above records the original run. Later corrections and hosted observations are recorded separately.

### Independent test engineering · passed

The reviewer reproduced all 190 Node, 45 CI and 26 CD passes, lint and 121 mesh passes with the same voxel refusal. Targeted runs passed 103 Node, 60 mesh, the standalone probe, six routing and 11 local CI cases. A separate observation of 100 tests saw 327 calls across all 28 compiled Next exports, including two or more 401 responses for each member method. Each build POST exercised 202, 400, 401, 404, 409 and 503. The image boundary also returned 413.

One attribution correction leaves all 39 operations covered. The durable recovery test exercises submission, status, STL and activity. Only the running replacement phase in the original pair calls reconciliation. Preserved the original index. The corrected index has SHA-256 `598158c730f05aba6f667981c085c9e1f629c0ac32c5a184abc049065b3412a7`. All 45 named Node and 20 mesh cases matched passing results. No tracked test changes or regressions.

### Simplification · first pass

The reviewer identified a redundant import count, three requirement labels in comments, an overwritten health initializer and duplicated synthetic token setup. No removable wrappers. The instruction to resolve findings through the appropriate owner selects the corrective path. No waiver or change to the approved interfaces.

Corrective cycle 1 removed only duplicate setup, labels and the count already covered by the full snapshot. Three leased test files, no new symbols or interfaces. All 36 affected tests passed both before and after with identical names. ESLint and whitespace checks passed.

### Simplification · recheck passed

The independent recheck of `040ccbe` confirmed the full snapshot and fixture ordering remain. No residual removable abstraction, wrapper, comment or dead code in the correction. No additional tests were run by this reviewer.

The clean local profile at `040ccbe16718b589747fa0ea239f7dcf3d6e572c` passed 16/16 checks in 80.976 seconds. The 190 passing Node names and all 122 mesh names and outcomes matched the earlier profile. The voxel skip and existing warnings remain. The new receipt has SHA-256 `1a8b3462d49fbe64d7571c25a10435e12e14d2d0fbc5f1299f82ce6a66c6be08`.

### Security review · passed

The [review](security.md) identified no required security correction in this change. Six routing tests passed independently. The previous main release audit remains with the release owner and no exception was taken. The security reviewer added only the review record, with no interface or implementation change.

### Final code review · passed

At 23:20 UTC the final reviewer found no required corrective action for publication of `aa83b2fc1fa55271165d66c9a54ac43e8fd76da4`. All 18 implementation files, 39 operation mappings, the corrected local profile, and the paired geometry receipts were checked. Keep the member denial table in sync with new routes. Future routing changes should update the three workflow conditions together.

## Gate 5 summary

The final patch against the approved plan spans 18 implementation files with 1,050 additions and 218 removals. Eight specification and review artifacts accompany it. One new test module, one Docker updater entry, one named Docker stage. No public interface, runtime dependency, application code, authorization policy, workflow permission or CD change. The [task map](tasks.md#traceability) records the paths and checks.

All four approved reviews completed, with one simplification correction and no waivers. Independent tests and the clean profile passed as recorded above. No required security fix. Model evaluations and release documentation review were excluded by the approved plan because there was no model, user-facing or public interface change. Only internal specification and review documents were added.

The candidate is ready for PR review. Match hosted evidence to the PR head and simulated merge in the PR record. Default-branch CI and Docker/alias updater observations require later events. The geometry refusal and separate release audit remain open. Gate 5 and merge authorization are outstanding. No deployment, paid model or live workload is part of this verification.
