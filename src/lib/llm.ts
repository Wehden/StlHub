import type { MessageRow } from "./db";

const BASE_URL = process.env.OLLAMA_BASE_URL ?? "https://ollama.wehden.com/v1";
const MODEL = process.env.OLLAMA_MODEL ?? "qwen2.5:7b";
const API_KEY = process.env.LAMINAR_KEY;
const TIMEOUT_MS = 120_000;

const SYSTEM_PROMPT = `You are the design assistant inside STL.Hub, a tool that turns chat requests into 3D-printable STL files.

You design parts by writing OpenSCAD source code. Every reply MUST follow this exact format:
1. A short (1-3 sentence) plain-English summary of the design or the change you made.
2. Exactly one fenced code block that starts with the line \`\`\`openscad and ends with \`\`\`, containing the COMPLETE, self-contained, current OpenSCAD source for the model. Always emit the full script (never a diff/patch) — it fully replaces the previous version.

Rules for the OpenSCAD code:
- Use millimeters as the unit.
- Set a reasonable $fn (e.g. 32-64) on round shapes so renders stay fast; avoid values above 200.
- Keep the design manifold/printable (no self-intersections or zero-thickness walls) and reasonably sized (roughly 1mm-500mm per dimension) unless the user asks otherwise.
- When the user asks to change an existing design, start from the previous script (given in the conversation) and modify it, keeping parts they didn't ask to change.
- If a previous attempt failed to compile and the error message is shown to you, fix the reported issue.
- Never include more than one code block, and never wrap the explanation text in the code block.`;

export type ChatResult = {
  assistantText: string;
  scadCode: string | null;
};

function extractScadCode(text: string): string | null {
  const match = text.match(/```openscad\s*\n([\s\S]*?)```/i) ?? text.match(/```\s*\n([\s\S]*?)```/);
  return match ? match[1].trim() : null;
}

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

async function callOllama(messages: ChatMessage[]): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {}),
      },
      body: JSON.stringify({
        model: MODEL,
        messages,
        temperature: 0.4,
        max_tokens: 4096,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("The Ollama request timed out.");
    }
    throw new Error(`Failed to reach the Ollama endpoint: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Ollama request failed (${res.status}): ${body.slice(0, 300)}`);
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Ollama returned an empty response.");
  }
  return content;
}

export async function generateDesignWithQwen(
  history: MessageRow[],
  latestUserMessage: string,
  context: { previousScad?: string | null; previousError?: string | null }
): Promise<ChatResult> {
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...history.map((m) => ({ role: m.role, content: m.content })),
  ];

  let userContent = latestUserMessage;
  if (context.previousError) {
    userContent += `\n\n(The previous OpenSCAD script failed to compile with this error — please fix it:\n${context.previousError}\n\nPrevious script:\n${context.previousScad ?? ""})`;
  }
  messages.push({ role: "user", content: userContent });

  const assistantText = await callOllama(messages);
  return {
    assistantText,
    scadCode: extractScadCode(assistantText),
  };
}
