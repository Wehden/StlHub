/**
 * The cluster text model's endpoint and name, in ONE place.
 *
 * These were previously defaulted separately: llm.ts sent requests to
 * `qwen2.5:7b` while the model menu labelled the same choice `gpt-oss:20B`, so a
 * deployment relying on built-in defaults told users they had picked one model
 * and sent their prompts to another.
 *
 * The text pool carries qwen3.5:9b-q4_K_M on each member (verified 2026-10-15).
 * Vision uses dedicated GPU/CPU services instead of this pool.
 */
export const OLLAMA_BASE_URL = (
  process.env.OLLAMA_BASE_URL ?? "http://ollama-qwen-pool.ollama.svc:11434/v1"
).replace(/\/+$/, "");

export const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "qwen3.5:9b-q4_K_M";
