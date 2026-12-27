# Release workload validation plan

Status: implementation on review branch, 2026-10-16. See `docs/cd.md` for the
controlled first installation and recovery procedure. No production changes made
as part of this investigation. Baseline: main `405c4d253d7041e3517396f56f9a0d26e1ec0a54`.

## Evidence and limits

The friction log names project `ab7f346b-8d33-4171-8121-ce0dfee83225`.
Its persisted job is `862811cf-ffcc-4e2f-929d-21be362a43a7`, pointing to mesh job
`5d14c798d0e24974a951d77e06e5fc8a`. These are the same identifiers throughout the
following observations. Times are America/Los_Angeles (PDT).

| Time | Observation | Source |
| --- | --- | --- |
| 14:03:01 | Project created | Production project row |
| 14:03:24 | Reconstruction job created and remote ID recorded | Production job row |
| 14:03:53 | Old mesh container stopped | Kubernetes Killing event |
| 14:04:30 | New mesh server started | New mesh container log |
| 14:04:39 | Old app container stopped | Kubernetes Killing event |
| 14:04:45 | New app reports Ready | New app container log |
| 14:05:00 | New mesh returns 404 for the exact remote job ID | New mesh access log |
| 14:05:00 | App records job failure, no generation | Production job row |

CD run `38966091229` replaced these services. The old mesh process log was not
recovered in this investigation. We have not established its last reconstruction
stage or whether TRELLIS continued computing after its caller disappeared.

An isolated reproduction starts two fresh Python processes against the same
scratch directory. The first submits a job with the worker disabled. The second
queries the real FastAPI job route. Result: queued before replacement, HTTP 404
after replacement, reference file still present. No inference is invoked.

Run with the mesh dependencies installed:

```sh
python scripts/diagnostics/mesh_restart.py
```

Exit 1 means the accepted job disappeared. This fails on the
baseline and passes with the candidate journal recovery. It establishes
registry loss on process replacement even with retained files. Kubernetes pod
replacement also discards the current `/work` emptyDir.

Together, the reproduction and production identifiers support replacement-induced
loss of this job's registry entry. They do not establish the reported prolonged
outage. The walkthrough describes a later 14:36 outage and about 31 minutes of
waiting, inconsistent with this row's timestamps. Keep that discrepancy open.
Recover ingress/access history and the original browser timestamps before
assigning a duration or common cause. If that history is unavailable, record the
historical outage duration as unverified and instrument the next controlled run.

## Existing release validation

CD has successfully deployed live releases. Its automated acceptance consists of
backup completion and deployment readiness. App readiness checks SQLite,
OpenSCAD and a PNG render. The optional CI integration lane checks endpoint
availability and inventory, explicitly excluding full TRELLIS reconstruction.
It was skipped for this main push. Post-release manual checks confirmed the
getting-started page and public sign-in boundary, but did not complete a build.

Sources: `.github/workflows/ci.yml`, `.github/workflows/cd.yml`,
`scripts/cd/release.py`, `scripts/ci/integration_checks.py`, `docs/cd.md`.
The release receipt's current `healthy` value means rollout readiness only.

## Implementation sequence and acceptance gates

### 1. Make lifecycle failures reproducible before changing recovery

Extend the process-level harness to cover queued, running, completed-but-unfetched,
and already-collected jobs. Use deterministic reconstruction outputs for CI.
Exercise real HTTP and process boundaries; replace each service independently.
Also replace a pod with fresh scratch storage. Preserve timestamps, process/pod
identities, job IDs, request outcomes and output checksums as test artifacts.

Acceptance: the baseline failure is repeatable; each subsequent fix is tested
against the same failure. A mocked successful rollout is not this test.

### 2. Preserve accepted work and define interruption semantics

Use a durable mesh job journal with stored inputs, options, stages and artifact
references. Mount persistent storage for it; changing Python alone cannot survive
the current emptyDir replacement. Commit accepted jobs before returning 202.
Keep the serial worker and avoid multiple TRELLIS sessions overlapping.

Queued jobs may resume after restart. A running TRELLIS session must not be
silently duplicated: recover it only if the provider protocol proves continuity;
otherwise persist an explicit interrupted state. Preserve completed artifacts
until the app has collected them. Add an owner-authorized retry of the saved
reference image, without generating or charging for a replacement image.
Retries need idempotency and a guard against work still running remotely.

Acceptance: a restart cannot turn an accepted job into an unexplained 404;
completed output remains downloadable; retries do not create duplicate work;
another owner cannot inspect or retry the job. Test disk-full and corrupt-journal
failures, partial writes, deletion and retention as well as clean restarts.

### 3. Coordinate releases with admissions and active work

Introduce an authenticated release-drain protocol that atomically closes new
mutation admissions while the app remains readable. Cover all generation,
review, chat, image and mesh-operation entry points. Already accepted work must
either complete or reach a persisted recoverable state before replacement.
Wait for the app to collect completed mesh results before deleting old scratch.

