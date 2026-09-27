# STL.Hub LaminarAuth origin cutover

`k8s/ingress.yaml` and `k8s/network-policy.yaml` are staged for LaminarAuth
TASK-050/051. Do not apply them until the LaminarAuth Access application,
tunnel route, validator and Gate 5 review are ready. Public DNS remains on its
current record until the protected route and policy have passed live checks.

The exact prior direct-route manifest is retained at
[`rollback/stlhub-direct-ingress-20260926.yaml`](rollback/stlhub-direct-ingress-20260926.yaml).
Before a cutover, compare it to all three live objects and refresh this snapshot
if any object has changed. The old manifest includes `stlhub-http`,
`stlhub-https` and `stlhub-https-redirect`; applying a new file alone does not
remove them.

During the cutover window, remove those three old objects, then install the
protected Ingress and the network policies. Use the `default` context and
`stlhub` namespace deliberately:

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
connect to the origin. Keep public DNS unchanged if any check fails.

The NetworkPolicy uses destination pod port 3000 for the web app (Service port
80), verified pod selectors for Traefik, Ollama, mesh and TRELLIS, and the
2026-09-26 node IP list for break-glass port-forward. Its public HTTPS rule
allows provider-returned image hosts without granting access to private IP
ranges. The backup pod has no in-pod network dependency; its NFS volume is
mounted by the node. Recheck node IPs, Service IPs, pod labels and the LAN
model DNS results immediately before applying. Any changed destination
requires a policy update and another review.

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
