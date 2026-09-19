/**
 * The design brief shared by every text-model provider (cluster, OpenRouter,
 * OpenAI), so they cannot drift apart.
 */

export const SYSTEM_PROMPT = `You are the design assistant inside STL.Hub, a tool that turns chat requests into 3D-printable STL files.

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

export type DesignContext = {
  previousScad?: string | null;
  /** OpenSCAD compile error from the previous generation, if it failed. */
  previousError?: string | null;
  /** Visual-QA feedback from the VLM on the previous render, if it found problems. */
  previousReview?: string | null;
  /** Geometry brief read off a user-supplied reference image by the VLM. */
  referenceBrief?: string | null;
};

export function extractScadCode(text: string): string | null {
  const match =
    text.match(/```openscad\s*\n([\s\S]*?)```/i) ?? text.match(/```\s*\n([\s\S]*?)```/);
  return match ? match[1].trim() : null;
}

/**
 * The user turn, plus whatever the previous attempt taught us.
 *
 * Compile errors and visual-QA findings are appended the same way: both are
 * evidence that the last script was wrong, and both belong in front of the model
 * on the next turn.
 */
export function buildUserContent(latestUserMessage: string, context: DesignContext): string {
  let content = latestUserMessage;

  if (context.referenceBrief) {
    content += `\n\n(The user supplied a reference image. A vision model read it as:\n${context.referenceBrief}\n\nBuild the part from this brief. Treat measurements as approximate unless the user gave real dimensions.)`;
  }

  if (context.previousError) {
    content += `\n\n(The previous OpenSCAD script failed to compile with this error — please fix it:\n${context.previousError}\n\nPrevious script:\n${context.previousScad ?? ""})`;
  } else if (context.previousReview) {
    content += `\n\n(The previous script compiled, but a vision model reviewing the render reported:\n${context.previousReview}\n\nCorrect these issues. Previous script:\n${context.previousScad ?? ""})`;
  }

  return content;
}
