# stlhub-mesh

TRELLIS image-to-3D, plus the mesh conditioning that makes the result printable.

This is a separate service from the STL.Hub app for three reasons, none of them
stylistic:

1. **TRELLIS is a single GPU.** It runs on `thorzero` (Jetson AGX Thor, arm64) as
   one replica, a reconstruction takes minutes, and it holds per-session state
   between `/image_to_3d` and `/extract_glb`. Jobs must be queued and run strictly
   one at a time.
2. **The repair stack is Python.** `trimesh`, `pymeshfix`, `manifold3d` — none of
   which the Next.js app can call.
3. **Licence isolation.** STL.Hub is MIT. MeshFix is GPL, so it is invoked only as
   a child process (`app/mend_child.py`), which nothing in `app/` imports. This
   follows CFDPlayground's REQ-POL-001: GPL mesh tools cross a process boundary,
   never a link boundary.

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/healthz` | Liveness, TRELLIS reachability, queue depth |
| `POST` | `/jobs` | multipart `image` + `seed`, `resolution`, `decimation_target`, `target_max_mm` → job id |
| `GET` | `/jobs/{id}` | status, stage, progress, error, conditioning report |
| `GET` | `/jobs/{id}/stl` | the conditioned STL (only once `status == "done"`) |

`/healthz` stays `ok` when TRELLIS is unreachable: the service is up and can still
queue work, and a readiness probe that failed whenever a shared Jetson was busy
would restart this pod for someone else's problem.

## Pipeline

```
/start_session → /preprocess_image_1 → /image_to_3d → /extract_glb   (TRELLIS, GLB out)
  → load + flatten scene → split into significant bodies
  → per body: orient → pymeshfix (graded)
  → join → scale to target_max_mm → export STL
```

TRELLIS output is normalised and carries no real-world scale, so an unscaled
export is about 1mm across. `target_max_mm` (default 60) scales the longest
dimension uniformly, and the factor is in the report.

## The repair ladder

Modelled on `~/projects/CFDPlayground/app/condition`, which is measured against
real TRELLIS2 hulls. Findings that shape this module:

- The defect is non-manifold **structure**, not holes. Real TRELLIS2 hulls arrive
  with 81 edges shared by four faces and 0–3 open edges — a hole filler has
  nothing to close.
- Repair runs **per body, before any join**. A defect belongs to one body, and
  repairing several as one hides which was broken.
- `orient` fixes inward-facing bodies **without moving a vertex**, where
  reconstruction "fixes" an 11,820-face appendage by resampling it to 219,040.
- Every rung is **graded, not trusted**.

Acceptance rules, verified 2026-09-17 on synthetic fixtures:

- **One body out for one body in.** A rung returning a different body count has
  not repaired the body.
- **Volume survives — but only where volume means anything.** trimesh integrates
  volume by divergence, which is meaningful only on a closed surface. A 20mm box
  with one face removed reports 3/4 of its true volume, so closing that hole
  correctly moves "volume" by 33%. The 0.5% tolerance therefore applies **only
  when the input body was already watertight**; for an open input the change is
  reported, not judged.
- **Still open means the rung failed.** A mend that leaves a body non-watertight
  is reported as `failed`, not `applied`.

Rungs not vendored here: pymeshlab's `repair_nonmanifold` + `close_holes`, and
ManifoldPlus. When the vendored rungs cannot reach a watertight result the report
says so in `refused` rather than pretending. ManifoldPlus in particular was
measured by CFDPlayground returning watertight meshes at −43%, −99.8% and −100%
of the volume it was given.

## Dependency notes

- `trimesh==5.0.0` is an **exact** pin inherited from CFDPlayground: its handling
  of the winding flip from a negative-determinant transform is undocumented and
  was measured, not assumed.
- `networkx` is **required, not optional**. `trimesh.split()` calls `fill_holes()`
  internally, which imports it; without it, splitting any mesh with open edges
  raises `ModuleNotFoundError` — and open edges are precisely the TRELLIS case.
- `pymeshfix>=0.18`: `repair()` dropped its `verbose` kwarg there and exposes
  `points`/`faces`. Verified against 0.18.1.
- `scipy` is required for trimesh's split/fix_normals/repair paths; its absence
  silently disables them.

## Running locally

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
TRELLIS_URL=http://trellis.localdomain .venv/bin/uvicorn app.main:app --port 8000
```

`TRELLIS_URL` must be reachable. From a LAN workstation, port-forward it:

```bash
kubectl -n trellis2 port-forward svc/trellis2 7860:7860
TRELLIS_URL=http://127.0.0.1:7860 .venv/bin/uvicorn app.main:app --port 8000
```

## Deployment

`../k8s/mesh.yaml`. One replica, pinned to `prancingdonkey` (64GB RAM — mesh
conditioning is memory-hungry and belongs off the node serving the web app). The
pod memory limit sits above the mender's own 8GiB `RLIMIT_DATA` ceiling so the
child hits its limit and reports a refusal, rather than the kubelet OOM-killing
the service.

