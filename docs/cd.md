# Automatic releases from main

`.github/workflows/cd.yml` runs after CI completes. Only a successful **push** CI
run from this repository's **main** branch is eligible. PR CI, feature branches,
the retired live-baseline branch, failed CI, and commits superseded by a newer
main tip cannot trigger a release. Production runs are serialized and an active
rollout is never cancelled just because another commit arrives.

The gate checks main's current SHA through GitHub's API. Builds check out that
exact tested SHA on GitHub-hosted workers and produce app, mesh and welcome
images with a source-revision label. The self-hosted dispatcher transfers the
images into a temporary, unprivileged publisher pod, pushes them to the existing
cluster registry, verifies each revision label, and records immutable digests.
No Docker socket or production credential is given to that pod.

The deployment job uses the `production` GitHub environment, restricted to the
`main` branch. Its `PRODUCTION_KUBECONFIG` secret belongs to the separate
`stlhub/release` service account. CI's existing `stlhub-ci/dispatcher` service
account retains only its existing worker-pod permissions. Repository
administrators configure the environment and apply `k8s/runner/cd-rbac.yaml`;
workflows never grant themselves permissions.

Before updating images, CD records the currently deployed digests and starts a
one-off Job from `stlhub-backup`. A failed or timed-out backup prevents deployment.
It rechecks main after the backup, then rolls out mesh, app and welcome in order,
waiting for each Deployment to become ready. The existing app readiness probe
checks SQLite, OpenSCAD and an actual rendered PNG. Image updates preserve the
existing environment, secrets, volumes, networking and replica strategy.

A failed rollout stops the release and fails the GitHub run. CD does not restore
a database or automatically put an older binary against a potentially migrated
database. The `release-receipt` artifact records previous and requested digests,
source SHA, backup Job, and components completed before a failure. Inspect schema
compatibility before using those previous digests for recovery. Backup Jobs are
retained for seven days; backup archives follow the existing backup policy.

## Operations

After merging a PR into main, watch **CI**, then **CD**, in GitHub Actions. A
successful release records `stlhub.wehden.com/source-sha` on each Deployment's pod
template. Deployment images and the release receipt are the release source of
truth; the image pins in `k8s/*.yaml` remain bootstrap/recovery references. Do not
reapply an old bootstrap image pin over a newer CD release.

To retry a failed release, rerun its CD workflow. A retry is refused if main has
moved on. In that case, fix the cause and use a successful CI run for the latest
main commit. A failed main CI run never releases an older green commit instead.

CD patches images, selected environment settings and the welcome handoff
timings described below. Other manifest changes (RBAC, ingress, PVCs,
secrets, resource settings, backup definitions) still require an operator to
apply them deliberately. No paid inference requests are part of the automatic deployment checks.

The scoped service-account credential is stored only in the Kubernetes token
Secret and the production GitHub environment, not Git, artifacts or logs. Rotate
it by replacing `stlhub/release-token`, updating the environment secret, verifying
a release, and removing the superseded token. The runner writes its kubeconfig
to a private temporary directory for the deployment step and removes it afterward.

## Welcome handoff

