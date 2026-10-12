import { listBuildTasks } from "@/lib/buildTasks";
import { requestIdentity, authenticationRequired, privateJson } from "@/lib/identity";
import fs from "node:fs";
import { originalPath, editDirectory } from "@/lib/storage";
import {
  deleteProject,
  getGenerations,
  getMessages,
  getOwnedProject,
  listJobs,
  renameProject,
  setProjectModel,
} from "@/lib/queries";
import { referencePath, scadPath, stlPath, thumbnailPath, previewPath } from "@/lib/storage";
import { isModelChoice } from "@/lib/modelChoices";
import { modelAvailability } from "@/lib/design";
import { IMAGE_MODELS, buildMethods, defaultImageModel } from "@/lib/methods";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const project = getOwnedProject(id, identity);
  if (!project) {
    return privateJson({ error: "Project not found" }, { status: 404 });
  }
  return privateJson({
    project,
    messages: getMessages(id),
    generations: getGenerations(id),
    jobs: listJobs(id),
    tasks: listBuildTasks(id),
    models: await modelAvailability(),
    methods: buildMethods(),
    imageModels: IMAGE_MODELS,
    defaultImageModel: defaultImageModel(),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const project = getOwnedProject(id, identity);
  if (!project) {
    return privateJson({ error: "Project not found" }, { status: 404 });
  }
  const body = await request.json().catch(() => ({}));

  const hasName = typeof body?.name === "string";
  const hasModel = body?.model !== undefined;
  if (!hasName && !hasModel) {
    return privateJson({ error: "name or model is required" }, { status: 400 });
  }
  if (hasModel && !isModelChoice(body.model)) {
    return privateJson({ error: "model is not a known choice" }, { status: 400 });
  }

  if (hasName) {
    const name = String(body.name).trim();
    if (!name) {
      return privateJson({ error: "name cannot be empty" }, { status: 400 });
    }
    renameProject(id, name);
  }

  if (hasModel) {
    setProjectModel(id, body.model);
  }

  return privateJson({ project: getOwnedProject(id, identity) });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const project = getOwnedProject(id, identity);
  if (!project) {
    return privateJson({ error: "Project not found" }, { status: 404 });
  }
  for (const gen of getGenerations(id)) {
    for (const file of [scadPath(gen.id), stlPath(gen.id), thumbnailPath(gen.id), previewPath(gen.id), originalPath(gen.id)]) {
      fs.rm(file, { force: true }, () => {});
    }
  }
  // Job rows cascade with the project, but their reference images are files and
  // would otherwise be orphaned on disk with nothing left pointing at them.
  for (const job of listJobs(id)) {
    fs.rm(referencePath(job.id), { force: true }, () => {});
  }
  fs.rmSync(editDirectory(id), { recursive: true, force: true });
  deleteProject(id);
  return privateJson({ ok: true });
}
