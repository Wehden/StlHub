# Optional engineering review

After generating a printable version, select **Review this version** beside repair
and smoothing. This queues a paid, read-only Gemini 4 Argon review through the
existing OpenRouter account. It does not generate or edit geometry, choose a build
method, or run a physical simulation.

The review uses four untextured STL renders, triangle count, axis-aligned bounding
box dimensions, and a snapshot of the project brief at submission. An older
selected version stays selected. Dimensions are STL coordinate units: the app
assumes millimeters, but STL does not encode units. Top and bottom view labels
refer to the STL coordinate frame, not a recognized semantic orientation.

Reports separate measured, visual, and inferred findings, with unknowns and
suggested checks. The app does not independently verify the model's conclusions.
Watertightness, internal geometry, wall thickness, materials, load capacity,
clearances, and mechanical function are not measured or simulated by this action.
Use repair diagnostics, a slicer, CAD inspection, or physical tests as appropriate.

## Storage and execution

The existing persistent build queue runs `review` tasks with the same ownership
checks and restart behavior as generation. Duplicate outstanding submissions reuse
the same task; failed or interrupted requests are not automatically retried.
A report is saved in `generations.engineering_review`, including the selected
version ID, STL SHA-256, model, token diagnostics, submission brief, and timestamp.
Rerunning replaces the last successful report only after success. Failures retain
it. Deletion or a changed source file prevents publication of a stale report.

Render files are temporary and removed after the call. Measurements and all four
views come from the same STL copy. Rendering imports that STL through a fixed
OpenSCAD wrapper; no generated scripts are executed. The renderer runs
asynchronously so queue heartbeats continue during rendering.

The input limit is 64 MiB and one million triangles. The review sends the brief,
measured facts and four 640×480 PNGs to OpenRouter/Google. It does not send the STL,
project conversation, or unrelated versions. Output allowance is 32,768 tokens,
bounded by the model's advertised limit, independently of design output settings.

## Provider policy

Requires the existing `STL_HUB_KEY` or `OPENROUTER_API_KEY`. Uses only
`google/gemini-4-argon`; no fallback model or batch adapter is selected. The account
catalogue must advertise vision and structured response support. Dedicated caps
are $2 per million input tokens, $10 per million output tokens, $0.000002 per input
image, and $0 per request. These caps are also sent to OpenRouter provider routing.
If prices rise above those caps, reviews fail with an actionable message until the
review policy is deliberately updated. Generation's price policy is unchanged.

The SQLite migration adds one nullable TEXT column. Existing versions have no
report, and older app versions can ignore the column on rollback. Deployment needs
only a new app image; no mesh service changes.

## Validation

`npm test` covers STL measurements, corrupt inputs, report validation, ownership,
duplicate submissions, version/brief binding, pricing rejection, four-view input,
source preservation, prior-report preservation on failure, changed-source
rejection, and deletion during review. `npm run lint` and the production Docker
build validate integration.

An isolated real-provider test on October 14, 2026 used the earlier Gothic
squirrel-trap mesh (188,078 triangles; approximately 49.24 × 57.16 × 60 STL units).
Argon identified the lack of a visible entrance, closing door and trigger, and
flagged the scale. It left topology and hidden mechanisms unverified. The call
used four images, 5,014 input tokens and 709 output tokens. The source hash remained
unchanged. The report and controls were also inspected in the isolated preview.
