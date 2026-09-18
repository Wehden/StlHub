import type { ModelChoice } from "./types";

export type { ModelChoice };

export const DEFAULT_MODEL: ModelChoice = "qwen";

export const MODEL_CHOICES: { value: ModelChoice; label: string; description: string }[] = [
  {
    value: "qwen",
    label: "Qwen2.5:7B (local)",
    description: "Self-hosted, fast, free. Best for simple primitives.",
  },
  {
    value: "claude",
    label: "Claude",
    description: "Stronger geometric reasoning, needs Claude Code CLI logged in.",
  },
];

export function isModelChoice(value: unknown): value is ModelChoice {
  return value === "qwen" || value === "claude";
}
