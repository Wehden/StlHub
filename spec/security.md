# STL.Hub coverage security review

## Scope of Review

Reviewed the 18 implementation paths and verification record in `e98e386..040ccbe` against [requirements](requirements.md), [design](design.md) and [tasks](tasks.md). The implementation patch through `3af39c2` matches the SHA-256 recorded at `b919434`. Its local results cover 190 Node and 121 mesh passes with one geometry skip. The subsequent three-file cleanup retains the synthetic release token, health cases and full import snapshot. I reran only the six routing tests at `040ccbe` with `python3 -B scripts/ci/tests/test_route.py`. All passed. No hosted or live validation in this review.

## Data Classification

Fixtures contain identity and activity fields that would be personal data in production, private project content, model requests and mesh bytes. The tests seed temporary stores and use synthetic credentials. No production records, PHI or real secrets were required. Treat operational credentials and raw payloads as private and keep them out of receipts.

## Threat Model

Assets include owner data, queue integrity, release state and CI runner access. The relevant actors are anonymous callers, members, administrators, operators and PR authors. Trust boundaries include HTTP handlers, the LaminarAuth directory response, file uploads, worker dispatch and CI event selection.

## Abuse Cases

| Scenario | Expected control and evidence |
|---|---|
| Missing or invalid member identity | 22 methods return private 401 responses without consuming bodies or changing rows. [Privacy tests](../tests/privacy.test.cjs#L221-L245) |
| Another owner submits work or polls a task | 404 before enqueue or disclosure. The owner receives only task metadata. [Admission](../tests/build-admission.test.cjs#L59-L92) and [polling](../tests/build-admission.test.cjs#L150-L167) |
| A non-admin requests account deletion or an admin supplies mismatched confirmation | 401/403 before protected calls, or 400 with target files intact. Exact confirmation preserves other owners. [Admin tests](../tests/admin.test.cjs#L57-L145) |
| A member attempts release control or mesh reconciliation | Missing, incorrect and member-only credentials yield 403. Drain and recovery state persist. [Release](../tests/release-control.test.cjs#L65-L90) and [running replacement](../mesh/tests/test_restart_http.py#L145-L162) |
| Invalid or oversized geometry reaches an operation | HTTP 400/413 without starting or signaling a worker. [Mesh validation](../mesh/tests/test_service.py#L177-L213) |
| A maintainer reopens a bot PR while local capacity is idle | Author and actor checks retain hosted routing. A forced local result also fails the job condition. [Routing matrix](../scripts/ci/tests/test_route.py#L64-L109) |

## Vulnerability Checklist

- **Authn/Authz** — REQ-006–011 preserve ownership, admin checks, Basic health visibility and distinct release authorization. [Directory tests](../tests/admin.test.cjs#L226-L253) exercise the HTTP consumer with a fake transport. LaminarAuth retains ForwardAuth verification.
- **Input validation and injection** — REQ-007/012 cover malformed JSON, multipart limits and invalid operation fields. [Build fixtures](../tests/build-admission.test.cjs#L9-L27) prevent worker execution and count unexpected fetches. No agent, prompt execution or dynamic tool interface was added.
- **Secrets handling** — [Release fixtures](../tests/release-control.test.cjs#L7-L18) and [loopback mesh](../mesh/tests/test_restart_http.py#L15-L30) set dedicated test tokens and temporary roots before startup. No new workflow secret or permission.
- **Logging/telemetry privacy** — [Mesh CI](../scripts/ci/mesh-checks.sh#L25-L33) prints three installed versions and verbose case names. The reviewed receipt contains aggregate results and identifiers. No new payload or credential logging.
- **Dependency risk** — REQ-001–003 add five [Docker paths](../.github/dependabot.yml#L34-L39), expose the existing Node base in a [named stage](../k8s/ci-image/Dockerfile#L9-L14) and verify [alias resolution](../tests/toolchain.test.cjs#L63-L74). Package manifests, locks and private image digests remain unchanged.
- **Supply chain/build pipeline** — REQ-004/005 keep forks and Dependabot on hosted CI at [both decisions](../.github/workflows/ci.yml#L59-L82). Existing [parent validation and immutable checkout](../.github/workflows/ci.yml#L118-L170) remain. The local compiler check uses the installed native alias. CD is unchanged.

## Findings

No required security correction in the reviewed delta.

**Informational, separate existing release issue.** [Baseline CD evidence](post-execution-log.md#L95) records a failed mesh audit for Pillow 13.0.0 and skipped deployment. An earlier release inventory lists that version. Current deployed exposure remains unverified. The release owner retains remediation and the existing audit rerun. The review assigns no advisory severity or exemption.

## Required Fixes Before Ship

None for this coverage change. The existing CD failure remains unresolved. This review does not establish release readiness.

## Defense-in-Depth Recommendations

Keep case identifiers synthetic when extending verbose pytest output. Retain the separate actor and author cases whenever CI routing changes.

## Residual Risk + Monitoring Plan

The dependency maintainer should verify all Docker paths, exclusions and alias target checks against the next eligible updater logs or generated diffs. The CI owner should match the selected jobs and lifecycle results to the actual PR checkout and subsequent authorized main event. [Prior runs](post-execution-log.md#L69-L87) predate this patch. Local test results cannot establish hosted discovery, branch enforcement or installed application exposure.
