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

Replace `REPLACE_WITH_TESTED_DIGEST` in `k8s/runner/ci-runners.yaml` with an image
reference using `@sha256:...` before applying it. The template deliberately does
not reuse an old image lacking the parameterized registration name/labels.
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
