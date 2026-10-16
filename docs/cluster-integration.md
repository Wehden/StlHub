# STL.Hub on the laminarflow cluster

## Current local model routes (2026-10-15)

STL Hub uses `qwen3.5:9b-q4_K_M` at `http://ollama-qwen-pool.ollama.svc:11434/v1`
for local text calls. The model is installed on all three current pool members.
Vision uses `qwen3.5:27b-q4_K_M` with ordered failover:
`http://ollama-eisbox.ollama.svc:11434`, then `http://ollama-eisbox-cpu.ollama.svc:11434`.
The network policy permits the pool label and the dedicated vision pod labels on port 11434.

Outside the cluster, text gateways are `http://laminarflow:11435/v1`,
`http://polecat:11435/v1`, or `https://ollama.wehden.com/v1`, with a bearer key.
SigLIP is available at `http://siglip-embed-nodeport.ray.svc:8000/embed` but STL Hub
currently has no SigLIP caller. Validation metrics at `https://ollama-prober.wehden.com/metrics`
are bearer protected and are not a model inference endpoint.

The September inventory below is historical; its model names, member counts,
and LAN vision routes do not describe the current deployment.


Verified live 2026-09-17 from `stepwise` (192.168.1.23), a LAN workstation with
kubectl access — not a cluster node.

