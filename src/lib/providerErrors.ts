/** Bounded diagnostics: retain error codes/messages, never request headers or bodies. */
export function safeFailure(error: unknown): string {
  let message = error instanceof Error ? error.message : "The model request failed.";
  for (const name of ["STL_HUB_KEY", "OPENROUTER_API_KEY", "OPENAI_API_KEY", "OPENAI_KEY", "OLLAMA_API_KEY", "LAMINAR_KEY"]) {
    const key = process.env[name];
    if (key) message = message.split(key).join("[redacted]");
  }
  return message
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/sk-[\w-]+/g, "[redacted]")
    .slice(0, 700);
}

export function providerFailure(status: number, body: unknown): Error {
  const value = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const detail = value.error && typeof value.error === "object" ? value.error as Record<string, unknown> : value;
  const code = typeof detail.code === "string" || typeof detail.code === "number" ? String(detail.code) : "";
  const message = typeof detail.message === "string" ? detail.message : "No error detail supplied by provider.";
  return new Error(safeFailure(new Error(`OpenRouter failed (HTTP ${status}${code ? `, code ${code}` : ""}): ${message} No alternate model was called.`)));
}
