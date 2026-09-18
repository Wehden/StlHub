import { NextResponse } from "next/server";
import { generateDesign } from "@/lib/design";
import { renderScad } from "@/lib/openscad";
import {
  addGeneration,
  addMessage,
  getLatestGeneration,
  getMessages,
  getProject,
  touchProject,
} from "@/lib/queries";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => ({}));
  const userText = typeof body?.message === "string" ? body.message.trim() : "";
  if (!userText) {
    return NextResponse.json({ error: "message is required" }, { status: 400 });
  }

  const history = getMessages(id);
  const previousGeneration = getLatestGeneration(id);

  addMessage(id, "user", userText);

  let result;
  try {
    result = await generateDesign(project.model, history, userText, {
      previousScad: previousGeneration?.scad_code ?? null,
      previousError: previousGeneration?.error ?? null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to reach the design model.";
    return NextResponse.json({ error: message }, { status: 502 });
  }

  const assistantMessage = addMessage(id, "assistant", result.assistantText);

  let generation = null;
  if (result.scadCode) {
    const generationId = crypto.randomUUID();
    const rendered = renderScad(generationId, result.scadCode);
    generation = addGeneration(
      id,
      result.scadCode,
      rendered.stlOk,
      rendered.thumbnailOk,
      rendered.error,
      generationId
    );
  }

  touchProject(id);

  return NextResponse.json({ assistantMessage, generation });
}
