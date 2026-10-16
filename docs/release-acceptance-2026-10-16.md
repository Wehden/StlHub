# Release recovery acceptance, 16 October 2026

Production app deployment was not changed. These results concern the candidate
on `codex/release-workload-validation` and isolated test data.

## Live generated-image workflow

The isolated app used the brief “A small seated owl figurine, folded wings,
rounded body, one connected piece, with a flat base.” It made one reference-image
request using `google/gemini-3-pro-image`, then reconstructed that image against
the live TRELLIS service. The provider reported idle before submission. No live
provider restart was performed. Production projects were not edited.

The test ran against candidate commit `4570d52dbbd80b23dca2f5b3744c9b822d824bfa`.
Later follow-up changes receive fixture/CI checks separately; this is not a claim
that every later commit repeated paid inference.

- Test project: `8ab4e5a4-4953-4533-b7f2-47beae58f75d`
- Job: `1f5a7d25-46e2-496a-95b4-3f9b0c7641d7`
- Generation: `c4b3cbfc-f362-449f-8221-e3be6a5e84a9`
- Time from task creation to finished model: 244.0 seconds.
- Output: 95,773 vertices, 191,554 faces, watertight; longest extent 60 mm.
- STL SHA-256: `9b9bae3333cadffee1638c6ed42fb06db0ab036339db82ec1660a1ef7c965f97`
- PNG signature verified; thumbnail visually inspected and shows the owl.
- App restarted after draining; the same STL checksum downloaded afterward.
- The drain remained closed across the app restart and was explicitly reopened.
- Another test identity could not download the model.

Local receipts, geometry measurements, model and preview are under
`/tmp/stlhub-generated-live-acceptance`. This is an isolated application test,
not a Google-login or production-ingress test. Optional VLM review endpoints were
deliberately disabled and their review/caption failures are not model acceptance.
The mesh retains the provider's orientation; watertight does not mean positioned
for a printer or mechanically validated.

## Saved-reference and deterministic tests

The original owl reference also completed against live TRELLIS: 192,234 faces,
watertight. Its first test harness failed after a concurrent build replaced files
used by the running app. The saved STL remained unchanged; a separate restarted
app successfully downloaded that checksum and recovered its PNG. The initial
harness failure is retained as a failure, not relabelled as a passing run.

The harness now copies the standalone runtime into its test directory before
launch. The subsequent complete generated-image run above passed. Independently,
the deterministic HTTP workflow replaces both the mesh and app processes and
checks queue recovery, artifact checksums, previews, owner isolation and drain
state. It runs in ordinary CI without provider credentials.

The original friction log's reported prolonged outage remains unresolved. Its
browser times differ from the named production job's persisted timestamps.
These acceptance results do not establish a historical outage duration.

## Before production acceptance

Follow the controlled bootstrap in `docs/cd.md` using reviewed images built from
merged main. Persistent storage and the release token must be installed before
normal CD can pass its new gate. Validate the Traefik fallback and authenticated
external reads during that transition; API routes keep their JSON errors and
Retry-After headers rather than receiving the HTML fallback. No production pod
replacement test or off-node recovery is claimed by the isolated process tests.
