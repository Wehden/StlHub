import { NextResponse } from "next/server";
import fs from "node:fs";
import {
  deleteProject,
  getGenerations,
  getMessages,
  getProject,
  listJobs,
  renameProject,
  setProjectModel,
} from "@/lib/queries";
import { referencePath, scadPath, stlPath, thumbnailPath } from "@/lib/storage";
import { isModelChoice } from "@/lib/modelChoices";
import { modelAvailability } from "@/lib/design";
import { IMAGE_MODELS, buildMethods, defaultImageModel } from "@/lib/methods";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  return NextResponse.json({
    project,
    messages: getMessages(id),
    generations: getGenerations(id),
    jobs: listJobs(id),
    models: await modelAvailability(),
    methods: buildMethods(),
    imageModels: IMAGE_MODELS,
    defaultImageModel: defaultImageModel(),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  const body = await request.json().catch(() => ({}));

  const hasName = typeof body?.name === "string";
  const hasModel = body?.model !== undefined;
  if (!hasName && !hasModel) {
    return NextResponse.json({ error: "name or model is required" }, { status: 400 });
  }
  if (hasModel && !isModelChoice(body.model)) {
    return NextResponse.json({ error: "model is not a known choice" }, { status: 400 });
  }

  if (hasName) {
    const name = String(body.name).trim();
    if (!name) {
      return NextResponse.json({ error: "name cannot be empty" }, { status: 400 });
    }
    renameProject(id, name);
  }

  if (hasModel) {
    setProjectModel(id, body.model);
  }

  return NextResponse.json({ project: getProject(id) });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  for (const gen of getGenerations(id)) {
    for (const file of [scadPath(gen.id), stlPath(gen.id), thumbnailPath(gen.id)]) {
      fs.rm(file, { force: true }, () => {});
    }
  }
  // Job rows cascade with the project, but their reference images are files and
  // would otherwise be orphaned on disk with nothing left pointing at them.
  for (const job of listJobs(id)) {
    fs.rm(referencePath(job.id), { force: true }, () => {});
  }
  deleteProject(id);
  return NextResponse.json({ ok: true });
}
