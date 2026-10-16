# STL.Hub — workload handover

For whoever operates the laminarflow cluster. This states what the workload
**needs** and what has been **verified**; every operational decision — placement,
DNS, certificates, admission, scheduling order — is yours. Nothing here is a
procedure you are expected to follow.

Prepared 2026-09-17; model endpoints updated 2026-10-15. Manifests referenced are in `k8s/` in this repo.

## Live deployment status

Deployed to the laminarflow cluster on 2026-09-17:

- Both images are in `laminarflow:30500` and the manifests pin their registry
  digests.
- The app and mesh deployments are Ready on `pragmatic`. The `stlhub-data` PVC
  is Bound there with 20 GiB allocated.
- At initial deployment, `stl.wehden.com` was a DNS-only A record to
  `192.168.1.205`. On 2026-10-03 the [LaminarAuth cutover](laminarauth-cutover.md)
  replaced it with a proxied tunnel CNAME, the sole protected Traefik route and
  namespace default-deny policy. The prior Let's Encrypt certificate remains in
  `stlhub-tls` as rollback material through its 2026-12-17 expiry.
- The OpenRouter secret is present. A two-token authenticated request to
  `anthropic/claude-sonnet-5` returned HTTP 200.
- The deployed Qwen path produced an STL and PNG, then ran the vision review.
  The temporary smoke-test project was deleted afterward.
- `k8s/backup.yaml` runs a daily 02:30 America/Los_Angeles backup to the
  Standpunkt NFS destination. The first archive completed on 2026-09-17 and
  passed an independent SHA-256 check through the mounted backup volume.
- `k8s/monitoring.yaml` provides six healthy Prometheus rules for app, mesh,
  restart, data-volume, and backup availability. None was active after rollout.

TRELLIS reconstruction remains untested end to end.

---

## 1. What the workload is

Two containers in one namespace, `stlhub`:

| Component | Manifest | Image | Port | Role |
|---|---|---|---|---|
| `stlhub` | `k8s/app.yaml` | `stlhub/app:0.1.0` (998MB) | 3000 | Next.js web app; compiles OpenSCAD to STL |
| `stlhub-mesh` | `k8s/mesh.yaml` | `stlhub/mesh:0.1.0` (899MB) | 8000 | Drives TRELLIS image-to-3D; conditions meshes |

`k8s/ingress.yaml` and `k8s/network-policy.yaml` are live. Treat changes to
them as changes to the [LaminarAuth cutover](laminarauth-cutover.md) security
boundary and re-run its verification checks.

Both images were built on `stepwise`, pushed to the cluster registry, and pinned
by digest in the deployment manifests.

---

## 2. Requests

### Compute and memory

| Component | CPU req | CPU limit | Mem req | Mem limit | GPU |
|---|---|---|---|---|---|
| `stlhub` | 100m | 2 | 256Mi | 2Gi | none |
| `stlhub-mesh` | 500m | 4 | 4Gi | 12Gi | none |

Neither pod requests a GPU. The GPU work happens elsewhere — inference on the
Ollama endpoints, reconstruction on whichever node runs TRELLIS.

The mesh memory limit is deliberately **above** the 8GiB `RLIMIT_DATA` the service
applies to its own mesh-repair child process. The intent is that the child hits
its own ceiling and reports a refusal, rather than the kubelet OOM-killing the
service. If you lower the limit below ~9GiB that safety inverts.

### Storage

| Component | Kind | Size | Notes |
|---|---|---|---|
| `stlhub` | PVC `stlhub-data`, RWO, `local-path` | 20Gi | SQLite + every generation's `.scad`/`.stl`/`.png` |
| `stlhub-mesh` | `emptyDir` `/work` | 20Gi limit | Per-job scratch; service reaps finished jobs |
| both | `emptyDir` `/tmp`, and `/app/.next/cache` for the app | small | Required: both run `readOnlyRootFilesystem: true` |

The app's data is **not** reconstructable — it is the user's model history. The
mesh service's `/work` is entirely reconstructable and safe to lose on restart.

### Network

- `stlhub` needs to be reachable by its authorized users. The live ingress
  serves **`stl.wehden.com`** on Traefik `web` through LaminarAuth validation;
  Cloudflare terminates TLS. The previous direct HTTP/HTTPS ingress and redirect
  are retained in the [rollback manifest](rollback/stlhub-direct-ingress-20260926.yaml).
  Keep the existing `stlhub-tls` secret for that rollback path.
