# Two local CI slots

App and mesh CI prefer two dedicated Standpunkt listeners, `stlhub-ci-0` and
`stlhub-ci-1`, using label `stlhub-ci-local`. Each StatefulSet pod has its own
32 GiB PVC and persistent registration. The existing `stlhub-standpunkt`
listener and its `stlhub-local` label remain reserved for CD. Production secrets,
CD workflow gates and serialization are unchanged. Lifecycle checks and Docker
release builds remain hosted because their toolchain is not on the listeners.
The opt-in live integration lane remains local only.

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

This is snapshot-based, best-effort routing: simultaneous runs can observe the
same idle slot before GitHub assigns it and briefly queue locally. A reservation
broker would be required for a strict no-queue guarantee. Workflow cancellation
and the existing dispatched-pod cleanup remain in place.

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

This bounds Kubernetes worker scheduling, not GitHub's runner-assignment queue.
The snapshot race described above can still queue a listener job; a separate
reservation/watchdog design would be required to bound that queue.
