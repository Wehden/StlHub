# Background builds

Generate, chat, and image-upload POSTs authenticate the project owner, validate
the request, persist a task in SQLite, and return HTTP 202. The project page polls
its private tasks endpoint every two seconds. Reference-image generation and
mesh reconstruction retain their existing handoff to the TRELLIS job watcher.

The Node server starts the worker through Next instrumentation. Requests also
ensure it is running. One task executes at a time across processes sharing the
database, claimed in an immediate transaction. The selected model is captured
at submission. An identical outstanding submission returns the existing task;
a different submission for that project returns 409.

Queued tasks survive restarts. A running task renews its lease every 15 seconds.
After ten minutes without a heartbeat it becomes an explicit interrupted error.
It is never automatically retried: the provider may have billed the request or
a version may already have been saved. Check versions before retrying.

Selecting a generated image commits the choice and its reconstruction job
together before submission. If the worker stops before that commit, the images
remain available once the task expires. After commit, the job watcher follows
the registered ID. Selecting the same image again returns its receipt. It
does not start another GPU job. A missing response is not confirmation that a
remote job stopped. Use the job's existing recovery path for an explicit retry.

Older selections marked `starting` without a linked job remain on hold. Never
clear them based on age or match them by prompt, model, or timestamp. Drain
workers before rolling forward or back. Older writers can still leave
unlinked selections.

Image bytes are persisted in the task payload until execution finishes. Terminal
tasks clear their input payload. Project deletion cascades to its task records.
Task results and failures remain private to the project owner.

Provider diagnostics retain HTTP status, error code and a bounded error message,
with known credentials redacted. Design failures include run/project/model IDs
in structured server logs. Browser response handling distinguishes HTTP failures,
expired sessions, invalid response bodies, and interrupted connections.

This worker assumes the persistent Node deployment used by STL.Hub. It is not a
serverless queue. Moving to serverless hosting requires a separately hosted worker.

## Image requests

Opening an existing URL never submits a build. The workspace creates a project
then submits the paid image request directly. If the response is lost, check
that project before attempting another submission. A proposed chat brief needs
a separate confirmation and expires when another task or newer version supersedes
it. An uploaded image skips the paid comparison.

The owner-only task response includes reference status and the selected
candidate ID while the request waits. Image bytes stay on the private image
route. Ready images appear progressively. The user selects one to start
reconstruction. Requesting another set preserves the selected saved STL.