- `stlhub-mesh` is `ClusterIP` and should stay that way — **it has no
  authentication of its own.** It only needs to be reachable from `stlhub`.

### Secret

One optional secret, for the frontier-model path:

- name `stlhub-openrouter`, key `api-key`, consumed as `STL_HUB_KEY`
- referenced with `optional: true`, so **the pod starts and works without it**;
  the OpenRouter model choice simply reports unavailable

The value is an OpenRouter API key held by the user. It was deliberately not read
or materialised during this work, so it is not in any file here.

---

## 3. Hard constraints

These are properties of the workload, not preferences.

**`stlhub` must run exactly one replica, with a `Recreate` rollout.** Its state is
SQLite on a ReadWriteOnce volume, and the background job watcher is in-process.
Two replicas means two writers against one WAL and two watchers polling the same
jobs. The manifest sets `replicas: 1` and `strategy: Recreate` for this reason.

**`stlhub-mesh` must run exactly one replica, with a serial in-process queue.**
TRELLIS is a single GPU serving one replica, and it holds per-session state
between its `/image_to_3d` and `/extract_glb` calls. A second mesh replica would
not add throughput — the same single GPU is behind it — and concurrent sessions
risk reading each other's state. Horizontal scaling is not a tuning option here.

**Placement can move; the app's node cannot, once chosen.** `local-path` binds the
PVC to the disk of whichever node first schedules the app pod. Moving it later
orphans the data and requires a volume migration, not a manifest edit. The mesh
pod holds no volume and can be moved freely.

---

## 4. Cluster services consumed

| Service consumed | Address the workload uses | If unavailable |
|---|---|---|
| qwen text pool | `ollama-qwen-pool.ollama.svc:11434` (keyless) | Design chat fails with a 502; app stays up |
| Vision (GPU) | `ollama-eisbox.ollama.svc:11434` | Falls through to the next endpoint |
| Vision (CPU fallback) | `ollama-eisbox-cpu.ollama.svc:11434` | Inspection features silently skipped; renders unaffected |
| TRELLIS | `trellis2.trellis2.svc:7860` | Image-to-3D jobs fail; parametric path unaffected |
| Container registry | `laminarflow:30500` | Image pulls fail if a node has no cached copy (`imagePullPolicy: IfNotPresent`) |
| **Outbound HTTPS to `openrouter.ai`** | from the `stlhub` pod only | OpenRouter-backed requests fail; reference-image generation unavailable |

Local text calls use `qwen3.5:9b-q4_K_M` through the text pool. Vision calls use
`qwen3.5:27b-q4_K_M` through the dedicated GPU service, then the CPU service.
The three current text-pool members were checked for the selected model on
2026-10-15. From the app pod, both vision services returned HTTP 200 and structured
image descriptions; the GPU took about 2 seconds and the CPU about 42 seconds.

OpenRouter provides frontier text, reference-image generation, and Argon review.
The app also supports direct OpenAI calls. These require outbound HTTPS and their
configured credentials. A provider failure does not automatically switch the
request to the local model; users can explicitly select the cluster text model.

Two routing dependencies matter:

- **Vision uses Kubernetes service DNS.** It no longer depends on `.localdomain`
  forwarding or LAN vision ports. The app NetworkPolicy must allow port 11434
  to the `ollama` namespace's `localk8s.io/ollama-pool` labels `eisbox` and
  `eisbox-cpu`, plus the service IP rules recorded in the manifest.
- **Keep text and vision destinations separate.** Text uses pool members labelled
  `localk8s.io/ollama-pool-group=qwen`; the larger vision model belongs on the
  dedicated GPU/CPU services. `VLM_ENDPOINTS` configures that ordered failover
  list, and the code defaults match it.

The opt-in CI integration lane checks the text route and both vision routes for
model availability. It runs from a CI worker, so it does not verify the app's
NetworkPolicy or every text-pool member. After changing routing or policy, also
verify requests from the app pod.

All vision features are best-effort by design: a vision endpoint being down never
fails a render, it only leaves inspection fields empty.

---

## 5. Probe semantics

So that alerting reflects what is actually wrong:

