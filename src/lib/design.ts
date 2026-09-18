import type { MessageRow } from "./db";
import type { ModelChoice } from "./types";
import type { ChatResult } from "./claude";
import { generateDesignWithClaude } from "./claude";
import { generateDesignWithQwen } from "./llm";

export type { ModelChoice };
export { DEFAULT_MODEL, MODEL_CHOICES, isModelChoice } from "./modelChoices";

export function generateDesign(
  model: ModelChoice,
  history: MessageRow[],
  latestUserMessage: string,
  context: { previousScad?: string | null; previousError?: string | null }
): Promise<ChatResult> {
  return model === "claude"
    ? generateDesignWithClaude(history, latestUserMessage, context)
    : generateDesignWithQwen(history, latestUserMessage, context);
}
