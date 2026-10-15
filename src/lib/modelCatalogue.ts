import { createHash } from "node:crypto";

export type PriceCaps = { prompt: number; completion: number; image: number; request: number };
export type CatalogueModel = {
  id: string;
  name: string;
  vision: boolean;
  parameters: string[];
  maxOutput: number;
  reasoning?: { defaultEnabled: boolean; efforts: string[] | null; supportsMaxTokens: boolean };
  prices: PriceCaps | null;
};
export type Catalogue = {
  models: CatalogueModel[];
  fetchedAt: number | null;
  stale: boolean;
  error: string | null;
};

export function routerConfig() {
  return {
    baseUrl: (process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1").replace(/\/+$/, ""),
    key: process.env.STL_HUB_KEY ?? process.env.OPENROUTER_API_KEY ?? "",
    model: process.env.OPENROUTER_MODEL ?? "anthropic/claude-sonnet-5",
  };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function price(value: unknown): number | null {
  if ((typeof value !== "string" && typeof value !== "number") || (typeof value === "string" && value.trim() === "")) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function parseCatalogue(body: unknown): CatalogueModel[] {
  const data = record(body).data;
  if (!Array.isArray(data)) throw new Error("Invalid model catalogue.");
  const models = new Map<string, CatalogueModel>();
  for (const item of data) {
    const m = record(item);
    const architecture = record(m.architecture);
    if (typeof m.id !== "string" || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]+$/.test(m.id) || m.id.length > 189) continue;
    if (!Array.isArray(architecture.output_modalities) || !architecture.output_modalities.includes("text")) continue;
    const parameters = Array.isArray(m.supported_parameters) ? m.supported_parameters.filter((p): p is string => typeof p === "string") : [];
    const p = record(m.pricing);
    const prompt = price(p.prompt);
    const completion = price(p.completion);
    // Token-priced vision models can omit separate image/request surcharges.
    // A missing surcharge becomes a zero *routing cap*, not a claim that image
    // tokens are free. provider.max_price still rejects more expensive endpoints.
    // Explicit invalid/null prices and missing token rates continue to fail closed.
    const image = p.image === undefined ? 0 : price(p.image);
    const request = p.request === undefined ? 0 : price(p.request);
    // Token units match provider.max_price (USD per million tokens).
    let prices = prompt !== null && completion !== null && image !== null && request !== null
      ? { prompt: prompt * 1e6, completion: completion * 1e6, image, request } : null;
    if (prices && !Object.values(prices).every(Number.isFinite)) prices = null;
    // Batch variants can appear in the catalogue but cannot run on chat/completions.
    if (m.id.endsWith(":batch")) continue;
    const reasoning = record(m.reasoning);
    const output = record(m.top_provider).max_completion_tokens;
    models.set(m.id, {
      id: m.id,
      name: typeof m.name === "string" ? m.name.slice(0, 160) : m.id,
      vision: Array.isArray(architecture.input_modalities) && architecture.input_modalities.includes("image"),
      parameters,
      maxOutput: typeof output === "number" && Number.isFinite(output) && output >= 1 ? Math.floor(output) : 8192,
      prices,
      reasoning: m.reasoning ? {
        defaultEnabled: reasoning.default_enabled === true || reasoning.mandatory === true,
        efforts: reasoning.supported_efforts === null ? null : Array.isArray(reasoning.supported_efforts)
          ? reasoning.supported_efforts.filter((e): e is string => typeof e === "string") : [],
        supportsMaxTokens: reasoning.supports_max_tokens === true,
      } : undefined,
    });
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
}

type Entry = { snapshot?: Catalogue; retryAt: number; pending?: Promise<Catalogue> };

// Process-local only: credentials are hashed for isolation, never persisted or returned.
// Injectable clock/fetch lets expiry, isolation and outages be verified without any API traffic.
export function createCatalogueCache(fetcher: typeof fetch = fetch, now = Date.now) {
  const entries = new Map<string, Entry>();
  return async (config = routerConfig()): Promise<Catalogue> => {
    const unavailable = (error: string): Catalogue => ({ models: [], fetchedAt: null, stale: false, error });
    if (!config.key) return unavailable("OpenRouter key is not configured.");
    const scope = createHash("sha256").update(config.baseUrl).update("\0").update(config.key).digest("hex");
    let entry = entries.get(scope);
    if (!entry) {
      if (entries.size >= 8) entries.delete(entries.keys().next().value!);
      entry = { retryAt: 0 };
      entries.set(scope, entry);
    }
    const age = entry.snapshot?.fetchedAt == null ? Infinity : now() - entry.snapshot.fetchedAt;
    if (entry.snapshot && age < 5 * 60_000) return entry.snapshot;
    if (entry.pending) return entry.pending;
    const lastKnown = () => entry.snapshot && age < 30 * 60_000
      ? { ...entry.snapshot, stale: true, error: "Catalogue refresh failed; using cached eligibility (under 30 minutes old)." }
      : unavailable("Model catalogue unavailable. Try again shortly; no model was substituted.");
    if (now() < entry.retryAt) return lastKnown();
    const current = entry;
    current.pending = (async () => {
      try {
        const response = await fetcher(`${config.baseUrl}/models/user`, {
          headers: { Authorization: `Bearer ${config.key}` },
          cache: "no-store",
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
          // Revoked credentials/guardrails must not keep their previous eligibility alive.
          if (response.status === 401 || response.status === 403) current.snapshot = undefined;
          throw new Error("Catalogue request failed.");
        }
        const snapshot: Catalogue = { models: parseCatalogue(await response.json()), fetchedAt: now(), stale: false, error: null };
        current.snapshot = snapshot;
        current.retryAt = 0;
        return snapshot;
      } catch {
        current.retryAt = now() + 30_000;
        return lastKnown();
      } finally {
        current.pending = undefined;
      }
    })();
    return current.pending;
  };
}

export const getModelCatalogue = createCatalogueCache();

export type SelectionPolicy = { id: string; preferredModelIds: string[]; maxPrice: PriceCaps };

export function selectionPolicy(catalogue: Catalogue, baseline = routerConfig().model, raw = process.env.DESIGN_MODEL_POLICY): SelectionPolicy {
  if (raw) {
    let parsed: Record<string, unknown>;
    try { parsed = record(JSON.parse(raw)); } catch { throw new Error("DESIGN_MODEL_POLICY must be valid JSON."); }
    const caps = record(parsed.maxPrice);
    const ids = parsed.preferredModelIds;
    if (typeof parsed.id !== "string" || !parsed.id.trim() || !Array.isArray(ids) || !ids.length ||
      !ids.every(id => typeof id === "string" && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]+$/.test(id)) ||
      !["prompt", "completion", "image", "request"].every(k => typeof caps[k] === "number" && price(caps[k]) !== null)) {
      throw new Error("DESIGN_MODEL_POLICY needs an id, ordered preferredModelIds and nonnegative prompt/completion/image/request maxPrice caps.");
    }
    return { id: parsed.id.trim(), preferredModelIds: [...new Set(ids as string[])],
      maxPrice: { prompt: caps.prompt as number, completion: caps.completion as number, image: caps.image as number, request: caps.request as number } };
  }
  const prices = catalogue.models.find(m => m.id === baseline)?.prices;
  if (!prices) throw new Error("Configure DESIGN_MODEL_POLICY with explicit price caps: the deployment baseline has no eligible pricing.");
  return { id: "deployment-baseline-v1", preferredModelIds: [baseline], maxPrice: prices };
}

export function withinBudget(model: CatalogueModel, caps: PriceCaps): boolean {
  return model.prices !== null && (Object.keys(caps) as (keyof PriceCaps)[]).every(k => model.prices![k] <= caps[k]);
}

export function selectPreferred(catalogue: Catalogue, policy: SelectionPolicy): { model: CatalogueModel; reason: string } {
  const skipped: string[] = [];
  for (const id of policy.preferredModelIds) {
    const model = catalogue.models.find(m => m.id === id);
    if (!model || !model.vision || !model.parameters.includes("max_tokens") || !withinBudget(model, policy.maxPrice)) {
      skipped.push(id);
      continue;
    }
    return { model, reason: `First eligible vision model in configured policy ${policy.id}.${skipped.length ? ` Skipped unavailable, incompatible or over-budget choices: ${skipped.join(", ")}.` : ""}${catalogue.stale ? " Cached eligibility; refresh failed." : ""}` };
  }
  throw new Error("No preferred vision model is eligible within the configured price caps. Choose an available model or revise the policy.");
}
