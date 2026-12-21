# Guided inspection in a project

This guide describes the workspace on this branch. See [Getting started](getting-started.md) for the user walkthrough.

## Outcome and boundary

A user with a generated or imported STL can identify the selected version,
understand the available evidence, preview one supported change, and download
the intended saved version. Choose **Guided inspection** beside **Expert** on the project page. Expert is the default. Switching views
preserves selection, chat draft, and any current preview.

This increment covers **Inspect → Refine → Export**. It reuses project ownership,
version selection, mesh operations, engineering review, and downloads. It does
not add a generation method, automatic repair, automatic paid review, slicer,
physics validation, or print-readiness score. Brief and Build keep their existing
entry points.

## User flow

1. **Inspect.** Show the selected version beside Download STL. Keep the timestamp and identifier in **Version details**. Explain that every action targets this version. Prompt
   the user to orbit the model and inspect the base, openings, thin features, and
   overall shape. Show available dimensions and operation reports with units and
   provenance. Missing reports say “Not checked”; never treat absence as success.
2. **Refine.** Let the user choose an operation, inspect its Before/After preview,
   and save or discard it using the existing controls. Offer orientation for a
   different printable pose, repair for topology issues, smoothing for surface
   noise, uniform resize for overall scale, **Thicken walls** for thin sculptures and **Fill interior** for filling cavities. State each operation's limits and
   preserve all existing warnings and acknowledgement requirements. A change to one feature, strength, or mechanism should lead to discussion of redesign,
   without implying these operations can implement it.
3. **Export.** Repeat the selected saved version identity beside **Download STL**.
   Show incomplete checks and outstanding warnings. Keep download available for
   an STL-backed version without requiring checklist completion. Explain that an
   unsaved preview is not the download target. Ask the user to check scale, layers,
   supports, and orientation in their slicer; no automatic “passed” or “print ready”.

Optional paid engineering review remains an explicit user action with the current
provider disclosure. Display its findings for the reviewed version, including
unknowns. In this increment, users choose from the supported operation list;
there is no automatic mapping from arbitrary AI prose to a geometry mutation.

## Evidence and state contract

| Category | Display and validity |
|---|---|
| Measured facts | Measure the selected printable STL locally. Label assumed millimetres and attribute stored reports to their source. Distinguish source reconstruction reports from reports for the selected saved mesh. Do not inherit dimensions or topology results across edits. |
| AI observations | Clearly labelled, optional, and tied to the reviewed generation and STL hash. A late review response updates only its own version. |
| User checks | “I inspected the shape”, “I checked the intended base/orientation”, and “I checked scale and layers in my slicer”. Acknowledgements record user statements, not measured validation. |

For this first increment, user checks are session-only, keyed by signed-in identity,
project ID, generation ID, and checklist schema version in session storage. They
survive reload in the same tab, never transfer to a newly saved version, and are
not shared across devices. Returning to an older version restores only that
version's checks. If storage is unavailable, retain in-memory checks and explain
that they will be lost on reload. Do not store credentials or model content.

The selected generation is the single source of truth for the panel. A queued or
failed build with no STL shows its actual status and no mesh/export actions.
A selected saved STL remains inspectable while another version builds. Mark
progress from observed state: an available STL permits inspection; a saved edit
selects a new version with fresh checks. Visiting a section completes nothing.
Downloading records no claim that the user inspected the slicer output.

A preview stays bound to its source generation. If selection changes while an
operation is running or a preview exists, keep its source identity visible and
require returning to that source before saving. Do not relabel late responses as
results for the newly selected version. Expired previews require a fresh preview;
failed or rejected operations never advance progress or become downloadable output.

## Filling enclosed spaces

**Fill interior** defaults to the existing rebuild. The separate sealed-space
method accepts only the selected saved binary STL with up to 250,000 triangles.
It requires one outer surface and one to seven disjoint inner surfaces. Open
edges, inconsistent orientation, contacts, intersections, nested islands and
ambiguous containment stop the preview. The worker checks geometry, including
all candidate triangle pairs within its time and work limits. The app verifies
the selected file, comparison baseline, retained records and content hashes.

The preview shows the increase in model volume. The exterior can look exactly
the same, so **Compare a cut** must show a visible area of added material
before acceptance. A single cut only shows one height. A user who needs an
internal cavity should discard the preview. Choosing the rebuild needs a
separate action. Neither operation can establish printer fit or strength.

A save requires the source version and consent to all sealed spaces. An
interrupted save can be retried for that preview. Concurrent requests share
one child. Once committed, the save can be recovered from SQLite even after
preview expiry. Confirm the selected version beside the download before
trying a new edit.

## Implementation seams

- `src/app/project/[id]/page.tsx`: own guided/expert view selection and pass the
  current generation and reports to the panel. Preserve the existing pinned
  generation behavior and version list.
