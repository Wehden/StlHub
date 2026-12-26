# Private STL models

Each signed-in user sees and manages
their own models, conversations, versions, reference images, downloads and activity.
There is no shared gallery or ownership transfer action. Existing models are
assigned to `karl@wehden.com`, as explicitly approved. New models belong to the
verified user who creates them.

The app requires the email identity supplied by LaminarAuth on `stlhub-main`.
The protected ingress strips caller identity headers before ForwardAuth and
NetworkPolicy restricts access to the origin. The app's header parser depends on
that boundary; direct origin access with fabricated headers is not independently
authenticated. Optional Basic authentication remains an additional gate and never
supplies an owner. Health and static responses contain no model data.

Projects store an immutable owner. Generations, jobs and files inherit ownership
through their project, with checks on every user-facing API. Nonowners receive
404 for another user's object IDs. Missing or invalid identity receives 401.
The shared worker resumes jobs from their persisted project association without
a browser session; it cannot change a project's owner.

## Migration and release

The startup migration adds the owner column and assigns existing projects to Karl
in the same immediate SQLite transaction. This assignment runs only when the
column is first added. Repeated startup preserves owners. New inserts must supply
an owner; database triggers refuse unowned inserts and ownership changes.

Before deployment, stop the app using its existing Recreate/single-writer process
and make a SQLite-consistent backup on the protected storage/backup destination.
Keep the backup out of the repository and release evidence. Record the backup
location/access controls and sanitized row counts; no model contents or user
credentials belong in the receipt. Record existing project count, then verify
that those rows belong to Karl and no rows lack an owner after startup. Verify
the app's existing storage, secrets, BasicAuth configuration and ingress settings
were preserved. Verify Karl retains his models and a new user sees an empty list.

Private JSON and artifact responses use `private, no-store`, including errors.
The UI uses `?private=1` artifact URLs to avoid old public-immutable browser cache
entries. Both old and new URL forms still require ownership at the origin. Next
image optimization is disabled so it cannot reuse or fetch private artifacts.

Before admitting new users, inspect the Cloudflare cache rules for this host and
remove any rule that overrides private/no-store for `/api/`. Purge any existing
cached STL, thumbnail and job-reference URLs for this host, including the old
unversioned URLs and cached `/_next/image` variants. Prefer a host-scoped purge or
an exact URL inventory from generation/job IDs; do not purge unrelated hosts.
Record the API purge receipt and prove a nonowner cannot receive an old cached
artifact. Test repeated owner/nonowner GET and HEAD requests with the same URL;
verify 404/401 refusals and the absence of a cache HIT serving private bytes. These
cache checks and purge are deployment work, not performed by the local tests.
Bytes already downloaded into a browser before this change cannot be recalled.

Rollback must retain ownership enforcement. Do not restore the old shared-gallery
image while multiple users are authorized: the database triggers block its new
inserts, but its reads have no owner filter. Use a previous privacy-capable image,
or temporarily restrict app admission while repairing the deployment. Restoring a
database backup requires reconciling any models created after that backup.

## Local verification

`npm test` covers two-owner reads/mutations, trusted-header validation, legacy
migration, artifact caching and internal job recovery with a mocked mesh service.
It sends no inference requests. `npm run lint` and `npm run build` cover the app.

For a synthetic browser fixture, build and run `tests/fixtures/privacy-preview.cjs`
from this worktree. It creates a temporary database and starts the built app behind
a loopback-only fixture proxy. Its fixture toolbar selects Karl, another user,
a new user or no identity. The toolbar and its synthetic identity injection are
local test infrastructure, never shipped into the app. Stop the process to remove
the temporary database. It disables paid providers and rejects fixture generation
requests; API generation coverage uses mocks in the tests.

## Model deletion

Removal applies to the owner's project and its versions. If the app says
cleanup is continuing, the model is gone from the workspace and the app is
retrying a request to the mesh service. A delayed build can still arrive during
that interval. The service cancels queued work when it can and follows a
submitted job until it stops. Neither removal nor a cleanup acknowledgement
guarantees immediate erasure of working files or backups.

The mesh worker retains a random job ID to prevent delayed requests from
recreating withdrawn builds. This marker contains no owner, prompt, image or
model. The [release guide](cd.md#reconstruction-withdrawal-and-rollback)
describes storage and recovery.