- **`stlhub` → `GET /api/health`.** Checks only its own local dependencies
  (SQLite, the OpenSCAD binary) and returns 503 if either is broken. It
  deliberately does **not** probe the inference endpoints: a readiness probe that
  failed whenever a shared GPU was busy would restart this pod for someone else's
  problem. It also returns a config dump, useful for confirming what an instance
  is wired to.
- **`stlhub-mesh` → `GET /healthz`.** Returns `status: ok` **even when TRELLIS is
  unreachable**, reporting reachability as a separate field alongside queue depth.
  The service is genuinely up and can still accept and queue work. Treat
  `trellis_reachable: false` as information, not as this pod being unhealthy.
  Verified: the probe is a plain HTTP GET, and makes no outbound call to any
  external service.

---

## 6. Verified

Against the live cluster and in-container, 2026-09-17:

- Full generation inside the app container: qwen → OpenSCAD → STL + PNG rendered
  under Xvfb → vision review returned by `eisbox.localdomain:11434`, with files
  landing on the mounted volume.
- Both images build. Both containers run as uid 10001 with
  `readOnlyRootFilesystem: true` and the tmpfs mounts the manifests declare.
- `stlhub-mesh` serves `/healthz` under those same constraints, and degrades
  correctly with TRELLIS unreachable.
- All three manifests pass `kubectl apply --dry-run=server`, including the Traefik
  `Middleware` CRD.
- The live app reported healthy SQLite and OpenSCAD checks. The mesh service
  reported TRELLIS reachable, and every configured text and vision endpoint
  returned HTTP 200 from the app pod.
- The OpenRouter key completed an authenticated two-token request against
  `anthropic/claude-sonnet-5`.
- A deployed Qwen smoke test generated valid STL and PNG files and completed
  visual review. The reviewer rejected the output because Qwen added fillets to
  a requested plain cube, showing that the review path was evaluating content.
- Mesh repair ladder: verified on synthetic fixtures — inverted winding repaired
  without moving a vertex; a box missing a face returned watertight at exactly the
  correct volume; sub-threshold speckle bodies triaged out.
- App lint and build clean.

## 7. Not verified

Please treat these as open:

- **TRELLIS end-to-end.** Its API surface was read from `/gradio_api/info` and the
  client written against it, but **no reconstruction was ever run.** The
  image-to-3D path is code-complete and untested. This is the largest unknown.
- **Behaviour under real load.** Everything above is single-request.

---

## 8. Rollback surface

The workload is confined to the `stlhub` namespace, one retained backup PV,
one PrometheusRule in `monitoring`, one Cloudflare DNS record, and two images
in the registry.
Deleting the namespace also deletes the local-path PVC and its underlying data
because the provisioned volume uses the `Delete` reclaim policy. Preserve or
back up `/data` before any namespace rollback. The Standpunkt backup PV uses
the `Retain` policy. Its archives, the registry images, and the DNS record remain
until removed separately.

---

## Appendix: observations that may matter to you

Offered as evidence, not as requests.

**`laminar/topology.md` (observed 2026-09-07) had drifted from live state by
2026-09-17.** Its own header says it is evidence rather than configuration, so
this is expected rather than a fault — but two of the four differences change how
inference traffic should be routed, which is why they are recorded here:

| topology.md | Live 2026-09-17 |
|---|---|
| "All seven nodes" | Nine nodes; `prancingdonkey` and `pragmatic` had joined |
| `backdraft-amd` "is not live", "has not been created" | Running 9d, and a **Ready member of the qwen pool** |
| `:30813` = backdraft NVIDIA Ollama | Did not answer |
| `:30811` alias has "no Ready backend" | Answered 200, selecting the backdraft pod |

The second row is the one that matters: because that AMD member is in the pool and
carries only `qwen2.5:7b`, vision traffic through the pool fails intermittently.
That is the measurement in §4.

**Model inventory is per-node, not uniform.** Model stores are per-node PVCs shared
by the GPU and CPU deployments on the same node, so those two endpoints see the
same models. Counted 2026-09-17: laminarflow 17 models, eisbox 9, backdraft AMD 1.
`qwen2.5:7b` was the only model present on all four pool members.

Fuller detail, including the endpoint tables and the per-node model map, is in
[`cluster-integration.md`](cluster-integration.md) alongside this file.