CD must fail closed on drain timeout, unreadable state, or unsupported protocol.
A single read of queue length is insufficient: submissions can race it, and a
running job is no longer in the pending queue. Use a release identifier and
explicit recovery of abandoned drain state. Do not grant unrestricted pod exec
or broad cluster access to the release account. Roll out the drain capability
before requiring it in CD; the initial transition needs a controlled idle window.

Acceptance: submit concurrently with drain, verify each request is either safely
accepted or clearly deferred, then replace services and recover. Simulate CD
failure after every step. Verify admission resumes without losing queued work.

### 4. Measure deployment availability and report it honestly

Probe the external welcome page, authentication boundary and an authenticated
read-only application route throughout a controlled release. Record individual
responses and outage duration. Current single-replica Recreate deployments have
an availability gap; readiness after deployment does not measure that gap.
Do not change to two SQLite writers as a shortcut.

Add a stable service-unavailable response outside the app's failure domain,
with retry guidance and status information. Keep private data and authenticated
requests out of public caches. The project UI should show elapsed queue/run time,
last update, and explicit interrupted/failed status. Only show queue positions
or ETA ranges backed by measured service data.

Acceptance: users see a recoverable state during a release; measurements meet
an agreed availability budget. A redirect to login alone is not an authenticated
application check. Record readiness and user-path acceptance separately in the
release receipt.

### 5. Prove the complete workflow on the deployed candidate

Use a dedicated test identity and project, with a bounded inference budget and
the deployed source SHA recorded. Start with the saved owl reference to isolate
reconstruction. Require a valid, nonempty STL, a working preview, correct owner
access and a successful download. Then run the complete guided brief-to-image-
to-model path once, including the draft handoff and method labels.

Run the interruption experiment in an isolated deployment first. Do not restart
production simply to reproduce the incident. Gate lifecycle-related releases on
this acceptance; retain fixture-based lifecycle tests in ordinary CI. Keep the
costly live acceptance distinct from cheap per-release health checks. A paid
canary failure should fail acceptance without automatically recharging/retrying.

Acceptance evidence must state exactly which path ran, test identity/project,
source SHA, job IDs, duration, artifact validation and whether a restart occurred.
Only then call the first-run workflow verified. Preserve the user's original
owl project as evidence; do not delete or silently regenerate it.

### Durable GPU recovery (STL reference protocol)

Deploy the provider's `stl_reference` capability before enabling
`TRELLIS_PROTOCOL=durable-v1` on mesh. The provider is maintained in CFDPlayground's
`tools/generation_runtime`; `/cfd/status` must advertise `stl_reference: true`.
CD carries the protocol setting into the mesh rollout.

New jobs persist the provider URL and execution ID before submission. After mesh
replacement, the worker queries that exact execution and collects its verified
GLB when it succeeds. It does not restart a still-running GPU reconstruction.
A failed or interrupted execution may be retried once, only when its receipt
contains `stopped: true` after provider cleanup and GPU synchronization. The next
attempt and preceding stop evidence are persisted before submission. Provider
idleness, timeouts, missing receipts, malformed responses and lost submission
responses never authorize another GPU attempt. A completed artifact whose bytes
or SHA-256 do not match its receipt is not accepted or regenerated.

Legacy Gradio jobs have no per-execution proof and retain their operator hold.
Missing provider journals likewise remain held; automation must not guess that
missing work has stopped. This is deliberate even when the GPU appears idle.

Regression coverage includes killing a real mesh HTTP process while a separate
provider retains its running execution, then completing and downloading the same
job after replacement with exactly one provider submission. Live acceptance must
repeat that sequence against the deployed provider and retain the execution ID,
receipt, saved reference hash, output hash and browser preview/download evidence.

#### Optional STL surface export

Leave `STL_TRELLIS_EXPORT_MODE` unset for the existing export path. CD does
not enable this option. The only opt-in value is `surface-v1` on the mesh
service with `TRELLIS_PROTOCOL=durable-v1`. Before admitting a new request
the mesh service checks that the configured provider's `/cfd/status` reports
`ready: true`, `stl_reference: true` and `surface-v1` in `stl_export_modes`.
Busy providers can still queue compatible work. A missing capability rejects
the request before queueing. A matching refusal on the initial request
leaves the reference available. Rejection of a later retry cannot establish
whether the original request reached the provider.

Only opted-in executions use version 2 provider state. Queued jobs and
reconnections retain the recorded mode, provider URL and execution ID.
After confirmed stop, the single automatic retry advances the execution
suffix while keeping the mode and URL. Retrying an uncertain submission
uses the same request ID and reattaches to an existing record if present.
An explicit retry after confirmed terminal failure starts a new job under
current configuration. A mismatched export receipt holds that execution.
The saved generation's reconstruction report records `export_mode` for
surface-v1. Verify the raw GLB and resulting STL separately before adoption.
This option cannot establish printability.

For rollback, unset the opt-in for new work and retain support for the recorded
mode until existing jobs have finished or been reconciled. Drain all version 2
work before returning to an older consumer or provider. If durable storage is
lost, stop admissions and reconcile against retained execution records before
resubmission. Losing the records is never proof that GPU work stopped.
