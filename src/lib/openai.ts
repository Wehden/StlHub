import { readCompletion, designOutputLimit } from "./completion";
import type { MessageRow } from "./db";
import {
  systemPromptFor,
  type ContentPart,
  buildUserPayload,
  extractScadCode,
  type ChatResult,
  type DesignContext,
} from "./designPrompt";

/**
 * Frontier models directly from OpenAI, as an alternative to going through
 * OpenRouter. Same OpenAI-compatible request shape, different key and host.
 */

const BASE_URL = (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, "");
// OPENAI_KEY is where this deployment keeps its key; OPENAI_API_KEY is honoured
// too, since that is the conventional name the SDKs look for.
const API_KEY = process.env.OPENAI_KEY ?? process.env.OPENAI_API_KEY;
// gpt-5.2 is the current top of the line (confirmed present in the provider
// catalogue 2026-09-17). Override with OPENAI_MODEL — which account has access
// to which model is not something this code can know.
const MODEL = process.env.OPENAI_MODEL ?? "gpt-5.2";
const TIMEOUT_MS = Number(process.env.OPENAI_TIMEOUT_MS ?? 600_000);

export function isOpenAIConfigured(): boolean {
  return Boolean(API_KEY);
}

export function openAIConfig() {
  return { baseUrl: BASE_URL, model: MODEL, configured: isOpenAIConfigured() };
}

// Content is a string for a plain turn, or OpenAI-style parts when a reference
// image rides along. Both providers accept the parts form.
type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
};

/**
 * One request, with a single retry that swaps the output-length parameter.
 *
 * The reasoning-era models reject `max_tokens` and require
 * `max_completion_tokens`; older ones do the reverse. Rather than hardcode a
 * model-family table that goes stale, send the newer name and fall back once if
 * the API objects. Temperature is deliberately not sent at all — several current
 * models only accept the default, and nothing here needs it tuned.
 */
async function post(body: Record<string, unknown>): Promise<Response> {
  return fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify(body),
    // The deadline covers reading the body, not only receiving headers.
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** Unknown overrides use the provider default unless their output ceiling is
 * explicitly configured. Never assign the default model's capacity to an alias. */
function outputLimit(): number | undefined {
  const capacity = process.env.OPENAI_MODEL_MAX_OUTPUT_TOKENS;
  if (capacity !== undefined) {
    const maxOutput = Number(capacity);
    if (!Number.isInteger(maxOutput) || maxOutput < 1)
      throw new Error("OPENAI_MODEL_MAX_OUTPUT_TOKENS must be a positive integer for OPENAI_MODEL.");
    return designOutputLimit({ maxOutput });
  }
  return MODEL === "gpt-5.2" ? designOutputLimit({ maxOutput: 32768 }) : undefined;
}

async function callOpenAI(messages: ChatMessage[]) {
  if (!API_KEY) {
    throw new Error(
      "No OpenAI key is set (OPENAI_KEY or OPENAI_API_KEY), so the OpenAI model is unavailable."
    );
  }

  const limit = outputLimit();
  let res: Response;
  try {
    res = await post({ model: MODEL, messages, ...(limit === undefined ? {} : { max_completion_tokens: limit }) });
  } catch (err) {
    if (err instanceof Error && ["AbortError", "TimeoutError"].includes(err.name)) {
      throw new Error("The OpenAI request timed out.");
    }
    throw new Error(`Failed to reach OpenAI: ${(err as Error).message}`);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    // Retry once with the legacy parameter name if that is what it objected to.
    if (res.status === 400 && limit !== undefined &&
        /unsupported_parameter|unsupported parameter|not supported/i.test(body) &&
        /max_completion_tokens/i.test(body)) {
      res = await post({ model: MODEL, messages, max_tokens: limit });
      if (!res.ok) {
        const retryBody = await res.text().catch(() => "");
        throw new Error(`OpenAI request failed (${res.status}): ${retryBody.slice(0, 300)}`);
      }
    } else {
      throw new Error(`OpenAI request failed (${res.status}): ${body.slice(0, 300)}`);
    }
  }

  const data = await res.json();
  if (data?.error) {
    throw new Error(`OpenAI returned an error: ${String(data.error?.message ?? data.error)}`);
  }
  return readCompletion(data, "OpenAI");
}

export async function generateDesignWithOpenAI(
  history: MessageRow[],
  latestUserMessage: string,
  context: DesignContext
): Promise<ChatResult> {
  const messages: ChatMessage[] = [
    { role: "system", content: systemPromptFor(context) },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: buildUserPayload(latestUserMessage, context) },
  ];

  const { text: assistantText, diagnostics } = await callOpenAI(messages);
  return { assistantText, scadCode: extractScadCode(assistantText), diagnostics };
}
