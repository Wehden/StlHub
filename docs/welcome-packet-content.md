# STL Hub welcome packet content

Content handoff to LaminarAuth, verified 2026-10-16 against released commit
`fe0bdff469144f483c40ee729a18533aff09afca`. LaminarAuth owns eligibility, recipient
selection, approval state, authentication, delivery, and the console action.
Only use the approval sentence for a recipient whose access is approved.
No messages have been sent as part of this handoff.

## Email-ready copy

Subject: Welcome to STL Hub

Hi {{first_name}},

Welcome to STL Hub! Your access has been approved. You can turn a description,
photo, or sketch into a model, compare versions, and download an STL for your slicer.

Here's a good first session:

1. Open https://stl.wehden.com/app and sign in with the Google account you used for access approval. Your models list will be empty until you create your first project.
2. Keep **Generated image → 3D (default)** and try: “A small seated owl figurine, folded wings, rounded body, one connected piece, with a flat base.” Choose **Parametric** instead when you want a dimensioned geometric part.
3. Select **Design it**. Image reconstruction can take a few minutes. Once it's queued or running, you can leave the page and come back.
4. Inspect the result and select a version. **Mesh tools** lets you preview orientation, smoothing, or repair; save an edit as a new version only when you're happy with it.
5. Select **Download STL**, then check the dimensions and layer preview in your slicer before printing.

Your projects and downloads are private to your account. The optional **Engineering
review · Gemini 4 Argon** can suggest checks, but it is a paid AI review, not a
printability or function guarantee. It sends your brief, measurements, and rendered
views to the review provider.

After the learning-journey release is deployed, include: “Follow the guided getting-started journey at https://stl.wehden.com/getting-started.” Until then, link to **What can this do?** in the workspace.
If you can't get in, check your signed-in account and contact the operator who
approved your access.

Have fun with your first model!

## Canonical links and access requirements

| Destination | Link | Access and publishing status |
|---|---|---|
| Public welcome | https://stl.wehden.com/ | Anonymous HEAD returned 200 on 2026-10-16. Provides Sign in with Google and Request access. |
| User workspace and built-in help | https://stl.wehden.com/app | Anonymous HEAD returned 302 to the access sign-in flow. Requires approved access; built-in help is **What can this do?**. |
| Full getting-started source | https://github.com/Wehden/StlHub/blob/main/docs/getting-started.md | Intended main-branch source link after this documentation change is merged. Not published on main at handoff. The GitHub repository is private; app approval does not grant repository access. Do not use as the recipient's help link. |
| Existing engineering-review technical documentation | https://github.com/Wehden/StlHub/blob/main/docs/engineering-review.md | Exists in the private repository; requires repository access. Operator/developer reference, not a general recipient link. |

The learning-journey change adds `https://stl.wehden.com/getting-started` behind
the existing approved-user sign-in. It is the intended canonical user-guide link
once deployed. No public auth exception is needed. Verify the deployed route
before adding it to outgoing packets; this branch alone does not publish it.
The guide source remains in `docs/getting-started.md`, and the interactive page
is implemented in `src/app/getting-started/page.tsx`.

## Verification and scope

- Production deployment source annotation matches the released commit above.
- Checked method names and defaults in `src/lib/methods.ts`, the **Design it** action
  and **Your models** in `src/app/app/page.tsx`, and version selection/download/chat
  in `src/app/project/[id]/page.tsx`.
- Checked orientation previews and separate save/discard behavior in
  `src/components/MeshTools.tsx` and `src/lib/meshOperations.ts`.
- Checked review controls and limitations in `src/components/EngineeringReview.tsx`
  and `docs/engineering-review.md`.
- Checked owner-scoped project APIs and queries, and `docs/privacy.md`. Private
  ownership is verified in source; no other user's private data was queried.
- GitHub repository metadata reports `private: true`. Root and workspace access
  checks used anonymous requests. No new sign-in or build was performed.
- `docs/onboarding.md` and `docs/privacy.md` are operator implementation documents
  with historical candidate/release instructions, not recipient getting-started guides.
- No authentication, grants, routes, deployments, mail, or onboarding endpoints changed.
  The learning-journey page is prepared for the normal PR and CD release process.