- `src/components/MeshTools.tsx` and `EngineeringReview.tsx`: reuse their requests,
  busy states, report rendering, and save/discard callbacks. Keep one operation
  control path rather than parallel implementations with different guards.
- A small checklist state helper and panel component: validate session data,
  isolate version state, and handle storage failure. No new server API or database
  migration is required for session-only acknowledgements.
- Existing mesh preview/save and file APIs remain authoritative for ownership,
  source validity, save eligibility, and downloads. UI guards do not replace them.
- Align the stale uploaded-image label in `GuidedStart.tsx` and document how to
  open guided inspection from the getting-started guide.

## Acceptance and regression coverage

| Scenario | Required observation |
|---|---|
| Generated and imported STL | Both open the same guided view with the correct selected identity and available evidence. |
| No report, no thumbnail, or failed build | Explicit unknown/unavailable states; no fabricated checks or crash. A missing thumbnail alone does not hide a valid STL download. |
| Switch A → B → A, reload, switch user/project | Checks restore only for A in its own session scope; B and other identities/projects do not inherit them. Invalid stored data is ignored. |
| Save a preview from A | Existing acknowledgement and `can_save` guards apply; successful save selects child B with fresh checks and leaves A unchanged. |
| Selection change during preview/review request | Late output remains attached to A; no save or download is presented as B's result. |
| Discard, expired preview, service failure | Selection and saved geometry remain intact; errors are actionable and retry is explicit. |
| Switch guided/expert | Version, chat draft, and preview remain intact; no operation is submitted by switching. |
| Optional AI review | Requires explicit paid submission; findings and unknowns remain separate from measured facts and user checks. |
| Export with incomplete checks or preview | Downloads the labelled saved version; warns about unsaved preview without claiming readiness. |
| Keyboard, screen reader, narrow screen | View switch and checks are labelled; focus is predictable; status/errors announced; version identity and actions remain usable. |

Add focused state-helper tests and browser regressions for version switching,
late responses, preview save/discard, and export targeting. Reuse existing API
ownership and mesh-operation tests; extend them only for any changed contract.
Run the repository's required CI checks and retain the exact tested commit.

After merge and CD, verify the guided/expert switch in the authenticated live UI
on a dedicated QA project. Use the existing large-triangle fixture plus an imported
STL to exercise preview, discard, save a child version, reload, and download.
Compare the downloaded file to that saved version's artifact. Capture the release
receipt, source/child IDs, operation report, and UI evidence. Do not submit paid
review or generation merely to check layout; if such a test is performed, record
it separately with its provenance.

Finally, run a short first-time-user walkthrough without coaching: identify the
selected version, distinguish AI from measured evidence, discard a bad edit, and
export the intended STL. Record observed friction before claiming usability gains.

## Checking an opening

Choose **Cross-section** beside the saved STL size. Change the cut axis and move
the plane through the model. Move the dashed line across a feature. Tap between
two outlines on the line to measure the distance. Use **From** and **To** to
choose specific crossings, including ones too close to tap. Expand the
crossing count for coordinates. Compare adjacent cuts to see whether a socket ends on a floor or runs
through the part. Overlapping boundaries and faces in the cut plane can be
ambiguous. The drawing shows surface intersections. Check the actual extrusion
paths in the slicer before printing.

For a uniform change, enter a longest side from 1 to 2000 mm. Compare the
before and after dimensions and the new thin-region screen. Saving makes a
child version. A larger model also has larger holes and clearances. Rotating
or resizing cannot repair an open mesh.

## Thickening an existing shell

Choose **Thicken walls** and then **Preview change** for one closed model with widespread thin
walls. Compare the same cut axis and position in Before and After. Inspect
holes, sockets, small gaps and the outside dimensions. The preview uses a
0.15 mm grid, a nominal 0.45 mm expansion on each side and a smoothed
boundary. Actual dimensions vary. Narrow passages may close completely,
nearby parts may fuse, and sharp corners may round over. Genus measures
surface tunnels. Even an unchanged count cannot confirm fit.

The preview requires one positive-volume surface, an area-based thickness
estimate below 0.4 mm and at least 192 of 256 inward rays below 0.4 mm.
It refuses incomplete screens, ambiguous cores, extra surface components,
a net increase in genus, excessive surface movement or a result with more
than 64 short rays. It can fill enclosed pinholes of up to eight grid cells
each and 64 cells total. It refuses larger sealed cavities and grids over
64 million cells. It never falls back to a coarser grid.

Review the dimensions and warnings before accepting a new version. Check
layer paths, supports and fit in a slicer. Use **Fill interior** only when
filling cavities is intentional. Repair and automatic processing never
apply thickening.
