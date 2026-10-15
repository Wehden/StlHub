import { readCompletion, designOutputLimit, requestContextStats, type CompletionDiagnostics, CompletionError } from "./completion";
import { providerFailure } from "./providerErrors";
import type { MessageRow } from "./db";
import { routerConfig, type CatalogueModel, type PriceCaps } from "./modelCatalogue";
import {
  systemPromptFor,
  type ContentPart,
  buildUserPayload,
  extractScadCode,
  type ChatResult,
  type DesignContext,
} from "./designPrompt";

/**
 * Frontier models via OpenRouter.
 *
 * OpenRouter is OpenAI-compatible, so this is the same request shape as the
 * cluster's own endpoint — only the host and key differ.
 */

const TIMEOUT_MS = Number(process.env.OPENROUTER_TIMEOUT_MS ?? 600_000);
// OpenRouter attributes traffic with these; both are optional.
const REFERER = process.env.OPENROUTER_REFERER;
const TITLE = process.env.OPENROUTER_TITLE ?? "STL.Hub";

export function isOpenRouterConfigured(): boolean {
  return Boolean(routerConfig().key);
}

// Content is a string for a plain turn, or OpenAI-style parts when a reference
// image rides along. Both providers accept the parts form.
type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
};

export async function callOpenRouter(messages: ChatMessage[], model: CatalogueModel, maxPrice: PriceCaps, responseFormat?: object, maxOutput?: number): Promise<{ text: string; responseModelId: string | null; diagnostics: CompletionDiagnostics }> {
  const outputLimit = maxOutput === undefined ? designOutputLimit(model) : Math.min(maxOutput, model.maxOutput);
  const { baseUrl: BASE_URL, key: API_KEY } = routerConfig();
  if (!API_KEY) {
    throw new Error(
      "No OpenRouter key is set (STL_HUB_KEY or OPENROUTER_API_KEY), so the OpenRouter model is unavailable. Use the cluster Qwen model instead."
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`,
        ...(REFERER ? { "HTTP-Referer": REFERER } : {}),
        "X-Title": TITLE,
      },
      body: JSON.stringify({
        model: model.id,
        messages,
        ...(responseFormat ? { response_format: responseFormat } : {}),
        ...(model.parameters.includes("temperature") ? { temperature: 0.4 } : {}),
        max_tokens: outputLimit,
        provider: { require_parameters: true, max_price: maxPrice },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("The OpenRouter request timed out.");
    }
    throw new Error("Failed to reach OpenRouter. No alternate model was called.");
  }

  try {
    if (!res.ok) throw providerFailure(res.status, await res.json().catch(() => null));
    const data = await res.json();
    // Providers may return HTTP 200 with an error body.
    if (data?.error) throw providerFailure(res.status, data);
    const result = readCompletion(data, "OpenRouter");
    Object.assign(result.diagnostics, { ...requestContextStats(messages), outputLimit });
    return { ...result, responseModelId: typeof data.model === "string" ? data.model : null };
  } catch (error) {
    if (error instanceof CompletionError) Object.assign(error.diagnostics, {
      ...requestContextStats(messages), outputLimit,
    });
    if (controller.signal.aborted) throw new Error("The OpenRouter response timed out. No alternate model was called.");
    if (error instanceof SyntaxError) throw new Error(`OpenRouter returned an invalid response (HTTP ${res.status}).`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function generateDesignWithOpenRouter(
  history: MessageRow[],
  latestUserMessage: string,
  context: DesignContext,
  model: CatalogueModel,
  maxPrice: PriceCaps
): Promise<ChatResult & { responseModelId: string | null }> {
  const messages: ChatMessage[] = [
    { role: "system", content: systemPromptFor(context) },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: buildUserPayload(latestUserMessage, context) },
  ];

  const { text: assistantText, responseModelId, diagnostics } = await callOpenRouter(messages, model, maxPrice);
  return { assistantText, scadCode: extractScadCode(assistantText), responseModelId, diagnostics };
}

export function openRouterConfig() {
  const { baseUrl, model } = routerConfig();
  return { baseUrl, model, configured: isOpenRouterConfigured() };
}
