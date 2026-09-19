import type { MessageRow } from "./db";
import type { ModelChoice } from "./types";
import type { ChatResult, DesignContext } from "./designPrompt";
import { generateDesignWithOpenRouter, isOpenRouterConfigured } from "./openrouter";
import { generateDesignWithOpenAI, isOpenAIConfigured } from "./openai";
import { generateDesignWithQwen } from "./llm";
import { MODEL_CHOICES, type ModelChoiceInfo } from "./modelChoices";

export type { ModelChoice, ChatResult, DesignContext };
export { DEFAULT_MODEL, MODEL_CHOICES, isModelChoice } from "./modelChoices";

/**
 * Which choices can be handed the reference image itself.
 *
 * The cluster choice runs gpt-oss:20B, which is text-only, so it keeps getting
 * the VLM's written brief. The frontier choices default to models that read
 * images natively (anthropic/claude-sonnet-5, gpt-5.2) — and if OPENROUTER_MODEL
 * is pointed at a text-only slug, the provider ignores the image part rather
 * than failing, which is why this is a property of the route and not a probe.
 */
const CAN_SEE: ReadonlySet<ModelChoice> = new Set<ModelChoice>(["openrouter", "openai"]);

export function canSeeImages(model: ModelChoice): boolean {
  return CAN_SEE.has(model);
}

export function generateDesign(
  model: ModelChoice,
  history: MessageRow[],
  latestUserMessage: string,
  context: DesignContext
): Promise<ChatResult> {
  // A blind model must not be told an image is "attached to this message", so
  // drop it here and let buildUserContent fall back to the written brief.
  const scoped: DesignContext = canSeeImages(model)
    ? context
    : { ...context, referenceImage: null };

  switch (model) {
    case "openrouter":
      return generateDesignWithOpenRouter(history, latestUserMessage, scoped);
    case "openai":
      return generateDesignWithOpenAI(history, latestUserMessage, scoped);
    case "qwen":
    default:
      return generateDesignWithQwen(history, latestUserMessage, scoped);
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
