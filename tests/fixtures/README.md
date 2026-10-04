# Regression evidence

`openrouter-token-priced-vision.json` contains only the model metadata used by
selection, captured from a successful, read-only `/api/v1/models/user` response
on 2026-10-04. No credentials, prompts, account identifiers or project data are
included. The model returned token rates but omitted `image` and `request`.
Previously this made `prices` null and rejected the default policy. Tests retain
those omissions and verify Auto resolution and the outgoing provider caps.

Omitted separate surcharges now produce zero routing caps for the default
policy. This does not make image tokens free: they remain covered by the prompt
token rate. Explicit malformed surcharges and missing/invalid token rates still
fail closed. OpenRouter enforces the submitted maximum prices at routing time:
https://openrouter.ai/docs/guides/routing/provider-selection#max-price

`db-startup-worker.cjs` imports the actual database module after an IPC barrier.
The regression suite starts 17 workers against a fresh shared database, matching
the page-data worker count in failed main CI run 37183128017. It also retains a
rollback-journal read lock to exercise contention, checks eventual startup after
release, bounded retry exhaustion, restored busy timeout, read-only errors and
non-WAL refusal. All database contents are synthetic and temporary.

The observed failure was `SQLITE_BUSY` at `journal_mode = WAL`, before the schema
migration transaction. A `BEGIN IMMEDIATE` around migrations cannot protect that
earlier journal-mode transition. Startup now retries only that transition's
`SQLITE_BUSY` for up to five seconds and closes a failed connection. Schema
migration remains serialized with `BEGIN IMMEDIATE`; other errors still surface.
