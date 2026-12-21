import { layerPilotEnabled } from "@/lib/layerPilot";
import { hasFramedSource } from "@/lib/trellisFrame";
import { listReferenceSets } from "@/lib/referenceChoices";
import { recoverMissingPreview } from "@/lib/previewRecovery";
import { withAuthenticatedAdmission } from "@/lib/releaseControl";
import { listBuildTasks } from "@/lib/buildTasks";
import { requestIdentity, authenticationRequired, privateJson } from "@/lib/identity";
import { deleteProjectCompletely } from "@/lib/projectDeletion";
import {
  getGenerations,
  getMessages,
  getOwnedProject,
  listJobs,
  renameProject,
  setProjectModel,
} from "@/lib/queries";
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
  // The project UI polls while previews are missing, including outside Kubernetes.
  recoverMissingPreview(id);
  return privateJson({
    project,
    messages: getMessages(id),
    layerPreview: layerPilotEnabled(),
    generations: getGenerations(id).map(row => ({
      ...row,
      // Only readers that understand this frame may offer the archived GLB.
      raw_available: row.stl_frame === null ? row.raw_available : Number(hasFramedSource(row)),
      original_sha256: undefined,
    })),
    jobs: listJobs(id),
    tasks: listBuildTasks(id),
    referenceSets: listReferenceSets(id),
    models: await modelAvailability(),
    methods: buildMethods(),
    imageModels: IMAGE_MODELS,
    defaultImageModel: defaultImageModel(),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

async function admittedPATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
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

async function admittedDELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const project = getOwnedProject(id, identity);
  if (!project) {
    return privateJson({ error: "Project not found" }, { status: 404 });
  }
  try {
    await deleteProjectCompletely(id);
  } catch {
    return privateJson({ error: "Cannot stop this project's mesh work yet. Please retry deletion shortly." }, { status: 503 });
  }
  return privateJson({ ok: true });
}

export async function PATCH(...args: Parameters<typeof admittedPATCH>) {
  return withAuthenticatedAdmission(args[0], (await args[1].params).id, () => admittedPATCH(...args));
}

export async function DELETE(...args: Parameters<typeof admittedDELETE>) {
  return withAuthenticatedAdmission(args[0], (await args[1].params).id, () => admittedDELETE(...args));
}
