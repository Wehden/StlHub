import type { ModelChoice } from "./types";
import { OLLAMA_MODEL } from "./ollamaConfig";

export type { ModelChoice };

export const MODEL_CHOICE_VALUES: ModelChoice[] = ["qwen", "openrouter", "openai"];

/**
 * Default model for new projects.
 *
 * OpenRouter rather than the cluster's qwen2.5:7b: measured 2026-09-17, qwen
 * produced a `difference()` with a single child (a no-op) for a cube with a
 * through-hole, and a parse error for a hex prism. It is fine as a free fallback
 * but not as the default for work that has to compile.
 *
 * Settable per deployment via DEFAULT_MODEL_CHOICE, so changing it needs a
 * manifest edit rather than an image rebuild. If the chosen default is not
 * serviceable here (a missing API key), `resolveModel` in
 * design.ts falls back to qwen at request time.
 */
function defaultModel(): ModelChoice {
  const configured = process.env.DEFAULT_MODEL_CHOICE;
  if (configured === "qwen" || configured === "openrouter" || configured === "openai") {
    return configured;
  }
  return "openrouter";
}

export const DEFAULT_MODEL: ModelChoice = defaultModel();

export type ModelChoiceInfo = {
  value: ModelChoice;
  label: string;
  description: string;
};

export const MODEL_CHOICES: ModelChoiceInfo[] = [
  {
    value: "qwen",
    // Named from the SAME constant llm.ts sends, so the menu cannot claim one
    // model while requests go to another.
    label: `${OLLAMA_MODEL} (cluster)`,
    description: "Self-hosted on the cluster GPU. Free, no egress.",
  },
  {
    value: "openrouter",
    label: "Frontier (OpenRouter)",
    description: "Stronger geometric reasoning. Needs STL_HUB_KEY.",
  },
  {
    value: "openai",
    label: "Frontier (OpenAI direct)",
    description: "Straight to OpenAI rather than via OpenRouter. Needs OPENAI_KEY.",
  },
];

export function isModelChoice(value: unknown): value is ModelChoice {
  return value === "qwen" || value === "openrouter" || value === "openai";
}