> Like `~/projects/laminar/topology.md`, this file is **evidence, not configuration**.
> Re-verify before operating. That file's 2026-09-07 snapshot was already stale on
> several points when this was written (see [Divergences](#divergences-from-topologymd)).

## Cluster

K3s `v1.36.3+k3s1`, containerd `2.3.2-k3s2`, control plane `laminarflow`
(192.168.1.205:6443). Nine nodes, all `Ready`:

| Node | LAN IP | Accelerator | Notes |
|---|---:|---|---|
| laminarflow | .205 | RTX 5060 Ti 16GB | control plane, registry, Ollama |
| eisbox | .198 | V100 16GB + V100 32GB | Ollama + **canonical vision** |
| backdraft | .102 | RTX 3060 12GB + RX 6600 8GB | hybrid; AMD ROCm Ollama live |
| thorzero | .207 | Jetson AGX Thor (arm64) | fenced: TRELLIS / robotics |
| polecat | .112 | — | CPU worker, gateway replica |
| puckfair | .58 | — | CPU worker |
| standpunkt | .186 | — | CPU-only (stale AMD labels remain) |
| prancingdonkey | .137 | — | CPU worker, 64GB RAM / 8 cpu |
| pragmatic | .94 | — | CPU worker, 16 cpu — **STL.Hub target** |

## Inference endpoints

### Text — the qwen pool

Round-robin over 4 members selected by pod label
`localk8s.io/ollama-pool-group=qwen`; membership survives hardware moves.

| Door | Address | Auth |
|---|---|---|
| in-cluster | `ollama-qwen-pool.ollama.svc.cluster.local:11434` | **keyless** |
| LAN / external | `192.168.1.205:11435`, `192.168.1.112:11435` | `Authorization: Bearer <key>` |
| public | `https://ollama.wehden.com` (cloudflared tunnel) | same bearer key |

The gateway is nginx with no upstream keepalive, deliberately, so kube-proxy
round-robins *requests* rather than connections. Key lives only in Secret
`ollama/ollama-qwen-gateway-key`, created out of band.

**The pool serves exactly one model: `qwen2.5:7b`.** Verified keyless in-cluster
against `/v1/chat/completions` (the OpenAI-compatible path `src/lib/llm.ts` uses).

### Vision — never the pool

The pool is **not** safe for VLMs. Its AMD member (`ollama-backdraft-amd-0`,
`ollama/ollama:0.19.0-rocm`, RX 6600 8GB, `OLLAMA_MAX_LOADED_MODELS=1`) holds
only `qwen2.5:7b`. Measured 2026-09-17: 8 `qwen2.5vl:7b` requests through the
gateway returned **7×200 and 1×404** `model 'qwen2.5vl:7b' not found`.

Use the cluster's established vision convention instead — an ordered failover
list, GPU first, matching `~/projects/Filament.organize/k8s/app.yaml` and the
`functional-prober` registry in `laminar/k8s/managed/functional-prober.yaml`:

```
VLM_MODEL=qwen2.5vl:7b
VLM_ENDPOINTS=http://eisbox.localdomain:11434,http://eisbox.localdomain:11435,http://laminarflow.localdomain:11436
```

| Endpoint | Role | Verified 2026-09-17 |
|---|---|---|
| `eisbox.localdomain:11434` | GPU vision (32GB V100) | `qwen2.5vl:7b` resident, 15.05GB VRAM, alongside `qwen2.5:7b` at 7.27GB |
| `eisbox.localdomain:11435` | CPU vision fallback | `qwen2.5vl:7b` resident, `size_vram=0` |
| `laminarflow.localdomain:11436` | CPU vision fallback | reachable, model present |

The CPU endpoints are pinned to the *vision* model on purpose: their reason to
exist is keeping vision serving when a GPU vision endpoint dies, so probing them
with a text model would report healthy while vision was broken.

Vision confirmed working end to end: a 224×224 PNG of a dark square posted to
`/api/chat` on `eisbox:11434` returned "The image shows a a square." (~250ms warm).

### Per-node model inventory

Model stores are per-node PVCs (`ollama-host-disk`, 200Gi, RWO), shared by the
GPU and CPU deployments on the same node — so the GPU and CPU endpoints on a
node see the same models.

| Node store | Models | VLMs present |
|---|---:|---|
| laminarflow (`:11434`, `:11436`) | 17 | `qwen2.5vl:7b/3b/latest`, `llama3.2-vision`, `moondream` |
| eisbox (`:11434`, `:11435`, `:30814`) | 9 | `qwen2.5vl:7b/3b` |
| backdraft AMD (`:30811`) | 1 | **none** |

Laminarflow also carries `gpt-oss:20B`, `glm-4.7-flash` (29.9B), `qwen3.5`,
`llama3.1:8B`, `gemma3:4b`, `qwen2.5:14b`; eisbox adds `deepseek-r1:7b`,
`mistral:7b`, `phi4-mini`, `qwen2.5-coder:3b`, `gemma2:2b`.

### Other services

| Service | Address | Notes |
|---|---|---|
| TRELLIS (image→3D) | `trellis2.trellis2.svc:7860` | Gradio, thorzero, arm64, **1 GPU / 1 replica** |
| SigLIP embeddings | `<node>:30820/embed` | `siglip-so400m-patch14-384`, 1152-dim |
| Registry | `laminarflow:30500` | plain HTTP NodePort |
| Grafana / Headlamp / Prometheus | `monitoring`, `k3s-dashboard` ns | traefik ingress |

`trellis.localdomain` does **not** resolve from `stepwise`; reach TRELLIS via
port-forward or the traefik host rules (`trellis`, `trellis.thorzero`,
`thorzero/trellis`).

## TRELLIS API surface

Gradio named endpoints, enumerated from `/gradio_api/info`:

| Endpoint | Inputs | Output |
|---|---|---|
| `/start_session` | — | — |
| `/preprocess_image_1` | `image` | cleaned image prompt |
| `/get_seed` | `randomize_seed`, `seed` | seed |
| `/image_to_3d` | `image`, `seed`, `resolution` (512/1024/1536), 12 sampling params | 3D asset preview |
| `/extract_glb` | `decimation_target` (500000), `texture_size` (2048) | **GLB** filepath |

Call order: `start_session → preprocess_image_1 → image_to_3d → extract_glb`.

Two consequences for STL.Hub:

1. **Output is GLB, not STL**, and textured. A print path needs GLB→STL.
2. **One GPU, one replica**, and generation is slow. Image→3D must be a queued
   background job with progress, never a synchronous request handler.

*Not yet verified:* an actual end-to-end generation run. Only the API surface
was read.

## Mesh repair — reuse, do not reimplement

TRELLIS output is not printable as it arrives. `~/projects/CFDPlayground/app/condition/`
is an 8,610-line conditioning system already measured **against real TRELLIS2
hulls**, and it should be reused rather than rewritten in TypeScript.

Its measured finding: the defect is non-manifold *structure*, not holes — both
real TRELLIS2 hulls arrive with 81 edges shared by four faces and 0–3 open
edges, so hole-filling has nothing to close. The repair ladder runs **per body**,
in order: `orient` → `cap_open_hull_surface` → `pymeshfix` → (`manifold3d.Merge`,
refused on evidence) → meshsrv `repair_nonmanifold` + `close_holes` →
ManifoldPlus octree depth 8/9. Three acceptance rules gate every rung: one body
out for one body in, volume survives (good rungs land within 0.5%), and the skin
is no worse than the rung found it.

Stack: `trimesh==5.0.0` (exact pin, deliberate), `manifold3d>=3.5.2` (Apache-2.0,
links in-process), `pymeshfix>=0.17`, `scipy>=1.11`, `rtree>=1.4`.

**License wall.** STL.Hub is MIT, and CFDPlayground's REQ-POL-001 keeps MIT-clean
product code away from GPL mesh tools (pymeshlab, ManifoldPlus), invoking them
only as separate processes or containers — the `tools/meshsrv` sidecar speaks
newline-delimited JSON over pipes and is imported by nothing. STL.Hub inherits
that discipline rather than re-litigating it: any GPL rung stays behind a process
or service boundary.

Because this stack is Python and the ladder is process-isolated, the integration
shape is a **separate conditioning service/worker in the cluster** that STL.Hub
calls — not an in-app library.

## Divergences from topology.md

`laminar/topology.md` (observed 2026-09-07) vs live 2026-09-17:

| topology.md says | Live |
|---|---|
| "All seven nodes" | **Nine** — `prancingdonkey` (+10d), `pragmatic` (+2d20h) |
| `backdraft-amd` "is not live", "has not been created" | `ollama-backdraft-amd-0` Running 9d, **Ready member of the qwen pool** |
| `:30813` = backdraft NVIDIA Ollama | No longer answers |
| `:30811` alias has "no Ready backend" | Answers 200; now selects the backdraft AMD pod |

The AMD ROCm inference that topology.md leaves to "H8/H9 must prove" is live and
serving pool traffic. That is also precisely why vision must bypass the pool.

## Verified during integration (2026-09-17)

Things that only showed up once the code ran against the real cluster:

- **Ollama structured outputs work.** Passing a JSON schema as `format` to
  `/api/chat` on `eisbox:11434` returns schema-valid JSON in ~1.1s warm. All the
  VLM roles rely on this rather than parsing prose.
- **A 7B VLM will confirm what you tell it to expect.** Shown a plain cube and
  told the request was "a 30mm cube with a 10mm hole through the middle",
  `qwen2.5vl:7b` answered `matches: true` and described a hole that was not in the
  image. Unprimed, it still invented a "rectangular cutout" and "fillets" on that
  cube. Visual QA is therefore split in two: the VLM describes the render blind to
  the request, and an image-blind text model judges the description. Same inputs,
  the split version correctly rejects it.
- **Don't hand a VLM a defect checklist.** Asked to "look for overhangs,
  unsupported bridges, thin walls, sharp corners…", it returned the checklist back
  as five findings — including "thin walls and fragile spikes" — on a plain cube.
  The prompt now requires each finding to name where on the object it was seen.
- **`.localdomain` resolves inside pods**, and all three vision endpoints answer
  200 from in-cluster. The cluster's own prober uses bare hostnames
  (`http://eisbox:11434`); both forms work.
- **qwen2.5:7b writes plausible-but-wrong OpenSCAD.** Asked for a cube with a
  through-hole it emitted `difference()` with a single child — which does nothing
  — and a separate top-level `cube(30)`. The frontier (OpenRouter) path exists for
  work where the geometry has to be right.
- **`trimesh.split()` needs networkx.** It calls `fill_holes()` internally, so
  without networkx, splitting any mesh with open edges raises
  `ModuleNotFoundError` — and open edges are exactly the TRELLIS case.
- **The volume-drift guard must not apply to open meshes.** trimesh integrates
  volume by divergence, meaningful only on a closed surface: a 20mm box missing
  one face reports 3/4 of its true volume, so closing the hole "moves" volume by
  33% and a naive guard refuses the repair it was asked to make.

## App-side constraints

- **Storage.** `src/lib/storage.ts` hardcodes `process.cwd()/storage`, and
  `better-sqlite3` needs a real filesystem. Needs an env override to a PVC mount,
  one replica, `strategy: Recreate`, RWO — the `local-path` default StorageClass
  is `WaitForFirstConsumer`, so the pod pins to a node's disk.
- **OpenSCAD.** `src/lib/openscad.ts` shells out to `openscad` for both STL and
  PNG. The image must carry the CLI; PNG rendering needs a display, so headless
  needs xvfb or an equivalent. Local reference version is 2021.01.
- **The Claude path cannot containerize.** `src/lib/claude.ts` spawns the
  `claude` CLI with `--output-format json`. There is no CLI and no login in the
  pod. Per decision: keep both paths, degrade gracefully — Ollama in-cluster,
  frontier models via API key (OpenRouter is acceptable), and the choice shown
  unavailable when no key is set.
- **Default base URL.** `llm.ts` defaults to `https://ollama.wehden.com/v1`,
  which leaves the LAN and re-enters through Cloudflare. In-cluster it should
  default to the keyless pool ClusterIP and skip the bearer key entirely.
- **Next.js 16.3.5.** Turbopack is the default for `next dev` and `next build`.
  Read `node_modules/next/dist/docs/` before writing app code, per `AGENTS.md`.
  `better-sqlite3` is already in `serverExternalPackages`.
