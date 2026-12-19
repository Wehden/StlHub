# Design model selection

The landing page and project page offer **Select best available** and exact OpenRouter vision models. This selector applies to the parametric design role (text/OpenSCAD generation, including a supplied image). Reference image generation, reconstruction and the existing visual review service keep their separate configuration.

“Best” means the first compatible account-eligible model in an operator's ordered preference policy. It is not a benchmark claim. Newly listed models become exact choices, never automatically enter the preference list. The UI shows the selected model and reason; each completed response and version retains that information even when the project's next-run choice changes.

## Default and configuration

New projects default to `auto`; `DEFAULT_MODEL_CHOICE` may select `auto`, an existing provider choice, or `openrouter:author/model`. Existing projects retain `qwen`, `openrouter` or `openai`. The legacy `openrouter` choice continues to follow `OPENROUTER_MODEL`; choose an exact catalogue entry to pin a slug.

Without `DESIGN_MODEL_POLICY`, Auto only considers `OPENROUTER_MODEL` (or the existing application default). Its catalogue prices become the per-unit routing caps for that run. This preserves the deployment's preferred model without inventing a quality ranking. It does not freeze prices across catalogue refreshes. If that baseline is absent or has unknown prices, OpenRouter selection fails closed until an operator sets explicit caps.

For a fixed price ceiling and multiple preferred candidates, configure `DESIGN_MODEL_POLICY` as JSON:

```json
{
  "id": "stl-design-v1",
  "preferredModelIds": ["author/preferred-model", "author/approved-alternative"],
  "maxPrice": { "prompt": 3, "completion": 15, "image": 0.01, "request": 0 }
}
```

These slugs and amounts are illustrative, not production recommendations. Use eligible model IDs and explicitly approved caps. `prompt` and `completion` are USD per million tokens; `image` and `request` are USD per image/request. All four caps are required, finite and nonnegative. Change `id` when revising policy. Exact choices obey the same caps, but need not be ranked. Models with missing/invalid token rates, explicitly invalid surcharges, or missing `max_tokens` support cannot be selected. Omitted separate image/request surcharges use zero routing caps; image input tokens still incur the prompt token rate. Output is limited to the smaller of 8192 tokens and the advertised completion limit. These are per-unit limits, not a total-dollar budget or account credit check.

OpenRouter settings remain `STL_HUB_KEY` / `OPENROUTER_API_KEY` and `OPENROUTER_BASE_URL`. Only authenticated `/models/user` supplies eligibility. Public model lists are never a substitute. The server requires image input and text output for Auto and exact VLM choices, and requires endpoint support for all sent parameters. It sends temperature only when advertised and enforces the caps with `provider.max_price`.

The direct OpenAI option stays separate. Vision capability is declared for the exact built-in `gpt-5.2` default; operators overriding `OPENAI_MODEL` must explicitly list an image-capable exact model in comma-separated `OPENAI_VISION_MODELS`. Unverified direct models cannot silently receive an image as text. The explicitly labelled cluster text option can continue using the existing written image description.

## Outages and attribution

The process-local cache is scoped by a hash of the base URL and credential. It holds no disk secrets, coalesces concurrent fetches, refreshes after five minutes, and retries failed refreshes after 30 seconds. Transient failures can use the last successful catalogue for at most 30 minutes, visibly marked stale. A restart requires a fresh catalogue. HTTP 401/403 discards prior eligibility immediately. Empty successful catalogues replace prior results. A cold or expired cache disables OpenRouter selection; it never falls back to the public catalogue or cluster text model. Project responses are private/no-store and health probes do not call OpenRouter.

Auto skips incompatible/unavailable/over-cap candidates before making one design request, recording that decision. Account policy eligibility does not guarantee inference success. A rejected, rate-limited, failed or timed-out inference returns an error with **no automatic model retry**; it cannot silently downgrade vision or spend again on a different model. Same-model provider routing remains subject to price and parameter constraints. An operator can configure alternative candidates; the user can choose another model after a failure.

Projects store selection mode/provider/exact slug alongside the existing selector value. Nullable provenance on messages and generations leaves historical attribution unknown instead of inventing it. `design_runs` records resolution before inference and its completed/failed status; an interrupted process can leave `running`, which is not retried. Provenance contains requested choice, exact requested model ID, returned model ID when supplied, provider, policy ID/reason, catalogue timestamp and stale status. Neither keys nor upstream error bodies are stored. Existing completed results are never re-resolved.

Schema changes are additive and transactional. Do not run an older application image against a database after selecting Auto or an exact model: the older startup migration rewrites unknown choices. Back up the database before rollout; rollback should restore a compatible database snapshot. No production migration or deployment was performed during this implementation.

## Verification

