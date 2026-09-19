/**
 * The cluster text model's endpoint and name, in ONE place.
 *
 * These were previously defaulted separately: llm.ts sent requests to
 * `qwen2.5:7b` while the model menu labelled the same choice `gpt-oss:20B`, so a
 * deployment relying on built-in defaults told users they had picked one model
 * and sent their prompts to another.
 *
 * The two defaults are a PAIR. The default endpoint is the qwen pool, and
 * `qwen2.5:7b` is the only model present on all four of its members — point at a
 * different model and you must point at an endpoint that actually carries it
 * (see docs/cluster-integration.md).
 */
export const OLLAMA_BASE_URL = (
  process.env.OLLAMA_BASE_URL ?? "http://ollama-qwen-pool.ollama.svc.cluster.local:11434/v1"
).replace(/\/+$/, "");

export const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "qwen2.5:7b";
