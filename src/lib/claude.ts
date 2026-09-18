import { spawn } from "node:child_process";
import type { MessageRow } from "./db";

const MODEL = "sonnet";
const TIMEOUT_MS = 120_000;

const SYSTEM_PROMPT = `You are the design assistant inside STL.Hub, a tool that turns chat requests into 3D-printable STL files.

You design parts by writing OpenSCAD source code. Every time you reply:
1. Give a short (1-3 sentence) plain-English summary of the design or the change you made.
2. Then include exactly one fenced code block labeled "openscad" containing the COMPLETE, self-contained, current OpenSCAD source for the model. Always emit the full script (never a diff/patch) — it fully replaces the previous version.

Rules for the OpenSCAD code:
- Use millimeters as the unit.
- Set a reasonable $fn (e.g. 32-64) on round shapes so renders stay fast; avoid values above 200.
- Keep the design manifold/printable (no self-intersections or zero-thickness walls) and reasonably sized (roughly 1mm-500mm per dimension) unless the user asks otherwise.
- When the user asks to change an existing design, start from the previous script (given in the conversation) and modify it, keeping parts they didn't ask to change.
- If a previous attempt failed to compile and the error message is shown to you, fix the reported issue.
- Do not wrap the explanation text itself in the code block, and do not add a second code block.`;

export type ChatResult = {
  assistantText: string;
  scadCode: string | null;
};

function extractScadCode(text: string): string | null {
  const match = text.match(/```openscad\s*\n([\s\S]*?)```/i) ?? text.match(/```\s*\n([\s\S]*?)```/);
  return match ? match[1].trim() : null;
}

function buildPrompt(
  history: MessageRow[],
  latestUserMessage: string,
  context: { previousScad?: string | null; previousError?: string | null }
): string {
  let prompt = "";
  if (history.length > 0) {
    prompt += "Conversation so far:\n\n";
    for (const m of history) {
      prompt += `${m.role === "user" ? "User" : "Assistant"}: ${m.content}\n\n`;
    }
  }
  prompt += `User: ${latestUserMessage}`;
  if (context.previousError) {
    prompt += `\n\n(The previous OpenSCAD script failed to compile with this error — please fix it:\n${context.previousError}\n\nPrevious script:\n${context.previousScad ?? ""})`;
  }
  return prompt;
}

function runClaudeCli(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "claude",
      [
        "-p",
        "--output-format",
        "json",
        "--system-prompt",
        SYSTEM_PROMPT,
        "--tools",
        "",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--safe-mode",
        "--model",
        MODEL,
      ],
      { stdio: ["pipe", "pipe", "pipe"] }
    );

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Claude CLI timed out."));
    }, TIMEOUT_MS);

    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(
        new Error(
          err.message.includes("ENOENT")
            ? "The 'claude' CLI was not found on PATH. Install Claude Code or set ANTHROPIC_API_KEY."
            : err.message
        )
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `claude CLI exited with code ${code}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        if (parsed.is_error) {
          reject(new Error(parsed.result || "Claude CLI returned an error."));
          return;
        }
        resolve(parsed.result as string);
      } catch {
        reject(new Error("Failed to parse claude CLI output."));
      }
    });

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

export async function generateDesignWithClaude(
  history: MessageRow[],
  latestUserMessage: string,
  context: { previousScad?: string | null; previousError?: string | null }
): Promise<ChatResult> {
  const prompt = buildPrompt(history, latestUserMessage, context);
  const assistantText = await runClaudeCli(prompt);
  return {
    assistantText,
    scadCode: extractScadCode(assistantText),
  };
}
