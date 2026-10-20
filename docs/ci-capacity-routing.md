# Two local CI slots

App and mesh CI prefer two dedicated Standpunkt listeners, `stlhub-ci-0` and
`stlhub-ci-1`, using label `stlhub-ci-local`. Each StatefulSet pod has its own
32 GiB PVC and persistent registration. The existing `stlhub-standpunkt`
listener and its `stlhub-local` label remain reserved for CD. Production secrets,
CD workflow gates and serialization are unchanged. Lifecycle checks and Docker
release builds remain hosted because their toolchain is not on the listeners.
Opt-in live integration stays on the accepted local runner, only for manual main runs.

Dispatched CI workers default to limits of 6 CPUs and 10 GiB memory, with
scheduling requests unchanged at 1 CPU and 2 GiB. Listener resources and the
separate deployment runner are unchanged.

A trusted Laminarflow publisher updates repository variable
`CI_LOCAL_RUNNER_STATUS` every 30 seconds with integer fields:

```json
{"schema":1,"observed_at":1792454400,"capacity":2,"online":2,"busy":1,"idle":1}
```

The publisher must count only the two CI listeners, excluding the deployment
listener. It uses its existing GitHub authentication; no inventory credential is
passed to workflows. Missing, malformed, inconsistent, older-than-120-second or
more-than-15-second-future observations route to hosted. Both busy or unavailable
also route to hosted. Fork PRs remain hosted; manual local runs require main.
`STLHUB_LOCAL_CI_ENABLED=false` disables local routing.

The snapshot is only an initial hint. A hosted controller dispatches an internal
child of the same CI workflow and waits at most 120 seconds for local assignment.
If no local runner accepts it, the controller cancels that exact child and confirms
completion and absence of assignment before running the hosted checks. An assignment
racing cancellation, ambiguous API outcome, failed cleanup, accepted test failure,
or accepted execution timeout fails closed without a hosted retry.

The child validates its active same-repository parent and immutable source SHA on
a hosted runner before assigning a local listener. PR execution checks out the exact
recorded merge commit. Parent and child use separate concurrency groups. Only the
trusted controller has Actions write permission for its dispatch/cancel operations;
local test jobs retain contents-read permission.

## Installation

Build the reviewed runner entrypoint and publish a tested immutable image:

```sh
docker build -f k8s/runner/Dockerfile -t laminarflow:30500/stlhub/actions-runner:ci-two-slot k8s/runner
docker push laminarflow:30500/stlhub/actions-runner:ci-two-slot
```

The checked-in manifest pins the currently tested image in both the listener and
ownership init container. For a new build, obtain its pushed digest and render
both fields explicitly (the renderer rejects tags or an unexpected field count):

```sh
runner_image=$(docker image inspect laminarflow:30500/stlhub/actions-runner:ci-two-slot --format '{{index .RepoDigests 0}}')
python3 scripts/ci/render-runners.py --image "$runner_image" > /tmp/stlhub-ci-runners.yaml
kubectl apply --dry-run=server -f /tmp/stlhub-ci-runners.yaml
```

Apply that rendered `/tmp/stlhub-ci-runners.yaml`, not the unchanged source file,
after reviewing the new image. To reinstall the already tested image, use the
checked-in manifest directly; rebuilding is unnecessary.
Apply `k8s/runner/rbac.yaml` first, provision a short-lived repository registration
token as `ci-runner-registration`, then apply the rendered StatefulSet manifest.
Remove that Secret after both listeners register. Do not copy the old runner PVC.

Verify both registrations are online with distinct names and only the CI label,
verify two separate PVCs, then verify the capacity publisher. Run two simultaneous
trusted CI checks locally and verify a third selects hosted from a fresh busy
snapshot. Exercise stale/offline fallback and inspect artifacts and cleanup
receipts. No production deployment is required for this validation.

Offline check:

```sh
python3 -m unittest discover -s scripts/ci/tests -p 'test_route.py'
```

## Worker scheduling fallback

After a local listener accepts a job, the dispatcher waits up to 120 seconds
for worker readiness (plus bounded Kubernetes requests). Only a confirmed Pending
worker with `PodScheduled=False` and `reason=Unschedulable`, before source is sent,
qualifies for hosted retry. The dispatcher must confirm its own pod was deleted
before returning exit 75. The workflow then runs the normal hosted app/mesh checks.
Test failures, image pull errors, source transport errors, cancellation, failed
cleanup, and failed artifact upload remain failures and do not qualify for retry.
Opt-in live integration checks are not attempted after this infrastructure fallback.

GitHub assignment and Kubernetes worker scheduling now have separate bounded
checks. Local execution itself is monitored for at most 45 minutes after assignment;
expiration fails rather than hiding a hung test behind a hosted retry.
If requested live integration cannot run because assignment or worker scheduling
fails, the summary explicitly reports it unavailable; hosted app/mesh checks do not
validate cluster endpoints.

The capacity hold workflow is manual-only on `main`. Once merged, dispatch
`ci-capacity-acceptance.yml` from `main`; confirm two distinct runner names,
then trigger ordinary CI while both five-minute holds are active. It performs
no checkout and accepts no source inputs. PR labels cannot invoke the hold
workflow, because PR-provided workflow content is outside this test's trust boundary.