## Explicit repair and smoothing previews

The app's **Repair & smoothing** controls and chat routes call `POST /operations`
with an STL or GLB, `operation=repair|smooth`, and `strength=light|medium|strong`.
Repair cleans faces and normals, closes small holes, and tries MeshFix on the
whole surface if needed. It never falls back to voxel rebuilding. An incomplete
repair cannot be saved. Smoothing uses Taubin passes (10/30/80), protects boundary,
nonmanifold and sharp-edge vertices, and restores vertices that turn triangles
over. Smoothing may be saved on an open mesh, with its topology warning retained.

Each operation returns a baseline STL, result STL, and report. Repair displacement
is a bounded, bidirectional vertex-to-surface sample (up to 4,096 vertices each
way), so its maximum is a **sample maximum**, not a certified global bound.
Smoothing reports corresponding-vertex movement. The app requires acknowledgment
before saving when p95 exceeds 0.15 mm or the measured maximum exceeds 0.5 mm.
Volume change is reported only when both surfaces are closed; these checks do not
certify absence of self-intersections.

Previews expire after 30 minutes and do not create a generation. Saving creates
an independent version with parent and report metadata; the source stays intact.
Project ownership applies to preview, download and save. Project deletion removes
its previews and archived originals; expired scratch files are swept on the next
preview for that project. Operations and reconstruction conditioning share a lock to avoid overlapping
peak memory use. One operation runs at a time in a subprocess, with a
180-second timeout, process-group cleanup and a 4 GiB data limit. The existing
MeshFix subprocess has its own memory ceiling, so allow headroom for both.

New TRELLIS generations archive `reconstruction.glb` before the mesh service's
six-hour retention expires. **Use original TRELLIS surface** bypasses prior
conditioning, using the app's standard 60 mm maximum dimension. Existing versions
without an archive can still operate on their STL, but cannot reconstruct lost
surface detail. Deploy the updated mesh service alongside the app for these APIs.

Sea Donkey regression, recovered original TRELLIS GLB: 189,559 triangles, open.
Whole-surface repair produced 163,276 triangles and a watertight result; sampled
p95 displacement was 0.0267 mm and sample maximum 0.8000 mm. This intentionally
triggers the inspection acknowledgment. The model itself is private test data
and is not included in the repository.

## Job durability

`/work` must use persistent storage in production. Each accepted job has an
atomically replaced, fsynced `job.json`, reference image, and eventual outputs.
A file lock permits only one worker process per journal. Corrupt journals fail
startup; an unwritable journal stops new work and release readiness.

Queued jobs resume after process replacement. A formerly running job becomes
`error` with stage `interrupted`, and the queue stays held until an operator
confirms the old GPU session stopped and reconciles it with the release token.
No automatic replay of an uncertain remote operation occurs. Completed outputs
remain available until the app acknowledges collection. The six-hour retention
period applies only after collection or explicit project abandonment.

`GET /activity` reports active work, uncollected results, and recovery holds to
the app's authenticated release controller. See `docs/cd.md` for rollout and
recovery procedures. The app and mesh private network boundary is still required;
these job routes are not public per-user APIs.

### Topology and thin-region screening

`quality` in conditioning and operation reports separates basic topology from
printability. It counts boundary/non-manifold edges and face-connected surface
components without using `split()`, which may fill holes. Closed, consistently
wound multi-shell inputs retain their winding and all components: an inward
boundary can describe a cavity, so flipping every component outward changes the
solid even when no vertex moves.

Closed, consistently wound results also get 256 reproducible, area-weighted
inward normal rays, processed in batches of 32. Hits below 0.4 mm trigger a
thin-region warning. This fixed screening distance is not a printer profile or
a guaranteed minimum wall thickness. Sampling can miss features; intersections
can make ray distances ambiguous. Misses and calculation failures are reported.
Self-intersections, complete wall thickness, shell containment, supports and
slicer toolpaths remain unverified. Saving an intentional hollow model is still
allowed; these findings must not be presented as a printability certificate.

### Explicit make-solid preview

`solidify` fills unwanted cavities in an already closed sculpture. It is separate
from repair and never runs automatically. The selected STL is rasterized at
`max(0.1 mm, longest dimension / 480)`, with a 0.2 mm pitch ceiling and a 64-million
cell budget. Face subdivision is batched to fit the existing 4 GiB subprocess
limit. Two grid steps of closing precede interior filling, followed by Taubin
smoothing and a MeshFix pass if the reconstructed surface needs it.

The result must be one consistently wound, closed, positive-volume component,
with at most one million faces. Bidirectional sampled surface change above
0.5 mm at p95 or 1.5 mm maximum is refused. An incomplete thin-region screen or
more than 25% of rays below 0.4 mm also refuses the result. These are screening
limits, not print certification. Smaller thin features may remain.

Every saved solidification requires explicit preview acknowledgement, even when
surface movement is small: filling a cavity changes the object. The source is
retained as a separate version. This operation can bridge gaps and change detail;
it is unsuitable for preserving intentional cavities or mechanical clearances.
