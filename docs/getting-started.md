# Getting started with STL Hub

Welcome! STL Hub turns a description, photo, or sketch into a 3D model you can inspect and download as an STL file.

The in-app [learning journey](https://stl.wehden.com/getting-started) provides a guided brief builder and checkpoints for inspecting, refining, and exporting your model. It requires the same approved sign-in as your workspace.

## Open your workspace

Open [STL Hub](https://stl.wehden.com/app) and sign in with the Google account associated with your approval. The [welcome page](https://stl.wehden.com/) is public; your workspace requires approved access. If you still see an access denial, check which account you used and contact the operator who approved you.

**Your models** shows projects owned by your signed-in account. An empty list is normal on your first visit. Other users cannot browse your projects, conversations, versions, or downloads. Sending someone a project URL does not grant them access. This private workspace is not a public gallery, and there is no ownership-transfer action.

## Make your first model

1. Under **How to build it**, choose **Generate an image** to describe a model, or **Upload an image** to start from a photo or sketch. Both reconstruct an image into a mesh. Image-based generation does not guarantee exact dimensions or working mechanisms.
2. Describe one simple object and its important features. Try: “A small seated owl figurine, folded wings, rounded body, one connected piece, with a flat base.” Check any requested dimensions in the result before printing.
3. Select **Design it**. Generation can take minutes, especially while the shared reconstruction GPU is busy. Once the page reports the request is queued or running, you can leave and return. Repeated submissions can create additional work.
4. Inspect the model in the project viewer. Choose **Guided inspection** for Inspect → Refine → Export prompts, or keep **Expert**. Checks apply to the selected version and stay in the current tab; a newly saved version starts fresh. Select version thumbnails to compare saved results. The selected version is the target for chat edits, mesh tools, engineering review, and download.
5. Use **Download STL** for the selected version. Open it in your slicer to check scale, orientation, supports, and the layer preview before printing. STL Hub does not send jobs directly to your printer.

The image model selector chooses the provider used to generate a reference image. Uploading your own image skips that step. A generated mesh can resemble a working mechanism without containing functional moving parts.

## Start with an existing STL

Below step 3 in the workspace, use **Have an STL already?** Select **Choose STL file**, check the displayed filename, then select **Import STL**. Choosing a file alone does not import it. The imported model becomes a project where you can inspect it and preview mesh operations.

## Refine a version

Use the chat box to discuss the result or request a change. Ask for one clear change at a time. Mesh repair and smoothing do not add working hinges, triggers, or other mechanisms, and do not establish precise dimensions. New parametric builds are not available; existing versions remain accessible.

**Mesh tools** provides previews of repair, smoothing, make solid, and orientation. Make solid fills enclosed cavities and may change surface detail; inspect its report and preview before accepting it. For orientation, choose X, Y, or Z and +90°, −90°, or 180°, then select **Preview orientation**. The operation preserves the geometry and places its lowest point at Z=0; inspect the preview to confirm the intended side is down.

Compare Before and After before choosing **Save as new version**. The source stays unchanged, and the saved version becomes selected for the next edit. **Discard preview** leaves the source alone. Significant smoothing changes require acknowledgement. Repairs that fail the topology or detail-preservation checks are rejected rather than offered as usable results. A rejected repair is not a reason to assume the original is printable.

## Review before printing

Under **Engineering review · Gemini 4 Carbon**, **Review this version** runs an optional paid AI review of the selected STL's rendered views and dimensions against your brief. It leaves the geometry unchanged. The review sends the project brief, measurements, and four rendered views through OpenRouter to Google; private project ownership does not mean that all processing stays on the local cluster.

Treat findings as suggestions to investigate. This is not a physics simulation or certification of strength, watertightness, printability, or mechanical function. Image generation can also use an external provider. Use material you are comfortable submitting for the selected processing method.

## When something goes wrong

- If a build is still queued or running, return to the project to check its status before submitting another request.
- If a method is unavailable or a request fails, read the displayed message. A provider failure does not silently switch build methods.
- If an edit makes the shape worse, discard its preview or select an earlier saved version.
- If **Your models** is unexpectedly empty, check your signed-in account first.

The workspace's **What can this do?** control also explains the available build methods.


### Compare reference images before building

For generated-image builds, Design it requests three paid reference-image
proposals from different configured models. Compare the previews and their model
labels, then select **Build this image**. Only that selected image starts one
TRELLIS reconstruction. Uploading an image remains a direct single-image path.

The current candidates are Gemini Nano Banana 3, GPT-5.4 Image 2, and Gemini 3 Pro
Image. This is a configured comparison set, not a verified quality ranking.
Provider availability can change; a failed candidate displays its error while
successful images remain available. The prompt, proposals, errors, and selection
are saved with the project and survive reloads. An interrupted selection is
held for reconciliation rather than submitting a duplicate GPU job.
