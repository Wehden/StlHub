# Learning journey and usability review

This records the source workflow. Live acceptance and user studies are separate.

## Available today

`/getting-started` teaches choosing a project, building, inspecting, refining,
and exporting. The guided start offers an editable practical or creative example, a custom description, or a photo/sketch upload. It passes a bounded draft through session storage to
`/app`, consumes it once, and waits for the user to select **Generate 3 images** (paid) or **Build from image**. Enter adds a line to the brief.
It uses the same provider availability and ownership checks as the workspace.

The workspace now offers **Generate an image** and **Upload an image**. Both
produce a reconstructed mesh. PR #48 disabled new parametric builds; PR #49
removed the duplicate method card and simplified the labels. Existing SCAD
versions remain accessible. **Have an STL already?**, below step 3, has a visible
**Choose STL file** button, filename feedback, and a separate **Import STL** action.

Under **Edit version**, choose **Rotate**, **Fix holes**, **Smooth surface**, **Resize**, **Thicken walls** or **Fill interior**. Compare the preview with the source and save a new version or discard. Optional
paid engineering review records version-specific findings and provenance.
These tools do not certify printability. Camera orbit does not rotate saved
geometry; a watertight surface does not prove a sound physical print.

## Guided inspection

The optional [in-project guided inspection flow](guided-inspection.md) covers Inspect, Refine and Export for a selected STL version, including imports.

| Friction | Guided inspection response |
|---|---|
| Feedback is spread across the project page. | Group measured facts, AI observations, and user checks around the selected version. |
| Version changes can make an earlier check misleading. | Show the version beside actions; keep checks scoped to that version and reset them for a saved child version. |
| Camera movement can be mistaken for printable orientation. | Explain the distinction at the orientation action and retain the preview/save step. |
| Broad requests to fix findings imply capabilities the tools do not have. | Offer explicit supported operations with limits; retain redesign questions for chat. |
| Users can mistake a good render or closed surface for a printable object. | Show missing evidence and a slicer handoff without a print-ready badge. |

## Deferred usability work

A full Brief → Build → Inspect → Refine → Export journey, provider queue/cost
visibility beyond currently available facts, and changes to expert-mode Enter
submission are separate increments. The guided brief already supports multiline
input and explicit Continue. No ETA or price should be invented.

The next increment requires a small first-time-user walkthrough: identify the
selected version, explain a finding's evidence, discard an unwanted edit, and
export the intended STL. No improved completion rate is claimed yet.

## Documentation and release evidence

The user guide is [getting-started.md](getting-started.md); the in-app guide is
`https://stl.wehden.com/getting-started`, under approved sign-in. The guided-start uploaded-image label now matches **Upload an image** in the
implementation candidate. Guided inspection is not claimed as deployed until its
implementation is merged and accepted through CD.

Historical acceptance reports retain their original test boundaries. The old
isolated release test does not prove production login or current live health.
[CD documentation](cd.md) describes release controls; every deployment needs
its own receipt and task-specific acceptance.
