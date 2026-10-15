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

This initial CD updates images only. Manifest changes (RBAC, ingress, PVCs,
secrets, resource settings, backup definitions) still require an operator to
apply them deliberately. No paid inference requests are part of CD validation.

The scoped service-account credential is stored only in the Kubernetes token
Secret and the production GitHub environment, not Git, artifacts or logs. Rotate
it by replacing `stlhub/release-token`, updating the environment secret, verifying
a release, and removing the superseded token. The runner writes its kubeconfig
to a private temporary directory for the deployment step and removes it afterward.

## Validation

`python3 -m unittest discover -s scripts/cd/tests -v` tests branch/event gates,
stale commits, image provenance inputs, backup ordering/failure, rollout failure,
and publisher name collisions. The normal CI app checks run these tests.
A registry-publishing canary uses CI's existing dispatcher permissions and does
not change deployment images.
