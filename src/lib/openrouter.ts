import type { MessageRow } from "./db";
import {
  SYSTEM_PROMPT,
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

const BASE_URL = (process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1").replace(
  /\/+$/,
  ""
);
// Any OpenRouter slug works; override with OPENROUTER_MODEL to switch provider
// or model without touching code.
const MODEL = process.env.OPENROUTER_MODEL ?? "anthropic/claude-sonnet-5";
// STL_HUB_KEY is where this deployment keeps its OpenRouter key; OPENROUTER_API_KEY
// is honoured too so the module works with the conventional name.
const API_KEY = process.env.STL_HUB_KEY ?? process.env.OPENROUTER_API_KEY;
const TIMEOUT_MS = Number(process.env.OPENROUTER_TIMEOUT_MS ?? 180_000);
// OpenRouter attributes traffic with these; both are optional.
const REFERER = process.env.OPENROUTER_REFERER;
const TITLE = process.env.OPENROUTER_TITLE ?? "STL.Hub";

export function isOpenRouterConfigured(): boolean {
  return Boolean(API_KEY);
}

// Content is a string for a plain turn, or OpenAI-style parts when a reference
// image rides along. Both providers accept the parts form.
type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
};

async function callOpenRouter(messages: ChatMessage[]): Promise<string> {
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
        model: MODEL,
        messages,
        temperature: 0.4,
        max_tokens: 8192,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("The OpenRouter request timed out.");
    }
    throw new Error(`Failed to reach OpenRouter: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`OpenRouter request failed (${res.status}): ${body.slice(0, 300)}`);
  }

  const data = await res.json();
  // OpenRouter surfaces upstream provider failures as a 200 with an error body.
  if (data?.error) {
    throw new Error(`OpenRouter returned an error: ${String(data.error?.message ?? data.error)}`);
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("OpenRouter returned an empty response.");
  }
  return content;
}

export async function generateDesignWithOpenRouter(
  history: MessageRow[],
  latestUserMessage: string,
  context: DesignContext
): Promise<ChatResult> {
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: buildUserPayload(latestUserMessage, context) },
  ];

  const assistantText = await callOpenRouter(messages);
  return { assistantText, scadCode: extractScadCode(assistantText) };
}

export function openRouterConfig() {
  return { baseUrl: BASE_URL, model: MODEL, configured: isOpenRouterConfigured() };
}