`npm test` compiles the existing TypeScript modules into ignored `.test-build` output and runs Node's built-in test runner. It mocks every network/inference call, geometry rendering and the independent vision service, and uses a temporary SQLite database. The app CI script includes it between lint and build. No new package dependencies were introduced.

Checks cover modality/eligibility filtering, deterministic policy, compatible but unranked models, budgets, missing/stale/revoked catalogues, cache scope/coalescing, legacy migration and repeated startup, API selection persistence, exact request parameters, no runtime model retry, and immutable attribution through chat, parametric generation and image routes.

Future ranking changes should use separately authorized evaluations of CAD compile validity, rendered geometry fidelity, useful critique, latency and cost per successful result. No paid benchmarking is part of this feature.

Sources: [account-filtered catalogue](https://openrouter.ai/docs/api/api-reference/models/list-models-filtered-by-user-provider-preferences-privacy-settings-and-guardrails), [model metadata](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties), [provider parameter support](https://openrouter.ai/docs/guides/routing/provider-selection#requiring-providers-to-support-all-parameters), [provider price caps](https://openrouter.ai/docs/guides/routing/provider-selection#max-price).

### Local verification — 2026-10-04

Based on upstream `0ed5d16` in an isolated branch. Node v26.3.1 / Python 3.14.6 on this executor:

- `npm ci --ignore-scripts`: passed, unchanged lockfile; npm reported 6 existing dependency audit findings (5 high, 1 critical).
- `npm run lint`: passed.
- `npm test`: 17 passed, 0 failed; includes three request routes and selector/provenance rendering.
- `npx tsc --noEmit`: passed.
- `npm run build -- --webpack`: passed, production pages and routes generated.
- `bash scripts/ci/mesh-checks.sh`: 15 passed, 1 skipped. The existing voxel-remesh test skipped because remeshing returned 12 bodies for one input shell.
- `git diff --check`: passed.
- `bash scripts/ci/app-checks.sh`: installation, lint and mocked tests passed; the default Turbopack build could not bind an internal worker port (`Operation not permitted`). The subsequent supported webpack build passed without changing build configuration. The script's final typecheck was therefore run separately.

No live account catalogue or paid model request was used for verification. The Node 22 CI lane still needs its normal run. No push, PR, merge or deployment was performed.

### Browser verification — 2026-10-04

The supported Codex in-app browser exercised the production webpack build against a disposable SQLite database and a fetch interceptor that rejects all unrecognized outbound requests. The test server bound only to loopback, with dummy process-local provider settings. The normal sandbox blocked listening; the standard approved execution escalation allowed the loopback server.

- Created a project with Auto; saw the configured preference and exact returned model revision.
- Changed to an exact model, reloaded, and sent another request: the choice persisted and the new answer named that exact model. The earlier answer retained its original attribution.
- Opened an existing fixture project, changed it to Auto and reloaded: the selection persisted and historical attribution remained unchanged.
- Advanced the fixture clock beyond the refresh interval and simulated HTTP 500: the selector displayed cached eligibility and refresh failure.
- Advanced beyond the stale limit: Auto became unavailable, kept its saved value, and an attempted request failed without an inference call.
- Recovered the catalogue without the preferred model: Auto selected the configured alternative and explained the skipped model; a new compatible model remained unranked.
- Simulated inference HTTP 503: the UI showed an explicit failure; the request log confirmed one inference attempt and no model retry.
- Removed a saved exact model from the catalogue: its unavailable choice stayed selected, the history stayed intact, and a new request failed without substitution or inference.

The browser run made exactly three mocked inference calls (two successful responses and one simulated 503). Geometry rendering and paid/live inference were not exercised by this smoke test. Screenshot evidence was saved in the task workspace `ui-verification/`; no production data, credentials or CI configuration was changed.


## Current Gemini chat choices

The deployment default is Gemini 4 Carbon. The quick selector also exposes
Carbon, Neon, Hydrogen, and Argon when returned by the account catalogue;
unavailable choices stay disabled. Other providers remain under Browse all models.
Exact stored model selections remain unchanged. The legacy Deployment default
selection follows the current deployment configuration.

The deployed `gemini-4-chat-v1` policy prefers Carbon only and caps input at
$4/M tokens, output at $20/M tokens, image surcharge at $0.000004/image, and
request surcharge at zero. Explicit choices must satisfy the same policy caps.
There is no automatic substitute if Carbon is unavailable. This changes chat,
not the reference-image generator or the separate engineering-review policy.


Generated-image builds no longer ask users to select an image model from a
menu. They request three separate image proposals from Gemini Nano Banana 3,
GPT-5.4 Image 2, and Gemini 3 Pro Image, then wait for an explicit selection
before starting a single reconstruction. This comparison set is configured;
STL Hub has not established a quality ranking between these models. Interactive
chat retains its own model selector and the Carbon default described above.
