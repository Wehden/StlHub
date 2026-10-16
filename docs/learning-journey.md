# Learning journey and usability review

Reviewed against the released workspace at `fe0bdff` and the local learning-journey
implementation. This is a source and browser walkthrough, not a user study.

## Implemented in this change

`/getting-started` is an approved-user page in the existing Next.js app. It teaches
five stages: choose a manageable project, describe/build, inspect, refine, and
review/export. Each stage has an outcome and a checkpoint. Header navigation and
the expert workspace expose the guide without changing the default workspace.

The guided start asks about the user's goal before introducing method names.
It offers sculpture, dimensioned part, and uploaded-image paths, then a brief and
a review step. It hands a validated, bounded draft to the existing `/app` form
through session storage in the same tab. The URL contains no brief. The draft is
consumed once; it is not an account-level saved project. Nothing generates until
the user selects Design it in the workspace. An unavailable method remains
unavailable there; the guide does not bypass provider or ownership checks.

The expert workspace retains its methods and model selectors. It receives an
accessible description label and a clear handoff message. The guide has labelled
radio controls, labelled text input, back navigation, step headings that receive
focus, and inline storage-failure feedback.

## Findings and next priorities

| Finding | User consequence | Response |
|---|---|---|
| Four method cards include both Image → 3D (default) and Generated image → 3D, while model selection is a separate choice. | New users must understand implementation choices before describing intent. | Guided start presents three goals and chooses the existing matching method. Keep the full set in expert mode. |
| Expert form submits on Enter; its brief input lacked an accessible name. | New users may submit while trying to write a multiline brief; screen-reader identification was weak. | Added a name. Guided brief uses a multiline textarea with explicit Continue. Expert keyboard behavior stays unchanged. |
| Version thumbnails, camera movement, and geometry orientation are distinct but visually close concepts. | An edit or download can target a different version than expected; moving the camera can be mistaken for rotating the printable model. | Journey explicitly teaches selected-version targeting and camera versus geometry rotation. Next: persistent selected-version identity beside each action. |
| Inspection feedback appears in several sections, with no clear next decision. | Users can interpret a plausible render or watertight result as a functional part. | Journey adds inspection checkpoints and clear review limits. Next: an in-project guided checklist tied to the selected version and actual operation reports. |
| A broad request to fix review findings can require several different operations. | Users expect repair to fix dimensions or mechanisms. | Teach one controlled change and distinguish topology repair from redesign. Next: propose supported actions per finding, preserving source version and user intent. |
| Generation can take minutes and the optional review incurs provider cost. | Repeated submissions and surprise paid actions are possible. | Journey explains queue persistence, explicit submission, and the optional paid review. Next: show queue stage and cost information where supported, without invented ETAs or prices. |

## Guided flow alongside expert mode

This release provides a guided entry and reference journey, not an end-to-end
project wizard. The next increment should add an optional project panel:
**Brief → Build → Inspect → Refine → Export**. Both views should use the same
projects, task queue, version selection, preview/save APIs, and ownership rules.
Do not fork generation or add onboarding endpoints.

Progress must reflect events, not clicks: generation completion permits inspection;
a saved edit creates a new version requiring fresh checks. Keep user-confirmed
checks distinct from measured facts and AI observations. Never label a model
“print ready” solely from an AI review, closed mesh, or completed checklist.
Allow expert mode at any stage without losing the selected version or brief.

Useful future acceptance measures: first-time users can choose the appropriate
method, describe why a model is or is not suitable, identify the selected version,
discard an unwanted edit, and reach a slicer with the correct STL. These need a
small user test; they are not claimed as measured outcomes here.

## Publication

The canonical guide is `https://stl.wehden.com/getting-started` after merge and CD.
It requires approved sign-in under the current protected ingress. No grants,
public exceptions, or mail delivery changes are included. Until deployed, welcome
packets should retain inline instructions rather than promise this route is live.