[Run 50697804330](https://github.com/Wehden/StlHub/actions/runs/50697804330)
recorded one HTTP 502 on `/` at 00:10:53 UTC on December 21, 2026. The old
welcome pod stopped in that second. The new pod had failed its first readiness
probe one second earlier. Adjacent welcome samples returned 200 and the sign-in
boundary returned 302. These observations are consistent with a delay in routing
updates. They cannot identify which hop returned the error or its duration.

Both the bootstrap manifest and the CD patch for `stlhub-welcome` set
`minReadySeconds: 5`. The rolling update keeps the old pod while the replacement
remains ready for five seconds. A five-second Kubernetes `preStop.sleep` keeps the
outgoing server listening while endpoint removal propagates, before Node receives
SIGTERM. The hook runs within the existing termination grace period. Only new
pods have the hook, so the first rollout replaces an old pod without this delay.
The app and mesh retain their current shutdown behavior.

Verify both settings on the live Deployment after release. Compare welcome
samples in `availability.json` with Deployment events on this rollout and the
next replacement. Keep every failed sample, including transient errors on an
otherwise successful release. A successful final check alone cannot establish
continuous availability.

To back out, revert the welcome timings in both files. In the rollback release
explicitly patch `spec.minReadySeconds` to 0 and the welcome container's
`lifecycle.preStop` to null. Omitting either field in a strategic merge patch
leaves its previous value in place. Confirm the rollout completes and verify
the live settings and public routes before removing the temporary reset patch.

## Validation

`python3 -m unittest discover -s scripts/cd/tests -v` tests branch/event gates,
stale commits, image provenance inputs, backup ordering/failure, rollout failure,
and publisher name collisions. The normal CI app checks run these tests.
A registry-publishing canary uses CI's existing dispatcher permissions and does
not change deployment images.

## Workload-aware release protocol

The release controller requires protocol version 1 at `/api/internal/release`. This route
uses a separate `RELEASE_CONTROL_TOKEN` (at least 32 characters), not a user's
identity or Basic credential. App and mesh pods receive it from Kubernetes Secret
`stlhub-release-control`, key `token`. It must never appear in logs or receipts.
The controller Job mounts only this Secret and has no service-account token.

Before backup or image replacement, CD verifies `/work` uses the named
`stlhub-mesh-work` PVC and atomically closes public mutation admissions. Accepted
background tasks can finish. CD waits for admissions, queued/running tasks,
reconstructions, and uncollected mesh results to reach zero. Interrupted GPU work
blocks the release until its previous session has been reconciled. A failed or
unsupported control endpoint prevents promotion.

After rollout, CD checks application health and the guide route while admissions
remain closed, verifies the public welcome/authentication boundary, then reopens
admissions. The receipt uses `ready`, with separate acceptance fields; it never
claims a complete generated-model test. `availability.json` contains timestamped
HTTP observations during the release. `STLHUB_ACCEPTANCE_COOKIE` is an optional,
dedicated test account cookie stored as a GitHub environment secret; without it,
`authenticatedTested` is false. Cookies, response bodies and login URLs are never
written to artifacts. Session expiry fails the authenticated probe when configured.
A fixed monitor User-Agent avoids treating a blocked default Python client as
application downtime.

Drain, verify and resume Jobs require general-tier amd64 workers
(`localk8s.io/workload-tier=general`, `kubernetes.io/arch=amd64`). Check eligible
capacity with `kubectl get nodes -l localk8s.io/workload-tier=general,kubernetes.io/arch=amd64`.
This excludes intermittent workstations without pinning a specific host. In run
50665054847 a drain was assigned to a worker just after its agent stopped. The
pod stayed Pending and terminal failure arrived only when the worker returned.

A true `FailureTarget` gives the Job 30 seconds to finish terminating. A healthy
drain still has its full 35 minutes to wait for accepted work. If termination
remains uncertain, CD stops before backup and records the drain Job and release
ID. Before retrying, inspect the Job and its pods, confirm no outstanding drain
can still run, verify the deployed images and reconcile admission ownership.
Resume only the matching release if needed. For a finished drain, a failure before
promotion reopens admissions only after verifying all deployment images remain
unchanged. Partial or uncertain rollouts leave the
drain closed and record the release identifier. An operator must inspect those
rollouts and active work before reopening it;
there is no lease that silently reopens admissions during a long rollout.

### Controlled first installation

Image-only CD cannot install the first release protocol or persistent mesh mount.
For an installation that lacks these prerequisites, CD intentionally refuses to
promote. Stage the reviewed images and complete this operator transition:

1. Create the release-control Secret without printing its value. Apply
   `k8s/mesh-storage.yaml` and `k8s/release-control-network-policy.yaml`. Preserve
   live node placement and service addresses, which differ from bootstrap YAML.
2. Use a temporary authenticated maintenance route to prevent new public mutation
   requests. Allow already accepted work to finish. Verify app tasks/jobs and the
   provider's active/pending state, then complete a database backup. A single
   pending-queue length is insufficient. Preserve the original owl evidence.
3. Patch the live mesh deployment's `work` volume to the PVC, add the Secret env
   reference, and use the reviewed candidate digest. Patch the app's Secret env
   reference and candidate digest. Preserve all unrelated runtime settings and
   source annotations. Do not reapply stale bootstrap image or placement pins.
4. Test the authenticated drain endpoint, persistence and artifact collection.
   Install the welcome outage page and Traefik error middleware. Its backend
   Service port is 80; the welcome container listens on 8080.
5. Verify authenticated reads and the public sign-in boundary before removing the
   temporary maintenance route. Enable normal CD only after this bootstrap proof.
   Retain the backup and previous image digests. The additive app schema is not a
   reason to erase or restore a user's database during rollback.

The transition requires live verification in addition to implementation tests.
The local-path
PVC survives pod replacement on its bound node; it is not node-loss recovery or
an off-node backup. Add its journal and uncollected artifacts to a tested backup
policy before claiming either guarantee. Local-path's requested capacity is not
an enforced per-directory quota; monitor disk availability.

### Recovery operations

- **Interrupted GPU session:** leave the queue held. Check the provider's active
  session, including other applications. Only after confirming it stopped, call
  the mesh `POST /jobs/{id}/reconcile` with the release token through an approved
  operator connection. This enables an explicit owner retry of the saved image;
  it does not automatically replay the interrupted operation. Existing queued
  jobs may resume once the hold clears.
- **Unfinished admission after an unexpected app exit:** inspect the
  `release_admissions` table and correlate its timestamp with the stopped process
  and tasks. These records intentionally do not expire. Clear only records proven
  abandoned, then recheck the drain. Never clear them merely because they are old.
- **Failed release:** use the exact `releaseId` from its receipt when calling the
  app control endpoint with `draining:false`, after checking deployed versions and
  work. A different release cannot take over the lock. A later workflow rerun has
  a new identifier and therefore fails closed until the old release is resolved.
- **Corrupt or unwritable journal:** preserve `/work`, stop new admissions, and
  restore/reconcile from evidence. Do not delete the journal to make readiness
  green. Uncollected completed results are retained until acknowledged; deleted
  projects are explicitly abandoned and reaped after terminal completion.

## Acceptance commands

The ordinary CI workflow now includes `HTTP workflow / service replacement`.
It builds the real Next app and tests it over HTTP with a deterministic mesh
provider fixture. It replaces mesh and app processes, validates identical STL
bytes and PNG previews, and checks owner isolation and persisted release drains.
No provider credentials are supplied to that job.

```sh
python scripts/diagnostics/mesh_restart.py
python scripts/diagnostics/workflow_lifecycle.py /tmp/stlhub-lifecycle-receipt
```

Use a Python environment with `mesh/requirements.txt` plus pytest/httpx installed;
`workflow_lifecycle.py` also needs a built standalone app, OpenSCAD and Xvfb.
An explicitly requested live reconstruction can use a saved reference against a
local operator port-forward to TRELLIS:

```sh
python scripts/diagnostics/workflow_lifecycle.py /tmp/stlhub-live-receipt \
  --live-reference /absolute/path/to/reference.png \
  --trellis-url http://127.0.0.1:17860
```

That mode uses isolated app data, retains its mesh journal, and does not restart
the live provider. It tests one reconstruction; it does not test image generation,
Google login, or the production ingress. Keep those acceptance claims separate.

## Bootstrap verification, 2026-10-17

Merged main `c0eb9016f9329d1e4c2e8e2b436eaa947add6b47` was installed with
its published app, mesh and welcome digests. Existing node placement and the
app's `stlhub-data-evac-20261016` PVC were preserved. The mesh now mounts
`stlhub-mesh-work`, bound on backdraft. The pre-promotion archive was
`/backups/stlhub-20261017T171023Z.tar.gz`, with checksum verification successful.

The temporary mutation gate required namespace-local copies of the existing
authentication middleware: Traefik rejects cross-namespace middleware references
from IngressRoute resources in this cluster. An authenticated orientation preview
then returned the maintenance response. The temporary gate and copies were removed
after the new app protocol became available.

Ten completed legacy reconstructions had no durable remote journal and started
with `mesh_acked=0`. The operator verified each stored binary STL's triangle count
and length, its PNG signature, and its STL hash before marking only those ten
completed jobs collected. No running or uncertain submission was cleared.

A saved reference was reconstructed through the authenticated production UI on
the new service. The app collected the output and the remote journal recorded
`collected=true`. After draining and replacing mesh and app pods, journal and
artifact hashes were unchanged. The persisted drain still owned the release.

CD attempt 2 of run `39032568401` exposed an additional startup race: newly
created release-control pods received connection refusals, while a probe waiting
five seconds reached the same authenticated endpoint. Control requests now retry
transport failures for at most 60 seconds using the same release ID and request
body. HTTP authentication and protocol errors still fail immediately. A successful
operator-controlled release does not replace a green GitHub CD run; check the
latest run and receipt before claiming automatic CD acceptance.

The operator verification also found that optional credential setup reused the
job-name variable. The Python controller then polled `STLHUB_AUTH_PASSWORD`
instead of its verification Job. The environment-variable loop now uses a separate
name, and the regression test checks the exact polled and returned Job name.

The corrected controller completed an operator release of the exact merged-main
images with receipt status `ready`. All 14 public-route samples passed; that
observer had no test cookie. Separately, the signed-in browser verified the guide,
reconstruction, matching STL download after replacement, and orientation preview
after resume. At that checkpoint, automatic CD still awaited the controller fixes
in PR #29. That was a historical bootstrap condition, not the current release
procedure. The current workflow runs CD after successful push CI on `main`;
see [the workflow](../.github/workflows/cd.yml). For example,
[PR #49 CD](https://github.com/Wehden/StlHub/actions/runs/40270284074)
completed successfully. Each later release still needs its own receipt and
acceptance evidence.

## Approved-user directory prerequisite

Before promoting the first release that sets `LAMINARAUTH_DIRECTORY_URL`:

1. Deploy the companion LaminarAuth directory listener and its Service/ingress
   NetworkPolicy from LaminarAuth PR #34. The listener exposes only
   `GET /v1/approved-users` on port 8083 for the fixed `stlhub-main` scope.
2. Provision the same random bearer token in Secret `stlhub-approval-directory`,
   key `token`, in both the `laminarauth` and `stlhub` namespaces. Use the secret
   provisioning workflow without printing the value or saving it in Git.
3. Apply the STL Hub egress policy before enabling the endpoint:

   ```sh
   kubectl apply -f k8s/approval-directory-network-policy.yaml
   ```

CD deliberately does not create this NetworkPolicy or grant itself permission
to do so. The default-deny policy otherwise blocks the directory on port 8083.
This exception permits only app pods to reach the LaminarAuth console pods on
that port; it grants no access to console management endpoints.

CD carries the directory URL and optional token Secret reference into the app
Deployment. Verify `/api/admin/users` as an admin reports
`directory.status: available`, and confirm an approved zero-project user appears
with `Approved` and `No activity yet`. Anonymous and non-admin requests must still
be denied. A missing token, unreachable directory, or stale response leaves the
app usable but shows unknown approval and an explicit incomplete-roster warning.

STL compilation defaults to a 120-second budget; previews retain 30 seconds.
`OPENSCAD_STL_TIMEOUT_MS` overrides the compilation budget, while an existing
`OPENSCAD_TIMEOUT_MS` remains the fallback for both. Timeout failures remove any
partial STL and report the applicable budget. Increasing these values does not
fix invalid geometry or establish printability.

## Installed mesh package audit

Before publishing a release, the hosted mesh-image build exports its installed
Python package inventory, including pip, and audits those exact versions with
pip-audit. The audit disables dependency resolution and package installation;
missing inventory, scanner failures, or reported vulnerabilities block image
publication. The `mesh-package-audit` artifact retains the inventory and report.
This checks Python packages, not operating-system packages or model quality.
The image upgrades its base installer to pip 26.3 before installing requirements.

## Reconstruction withdrawal and rollback

Keep the existing drained, single-writer rollout order. Deploy mesh before app,
on the existing work PVC. The new app requires `withdrawal_version: 1` from
mesh `GET /activity` before deleting projects with remote work. Release
verification also requires this version, explicit idle values, no reconciliation
hold and zero `withdrawals` in the app's release status. Never use an empty
queue as proof that a GPU execution stopped.

The app commits one `mesh_withdrawals` row per remote ID in the same transaction
that removes the project. The watcher retries pending rows, including during a
drain, eight at a time. A missed acknowledgement or outage leaves deletion
pending. Inspect the count and oldest creation time with
`SELECT COUNT(*), MIN(created_at) FROM mesh_withdrawals;`. Check mesh readiness,
PVC health, free inodes, worker logs and connectivity before retrying a release.
Allow the watcher to finish. Do not clear rows manually. A failed file sweep
can leave partially removed files or an already abandoned job on a retained
project. Retry deletion after the underlying error is resolved.

The worker syncs a permanent empty `/work/.withdrawn-<uuid hex>` marker for
each withdrawn ID. Reaping the job never removes this marker. Preserve dotfiles
and the worker journal together. The app backup CronJob backs up /data only.
It cannot restore lost worker markers. After worker storage loss or a restore
from unequal points in time, keep admissions closed and reconcile withdrawal
history, saved job identities and any running provider executions before
resuming. A restored app may contain jobs that have already been withdrawn.

For rollback keep a compatible worker that enforces existing markers even after
the app outbox is empty. Never replace the app with a writer that ignores
withdrawals or permits new unprotected deletions. Use a compatible forward fix
if no such previous images exist. Preserve the [frame recovery requirements](trellis-frame.md)
and the recorded export protocol for all outstanding work.

### Restoring the source of an edit

The installed `stlhub-backup-script` ConfigMap supplies both scheduled and
pre-release backups. CD does **not** install script changes. Compare the
installed script with the `backup.sh` block in `k8s/backup.yaml`. Apply the
reviewed ConfigMap alone through the operator path. Preserve the live volume,
placement, registry and retention settings. Before relying on the change,
check that the CronJob and app mount the same data claim, that the staging and
archive volumes have space for the originals and retention, and that a new
archive passes an isolated restore. An old archive without `originals/` cannot
recreate those GLBs. Preserve the live data volume.

1. Verify the archive checksum. Extract into an empty, isolated directory
   without starting the app or its worker. Run SQLite integrity and foreign
   key checks. Review `reconcile.json` for missing or unstable files. A failed
   job before registration can lack an image. Review these entries individually.
2. Compare the snapshot rows to saved STLs, thumbnails and job images. Image
   choices live inside SQLite. Check the original GLB for each legacy
   `raw_available` row and each non-null `original_sha256`. Rehash the latter
   against SQLite. Legacy originals have no stored hash for comparison.
   A frame without a digest can be intentional. The script fails before
   rotation for missing required sources, empty or unstable copies, or a
   mismatched GLB digest. A stable copy alone cannot validate image content.
3. With network access to production disabled, verify an original-based edit
   and an STL-based edit on restored copies. Never start a restored worker or
   replay outstanding requests without reconciling the live provider and
   worker state. This archive excludes `/work`, including withdrawal markers.

### Edit saves and the backup inventory

A save reserves its destination in `mesh_saves` before writing the STL.
The child and committed receipt share a transaction. A replay checks the
owner, lineage and any required consent. The thumbnail can finish later.
During a release, wait for admissions to drain. Do not mix writers across
this change. An older writer may miss a completed save after a crash.

After installing the updated ConfigMap, compare the restored `app.db`
SHA-256 with `manifest.json` **before opening SQLite**. Obtain PVC, node
and image identity from the actual Job and release receipt. Earlier manifests
had static deployment values. Preserve the last verified archive outside
rotation until restore succeeds.

Check every registered STL and every committed edit receipt against the
restored files. The backup checks stability and any digests recorded by sealed
edits or engineering reviews. Legacy files may lack a digest. A pending
reservation can remain in a snapshot without a file. A fresh preview is
needed after restoration because temporary edits are excluded. Uncommitted
files in a running installation are cleaned up on a later preview after
expiry or on project deletion. Never treat a reservation as a saved version.
