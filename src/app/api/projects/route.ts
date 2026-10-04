import { NextResponse } from "next/server";
import { createProject, listProjects } from "@/lib/queries";
import { DEFAULT_MODEL, isModelChoice } from "@/lib/modelChoices";
import { modelAvailability } from "@/lib/design";
import { IMAGE_MODELS, buildMethods, defaultImageModel } from "@/lib/methods";

export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({
    projects: listProjects(),
    models: await modelAvailability(),
    defaultModel: DEFAULT_MODEL,
    methods: buildMethods(),
    imageModels: IMAGE_MODELS,
    defaultImageModel: defaultImageModel(),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const name =
    typeof body?.name === "string" && body.name.trim() ? body.name.trim() : "Untitled model";
  if (body?.model !== undefined && !isModelChoice(body.model)) {
    return NextResponse.json({ error: "model is not a known choice" }, { status: 400 });
  }
  const model = isModelChoice(body?.model) ? body.model : DEFAULT_MODEL;
  const brief = typeof body?.brief === "string" && body.brief.trim() ? body.brief.trim() : null;
  const project = createProject(name, model, brief);
  return NextResponse.json({ project }, { status: 201 });
}
