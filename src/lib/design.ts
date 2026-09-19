import type { MessageRow } from "./db";
import type { ModelChoice } from "./types";
import type { ChatResult, DesignContext } from "./designPrompt";
import { generateDesignWithOpenRouter, isOpenRouterConfigured } from "./openrouter";
import { generateDesignWithOpenAI, isOpenAIConfigured } from "./openai";
import { generateDesignWithQwen } from "./llm";
import { MODEL_CHOICES, type ModelChoiceInfo } from "./modelChoices";

export type { ModelChoice, ChatResult, DesignContext };
export { DEFAULT_MODEL, MODEL_CHOICES, isModelChoice } from "./modelChoices";

export function generateDesign(
  model: ModelChoice,
  history: MessageRow[],
  latestUserMessage: string,
  context: DesignContext
): Promise<ChatResult> {
  switch (model) {
    case "openrouter":
      return generateDesignWithOpenRouter(history, latestUserMessage, context);
    case "openai":
      return generateDesignWithOpenAI(history, latestUserMessage, context);
    case "qwen":
    default:
      return generateDesignWithQwen(history, latestUserMessage, context);
  }
}

export type ModelAvailability = ModelChoiceInfo & {
  available: boolean;
  unavailableReason: string | null;
};

/**
 * Which model choices this deployment can actually serve.
 *
 * The frontier routes need API keys, so the UI shows them as unavailable rather
 * than letting a request fail at send time. The cluster model is always
 * reachable in-cluster and keyless.
 */
export function modelAvailability(): ModelAvailability[] {
  return MODEL_CHOICES.map((choice) => {
    if (choice.value === "openrouter" && !isOpenRouterConfigured()) {
      return {
        ...choice,
        available: false,
        unavailableReason: "Set STL_HUB_KEY (or OPENROUTER_API_KEY) to enable.",
      };
    }
    if (choice.value === "openai" && !isOpenAIConfigured()) {
      return {
        ...choice,
        available: false,
        unavailableReason: "Set OPENAI_KEY (or OPENAI_API_KEY) to enable.",
      };
    }
    return { ...choice, available: true, unavailableReason: null };
  });
}

/** Falls back to qwen when the stored choice is not serviceable here. */
export function resolveModel(requested: ModelChoice): {
  model: ModelChoice;
  fellBackFrom: ModelChoice | null;
} {
  const info = modelAvailability().find((m) => m.value === requested);
  // Unknown counts as unavailable. A stored value nothing serves used to pass
  // straight through and fall to the default inside generateDesign — silently,
  // with the response still naming the model that was never used.
  if (!info || !info.available) {
    return { model: "qwen", fellBackFrom: requested };
  }
  return { model: requested, fellBackFrom: null };
}
