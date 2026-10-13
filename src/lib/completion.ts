import type { CatalogueModel } from "./modelCatalogue";

export type CompletionDiagnostics = {
  requestId: string | null;
  model: string | null;
  provider: string | null;
  finishReason: string | null;
  nativeFinishReason: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  contentCharacters: number;
  refusal: boolean;
  inputMessages?: number;
  inputTextCharacters?: number;
  inputImages?: number;
  outputLimit?: number;
};
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}
function text(value: unknown): string | null {
  return typeof value === "string" ? value.slice(0, 160) : null;
}
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export class CompletionError extends Error {
  constructor(message: string, readonly diagnostics: CompletionDiagnostics) {
    super(message);
    this.name = "CompletionError";
  }
}

/** Output allowance is distinct from the model's input context window. */
export function designOutputLimit(model: Pick<CatalogueModel, "maxOutput">) {
  const configured = Number(process.env.DESIGN_MAX_OUTPUT_TOKENS ?? 32768);
  if (!Number.isInteger(configured) || configured < 1) throw new Error("DESIGN_MAX_OUTPUT_TOKENS must be a positive integer.");
  return Math.min(configured, model.maxOutput);
}

export function requestContextStats(messages: readonly { content: unknown }[]) {
  let inputTextCharacters = 0, inputImages = 0;
  for (const message of messages) {
    if (typeof message.content === "string") inputTextCharacters += message.content.length;
    else if (Array.isArray(message.content)) for (const part of message.content) {
      if (part?.type === "text" && typeof part.text === "string") inputTextCharacters += part.text.length;
      if (part?.type === "image_url") inputImages++;
    }
  }
  return { inputMessages: messages.length, inputTextCharacters, inputImages };
}

export function completionDiagnostics(body: unknown, provider: string) {
  const data = object(body);
  const choice = object(Array.isArray(data.choices) ? data.choices[0] : undefined);
  const message = object(choice.message), usage = object(data.usage);
  const content = typeof message.content === "string" ? message.content : "";
  return {
    requestId: text(data.id), model: text(data.model), provider: text(data.provider) ?? provider,
    finishReason: text(choice.finish_reason), nativeFinishReason: text(choice.native_finish_reason),
    promptTokens: count(usage.prompt_tokens), completionTokens: count(usage.completion_tokens),
    reasoningTokens: count(object(usage.completion_tokens_details).reasoning_tokens),
    contentCharacters: content.length, refusal: Boolean(message.refusal),
  } satisfies CompletionDiagnostics;
}

/** Only inspect final content and numeric metadata; never store hidden reasoning. */
export function readCompletion(body: unknown, provider: string) {
  const data = object(body);
  const choice = object(Array.isArray(data.choices) ? data.choices[0] : undefined);
  const message = object(choice.message);
  const content = typeof message.content === "string" ? message.content : "";
  const diagnostics = completionDiagnostics(body, provider);
  const suffix = ` (finish=${diagnostics.finishReason ?? "unknown"}, output=${diagnostics.completionTokens ?? "unknown"}, reasoning=${diagnostics.reasoningTokens ?? "unknown"}, request=${diagnostics.requestId ?? "unknown"}).`;
  if (diagnostics.finishReason === "length")
    throw new CompletionError(`${provider} exhausted the shared reasoning/output budget before completing the answer. No incomplete model was saved.${suffix}`, diagnostics);
  if (diagnostics.refusal || diagnostics.finishReason === "content_filter")
    throw new CompletionError(`${provider} declined this request. No substitute model was generated.${suffix}`, diagnostics);
  if (!content.trim() || ["error", "tool_calls"].includes(diagnostics.finishReason ?? ""))
    throw new CompletionError(`${provider} returned no usable final answer.${suffix}`, diagnostics);
  return { text: content, diagnostics };
}
