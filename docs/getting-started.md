# Getting started with STL Hub

Welcome! STL Hub turns a description, photo, or sketch into a 3D model you can inspect and download as an STL file.

The in-app [learning journey](https://stl.wehden.com/getting-started) provides a guided brief builder and checkpoints for inspecting, refining, and exporting your model. It requires the same approved sign-in as your workspace.

## Open your workspace

Open [STL Hub](https://stl.wehden.com/app) and sign in with the Google account associated with your approval. The [welcome page](https://stl.wehden.com/) is public; your workspace requires approved access. If you still see an access denial, check which account you used and contact the operator who approved you.

**Your models** shows projects owned by your signed-in account. An empty list is normal on your first visit. Other users cannot browse your projects, conversations, versions, or downloads. Sending someone a project URL does not grant them access. This private workspace is not a public gallery, and there is no ownership-transfer action.

## Make your first model

1. Choose **Generate an image** to describe a model or **Upload an image** to use a photo or sketch.
2. Write your own brief or edit a ring dish or pickled sea donkeys example. Enter adds a new line. For uploads, attach an image and optionally add notes.
3. **Generate 3 paid images** requests three paid proposals. Choose **Build 3D** on one of them. For uploads, **Build from image** starts reconstruction directly. Check the project status before submitting again.
4. Inspect the model in the project viewer. Choose **Guided inspection** for Inspect → Refine → Export prompts, or keep **Expert**. Checks apply to the selected version and stay in the current tab; a newly saved version starts fresh. Select version thumbnails to compare saved results. Edits, reviews and downloads use that version.
5. Use **Download STL** for the selected version. Open it in your slicer to check scale, orientation, supports, and the layer preview before printing. STL Hub does not send jobs directly to your printer.

Reconstruction defaults to 60 mm along the longest side. Check dimensions in your slicer. Image reconstruction can miss precise dimensions and fuse moving parts.

## Start with an existing STL

Below step 3 in the workspace, use **Have an STL already?** Select **Choose STL file**, check the displayed filename, then select **Import STL**. Choosing a file alone does not import it. The imported model becomes a project where you can inspect it and preview mesh operations.

## Refine a version

Use the chat box to discuss the result or request a change. Ask for one clear change at a time. Mesh repair and smoothing do not add working hinges, triggers, or other mechanisms, and do not establish precise dimensions. New parametric builds are not available; existing versions remain accessible.

Under **Edit version**, choose the change you need.

| Goal | Choose | Check before saving |
| --- | --- | --- |
| Close small holes | **Fix holes** | Are the openings you designed still clear? |
| Soften rough patches | **Smooth surface** | Did fine details survive? |
| Change overall size | **Resize** | Every opening scales with the model. |
| Set the base | **Rotate** | Choose an axis and angle. Confirm the intended side faces down. |
| Add material to a thin shell | **Thicken walls** | Gaps can close and nearby features can fuse. |
| Fill an unwanted cavity | **Fill interior** | Keep sockets and useful hollow spaces open. |

Choose **Preview change**. For a surface warning, **Preview fixing holes** runs the same repair on the selected saved version. An open surface can prevent wall measurements. Check for missing walls in your slicer even if repair closes the gaps.

For a repair, smoothing, thicker walls or a filled interior, open **Compare a cut**. Set a height above the original base. Dashed lines show the old shape and solid lines show the proposed edit. Switch between **Before** and **After** to check small features. For example, follow the entrance of a birdhouse at several heights. If the opening disappears, discard the edit. These lines show geometry. Your slicer determines where the printer lays material.

For a hollow model, **Fill interior** has two methods.

- **Rebuild and fill** can change the outside and close narrow passages.
- **Fill sealed spaces only** keeps the outside and open passages. It removes
  every enclosed space, including a sealed reservoir. In **Compare a cut**,
  look for the shaded area. Switch heights or zoom in to see small changes.
  Check any space you need to keep before accepting the edit.

For a paper towel rack, check the post diameter and base width separately.
Resizing changes both in the same proportion. If only one fits, change the
design. Filling changes the model’s volume. Set infill in your slicer.

When thickening walls, use **Find filled gaps** inside **Compare a cut**. The dot marks a spot where material replaced air. Switch between **Before** and **After** to see what changed there. Choose **Fit** to find that spot on the whole cut. The search samples a few heights and can miss changes. Check any opening that needs to fit another part.

After both views load, choose **Save as new version** or **Discard preview**. Saving selects the new version and keeps the original. Some changes need your confirmation. If a view fails to load, retry it without repeating the edit.

## Check a thin wall

Run **Check this STL**. If thin walls are widespread on a single closed surface, try **Preview thicker walls**. Compare openings before saving. For example, check that a toothbrush still fits its socket. If the preview stops, your version stays unchanged.

If you see **Locate surfaces**, open it and use **Zoom in** to inspect one outline at a time. Surfaces can overlap or form a cavity. Check their joins in your slicer before changing the model.

To inspect a warning, select **Show thin spots**. The yellow dots come from a new sample of the saved STL. Nearby surfaces can be separate parts. **Inspect spots** opens a horizontal cut at one dot. Move between spots with the arrow buttons or slider. The height starts at the lowest point of this STL.

In your slicer, keep the same orientation and size, with the model directly on the bed. Slice it and check that height in the layer preview. Look for continuous lines along the wall and clear openings where you expect them. A layer can have paths on one side and a missing wall on the other. If the wall disappears, try a different wall setting or revise the geometry and slice again.

## Review before printing

Expand **Paid design review** or **View saved design review**. Select **Paid review** to ask Gemini 4 Carbon to compare the selected version with your brief. The review sends the brief, measurements and four rendered views through OpenRouter to Google. It leaves the model unchanged.

Treat findings as suggestions to investigate. This is not a physics simulation or certification of strength, watertightness, printability, or mechanical function. Image generation can also use an external provider. Use material you are comfortable submitting for the selected processing method.

## When something goes wrong

- If a build is still queued or running, return to the project to check its status before submitting another request.
- If a method is unavailable or a request fails, read the displayed message. A provider failure does not silently switch build methods.
- If an edit makes the shape worse, discard its preview or select an earlier saved version.
- If **Your models** is unexpectedly empty, check your signed-in account first.

The workspace's **What can this do?** control also explains the available build methods.


### Compare reference images before building

Previews and errors appear as each
model finishes. Once all three have finished, compare the previews and their model
labels, then select **Build 3D**. Only that selected image starts one
TRELLIS reconstruction. Uploading an image remains a direct single-image path.

The current candidates are Gemini Nano Banana 3, GPT-5.4 Image 2, and Gemini 3 Pro
Image. This is a configured comparison set, not a verified quality ranking.
Provider availability can change; a failed candidate displays its error while
successful images remain available. The prompt, proposals, errors, and selection
are saved with the project and survive reloads. An interrupted selection is
held for reconciliation rather than submitting a duplicate GPU job.

## Measure an opening

Open **Cross-section**. Choose the cut and move the dashed line across the opening. Tap between two outlines on that line or choose **From** and **To**. The marks follow the selected surfaces. For a toothbrush holder, compare the distance at the rim and partway down the socket. Check nearby cuts too. One distance cannot establish fit.
