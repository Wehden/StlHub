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

/** Reserve output space without increasing the shared token/spend ceiling. */
export function reasoningForDesign(model: CatalogueModel) {
  if (!model.parameters.includes("reasoning") || !model.reasoning?.defaultEnabled) return {};
  const info = model.reasoning;
  const effort = ["low", "minimal", "medium"].find(e => info.efforts === null || info.efforts.includes(e));
  if (effort) return { reasoning: { effort, exclude: true } };
  if (info.supportsMaxTokens && model.maxOutput >= 4096)
    return { reasoning: { max_tokens: Math.min(2048, Math.floor(model.maxOutput / 4)), exclude: true } };
  return {};
}

/** Only inspect final content and numeric metadata; never store hidden reasoning. */
export function readCompletion(body: unknown, provider: string) {
  const data = object(body);
  const choice = object(Array.isArray(data.choices) ? data.choices[0] : undefined);
  const message = object(choice.message), usage = object(data.usage);
  const content = typeof message.content === "string" ? message.content : "";
  const diagnostics: CompletionDiagnostics = {
    requestId: text(data.id), model: text(data.model), provider: text(data.provider) ?? provider,
    finishReason: text(choice.finish_reason), nativeFinishReason: text(choice.native_finish_reason),
    promptTokens: count(usage.prompt_tokens), completionTokens: count(usage.completion_tokens),
    reasoningTokens: count(object(usage.completion_tokens_details).reasoning_tokens),
    contentCharacters: content.length, refusal: Boolean(message.refusal),
  };
  const suffix = ` (finish=${diagnostics.finishReason ?? "unknown"}, output=${diagnostics.completionTokens ?? "unknown"}, reasoning=${diagnostics.reasoningTokens ?? "unknown"}, request=${diagnostics.requestId ?? "unknown"}).`;
  if (diagnostics.finishReason === "length")
    throw new CompletionError(`${provider} exhausted the shared reasoning/output budget before completing the answer. No incomplete model was saved.${suffix}`, diagnostics);
  if (diagnostics.refusal || diagnostics.finishReason === "content_filter")
    throw new CompletionError(`${provider} declined this request. No substitute model was generated.${suffix}`, diagnostics);
  if (!content.trim() || ["error", "tool_calls"].includes(diagnostics.finishReason ?? ""))
    throw new CompletionError(`${provider} returned no usable final answer.${suffix}`, diagnostics);
  return { text: content, diagnostics };
}
