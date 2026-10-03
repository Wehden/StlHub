# STL.Hub LaminarAuth origin cutover

`k8s/ingress.yaml` and `k8s/network-policy.yaml` are the live LaminarAuth
TASK-050/051 configuration. The production cutover completed on 2026-10-03
after the Access application, tunnel route, validator and policy checks passed.
Public DNS is now a proxied CNAME to
`4a575ba4-11df-4f6a-b2ac-64e66c1303c8.cfargotunnel.com`; the prior DNS-only A
record `192.168.1.205` is retained only as rollback evidence.

The exact prior direct-route manifest is retained at
[`rollback/stlhub-direct-ingress-20260926.yaml`](rollback/stlhub-direct-ingress-20260926.yaml).
Before a rollback rehearsal, compare it to the recorded pre-cutover objects and
verify its immutable source reference. The old manifest includes `stlhub-http`,
`stlhub-https` and `stlhub-https-redirect`; applying a new file alone does not
remove them.

The executed cutover removed those three old objects, then installed the
protected Ingress and network policies. The reproducible sequence uses the
`default` context and `stlhub` namespace deliberately:

```sh
kubectl --context default delete -f docs/rollback/stlhub-direct-ingress-20260926.yaml
kubectl --context default apply -f k8s/ingress.yaml
kubectl --context default apply -f k8s/network-policy.yaml
```

Check all Ingresses and Traefik routes for `stl.wehden.com` across entrypoints.
Only `stlhub-protected` on `web` may remain. An unsigned direct request must
be denied; an allowed LaminarAuth assertion must reach the app with
`X-Laminarauth-Identity`. Check normal app calls to Ollama, each LAN VLM,
OpenAI/OpenRouter, image retrieval, and the app-to-mesh-to-TRELLIS path.
Run a backup job or verify its next scheduled run. Confirm a port-forward from
a node still reaches `svc/stlhub:80`, while an unrelated namespace cannot
connect to the origin. These checks passed before the audited DNS command and
were repeated against the final live state after DNS changed.

The NetworkPolicy uses destination pod port 3000 for the web app (Service port
80) and verified pod selectors for Traefik, Ollama, mesh and TRELLIS. Kubernetes
Service port-forwarding remains the break-glass path and adds no standing node
or LAN ingress rule. Its public HTTPS rule allows provider-returned image hosts
without granting access to private IP ranges. The backup pod has no in-pod
network dependency; its NFS volume is mounted by the node. Recheck Service IPs,
pod labels and the LAN model DNS results immediately before applying. Any
changed destination requires a policy update and another review.

If the protected route or policy fails, restore the LAN path before changing
DNS:

```sh
kubectl --context default delete -f k8s/network-policy.yaml
kubectl --context default delete -f k8s/ingress.yaml
kubectl --context default apply -f docs/rollback/stlhub-direct-ingress-20260926.yaml
```

Confirm both prior Ingresses and the redirect Middleware are restored and the
original LAN HTTP/HTTPS behavior works. If DNS has already been cut over, use
the LaminarAuth TASK-054 rollback procedure to restore the recorded exact DNS
record as well.
