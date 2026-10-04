import type { ModelChoice } from "./types";

export type { ModelChoice };

/** New projects use the configured preference policy; existing selections stay put. */
function defaultModel(): ModelChoice {
  const configured = process.env.DEFAULT_MODEL_CHOICE;
  if (isModelChoice(configured)) {
    return configured;
  }
  return "auto";
}

export const DEFAULT_MODEL: ModelChoice = defaultModel();

export function isModelChoice(value: unknown): value is ModelChoice {
  return value === "auto" || value === "qwen" || value === "openrouter" || value === "openai" ||
    (typeof value === "string" && /^openrouter:[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]+$/.test(value) && value.length <= 200);
}

export function selectionFields(choice: ModelChoice) {
  return {
    model_policy: choice === "auto" ? "auto" : choice.startsWith("openrouter:") ? "exact" : "legacy",
    model_provider: choice === "auto" || choice.startsWith("openrouter:") ? "openrouter" : choice,
    model_id: choice.startsWith("openrouter:") ? choice.slice("openrouter:".length) : null,
  };
}
