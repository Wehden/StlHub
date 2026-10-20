# STL.Hub

Design 3D-printable parts by chatting, store them, and see every model in one gallery.

STL.Hub is a self-hosted Next.js app on the laminarflow K3s cluster. By default,
an image model draws a reference from your description and TRELLIS reconstructs
it into a mesh STL. Select **Parametric** explicitly to have a text model write
an [OpenSCAD](https://openscad.org/) script that the app compiles into an STL.
Every model has its own conversation and saved versions.

New users: see the [getting-started guide](docs/getting-started.md). Operators preparing welcome messages can use the [welcome packet content](docs/welcome-packet-content.md).

Vision models inspect the render and critique printability. Image reconstruction
does not establish exact dimensions or mechanical function.

Optional post-generation [engineering review](docs/engineering-review.md) uses Gemini 4 Argon to assess the selected version against its brief, without changing geometry.

Automatic [CD](docs/cd.md) deploys successful CI builds from `main` only.

## Models it uses

| Role | Model | Where |
|---|---|---|
| Chat / parametric (preferred) | any OpenRouter slug, default `anthropic/claude-sonnet-5` | OpenRouter, needs a key |
| Chat / parametric (local option) | `qwen2.5:7b` | laminarflow qwen pool, keyless in-cluster |
| Reference images | `google/gemini-3-pro-image` | OpenRouter, needs a key |
| Vision | `qwen2.5vl:7b` | eisbox GPU, with two CPU fallbacks |
| Image → 3D | TRELLIS | thorzero, via the mesh service |

The text-model selector controls chat and explicit parametric builds. Image-based
builds use the separate image-model selector. Model selection and method selection
are independent; a provider failure never silently changes the build method.

Vision deliberately does **not** use the qwen pool: one pool member carries only
`qwen2.5:7b`, so vision through it 404s about one call in four. See
[`docs/cluster-integration.md`](docs/cluster-integration.md).

## What the vision model does

1. **Visual QA of every render.** Two stages, and the split matters. The VLM first
   describes the render *without being told what was requested*; then an
   image-blind text model judges that description against the request. Measured
   2026-09-17: shown a plain cube and told the request was "a 30mm cube with a
   10mm hole through the middle", the single-stage version answered "matches" and
   volunteered that "the hole is visible and appears to be correctly positioned"
   — a hole that was not in the image. Split in two, the same render is correctly
   rejected with "there should be a 10mm hole through the middle, but no opening
   was seen". A mismatch feeds into the next design turn exactly like a compile
   error does.
2. **Gallery captions and tags**, which is what makes the gallery searchable —
   a thumbnail is not text.
3. **Image-to-part.** Attach a photo or sketch and the VLM reads it into a
   geometric brief for the design model. If it judges the shape organic rather
   than parametric, the request goes to TRELLIS instead.
4. **Printability critique** — visible overhangs, bridges, thin walls, footprint,
   and a recommended bed orientation.

All of it is best-effort: a vision endpoint being down never fails a render, it
just leaves the inspection fields empty.

## Requirements

- [Node.js](https://nodejs.org/) 20.9+ (Next.js 16 minimum)
- [OpenSCAD](https://openscad.org/) CLI on `PATH`
- Reachable qwen and vision endpoints (both are on the cluster)
- Optional: an OpenRouter key, and the [mesh service](mesh/README.md) for image→3D

## Local setup

```bash
npm install
cp .env.local.example .env.local
# edit .env.local — the defaults target the cluster over the LAN
npm run dev
```

Open http://localhost:3000. `GET /api/health` reports what this instance is wired
to and which model choices are actually available.

> `npm` 12 blocks dependency install scripts by default. The allowlist this
> project needs is committed in `package.json` under `allowScripts`, so a fresh
> `npm install` works without intervention.

## A model is a group of versions

One **brief** — what you asked for — and as many **versions** as you like. Every
version is an attempt at the same brief, so you can build it by more than one
method and compare the results in the same place. Open a model and use **Try
another method** to run the same brief a different way.

The brief stays current. Each refinement you make in the chat that produces a new
version is appended to it, so trying another method rebuilds the design as it
stands now — hole and all — not as it was first described, and the visual check
judges each render against the whole brief rather than the last message alone.

## Build methods

Method is the primary choice, because it decides what you end up holding, how
long it takes, and whether a design model is involved at all. Which model to use
is a detail inside that.

**Image → 3D (default)** uses the generated-image pipeline below. Its API value
remains `auto` for compatibility; it no longer classifies a brief into methods.
Select **Parametric** when you want an editable SCAD design. Image methods are
unavailable when their required services are missing.

| Method | How it works | You get | Speed | Best for |
|---|---|---|---|---|
| **Parametric** | A model writes OpenSCAD, the app compiles it | STL **plus the script** — editable, re-runnable | Seconds | Geometric parts: brackets, clips, spacers, enclosures |
| **Generated image → 3D** | An image model draws a clean reference, TRELLIS rebuilds it | Mesh STL, no script | Minutes, queued on one shared GPU | Organic, sculptural, or freeform shapes |
| **Your image → 3D** | You attach a photo or sketch; it is read, then rebuilt | Mesh STL, no script | Minutes, queued | Recreating something you can photograph |

Both reconstruction methods keep the reference image they were built from and
serve it at `/api/jobs/<id>/reference` — when a reconstruction comes out wrong it
is usually the reference that was wrong, and that is only visible if you can look
at it.

## What happens to every version

- **Generated and rendered**: an STL and a preview. Parametric builds compile
  OpenSCAD; a compile error is fed back on your next message.
- **Visually checked** — see below; a mismatch is fed back like a compile error.
- **Captioned and tagged**, which is what makes the model zoo searchable.
- **Critiqued for printing** — visible overhangs, thin walls, footprint, and a
  suggested bed orientation.
- **Reconstructions are also conditioned** — split into bodies, re-oriented,
  repaired and checked watertight, with a report of what changed.

## How it works

- **Gallery** (`/`) — every model, its latest render, its caption and tags, with search.
- **Model page** (`/project/[id]`) — chat on the right, a live 3D viewer on the
  left, and the inspection panel (visual check + printability) below it.
- Each chat turn that produces valid OpenSCAD becomes a new **generation**: the
  `.scad` source, the compiled `.stl`, and a `.png` thumbnail, tracked in SQLite.
- If the OpenSCAD fails to compile, the error is shown and fed back to the model
  on the next message. If it compiles but the visual check rejects it, that
  finding is fed back the same way.
- Attaching an image starts a **job** on the TRELLIS path by default. Only an
  explicit parametric choice uses SCAD. Jobs are polled while reconstruction runs
  on the shared GPU.

## Data

Everything is stored under `STORAGE_ROOT` (`./storage` locally, a PVC at `/data`
in the cluster):

- `app.db` — SQLite (projects, messages, generations, jobs)
- `scad/`, `stl/`, `thumbnails/`, `references/` — per-version files

Nothing is synced anywhere else; back this directory up if you want to keep your
models.

## Deployment

```bash
# Build and push both images to the cluster registry
docker build -t laminarflow:30500/stlhub/app:0.1.0 .
docker push laminarflow:30500/stlhub/app:0.1.0
docker build -t laminarflow:30500/stlhub/mesh:0.1.0 mesh/
docker push laminarflow:30500/stlhub/mesh:0.1.0

# Optional: the OpenRouter key. Without it the app runs cluster-only.
kubectl -n stlhub create secret generic stlhub-openrouter \
  --from-literal=api-key="$STL_HUB_KEY"

# Optional: a login for the whole app (HTTP Basic). See "Access control" below.
kubectl -n stlhub create secret generic stlhub-auth \
  --from-literal=user=<name> --from-literal=password=<password>

kubectl apply -f k8s/app.yaml
kubectl apply -f k8s/mesh.yaml
kubectl apply -f k8s/backup.yaml
kubectl apply -f k8s/monitoring.yaml
```

The protected Ingress and NetworkPolicy are live through the separate
[LaminarAuth cutover](docs/laminarauth-cutover.md). The old `stlhub-http` and
`stlhub-https` Ingresses and `stlhub-https-redirect` Middleware must remain
absent; applying `k8s/ingress.yaml` without removing them would restore direct
routes that bypass validation. Retain the existing `stlhub-tls` Secret for
rollback.

The app runs one replica on `pragmatic` with a `Recreate` rollout — state is
SQLite on a ReadWriteOnce volume and the job watcher is in-process, so a second
replica would mean two writers on one WAL. The mesh service runs one replica on
`pragmatic`; see [`mesh/README.md`](mesh/README.md) for why it must stay
single.

Served at `https://stl.wehden.com/`.

### Access control

STL.Hub has no user accounts. Before the LaminarAuth cutover,
`stl.wehden.com` resolved to a private address and anyone with LAN or cluster
access could list and delete models or spend the server's model-provider credit.
Cloudflare Access and the protected Traefik Ingress now gate the public route,
while the namespace NetworkPolicy restricts direct origin access. The current
deployment has no `stlhub-auth` Secret, and the cutover did not add Basic Auth.

Creating the secret (above) and restarting the deployment puts every page and API
route behind an HTTP Basic login (`src/proxy.ts`, `src/lib/auth.ts`). It is
enforced in the app rather than at the ingress so that in-cluster callers of the
Service are covered as well. `/api/health` stays open for the kubelet's probes but
answers anonymous callers with health only, not the configuration dump. Setting
only one of the two values fails closed with a 503. Source-IP allowlisting is not
an alternative on this cluster: klipper's service load balancer masquerades
client addresses.

`next.config.ts` raises `experimental.proxyClientMaxBodySize` to 20MB because of
that proxy: with one present, Next buffers request bodies and silently truncates
them at 10MB by default, below the 16MB image upload limit.

### Admin

`/admin` (and `/api/admin/*`) is gated by `ADMIN_IDENTITIES`, a fixed
comma-separated allowlist — there is no users table or role column to extend
instead. It shows every account's usage (model/build counts, last activity),
a cross-account activity feed, and a rollup of recent failures meant to answer
"what's worth fixing" (most common error messages, success rate, build method
split). An admin can delete another account's models and files entirely; this
cannot revoke their ability to sign in, since that is decided upstream by
Cloudflare Access/LaminarAuth, not by this app.

Kubernetes reads `ADMIN_IDENTITIES` from the `identities` key in the
`stlhub-admin` Secret. Provision it before deploying this change:

```sh
kubectl -n stlhub create secret generic stlhub-admin \
  --from-literal=identities='henrik@wehden.com,karl@wehden.com' \
  --dry-run=client -o yaml | kubectl apply -f -
```

A missing Secret or empty allowlist denies all admin access without preventing
ordinary users from using the workspace. Allowlist changes require an app rollout.
Request failures, mesh job failures, and saved-version failures are shown separately:
a request can succeed by queueing a job before any model exists. Active users and
last activity include project updates, requests, jobs, and generated versions.
Account deletion awaits file cleanup; failures retain the project row so deletion
can be retried, and the dashboard reloads the remaining account data.

### Backups

The data volume is backed up daily at 02:30 America/Los_Angeles to the
Standpunkt NFS destination. Each archive contains a consistent SQLite backup,
generated model files, a manifest, and a SHA-256 checksum. The backup PV uses
the `Retain` reclaim policy. The newest 14 archives are kept (`BACKUP_KEEP`);
older ones are pruned only after that night's archive has been written and its
checksum verified, so a run of failing backups never deletes the good ones.

### Design model selection

New projects offer **Select best available**, backed by the account-eligible OpenRouter vision catalogue and an explicit ordered preference policy. Exact models can also be selected on the project page. Responses and versions retain the exact model used. See [model selection](docs/model-selection.md) for policy/price caps, cache and outage behavior, migration/rollback notes, and mocked tests. This does not change image generation or the separate visual review service.

### Local CI

Run `npm run ci:local -- --install` once in an isolated checkout, then
`npm run ci:local` for repeat checks or `npm run ci:quick` for feedback without
a production build. Logs, timing receipts and mesh coverage land in `.ci/`.
See [local CI](docs/local-ci.md) for prerequisites, explicit webpack execution,
coverage boundaries and the existing CFD-style Standpunkt dispatcher.
