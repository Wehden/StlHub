import { withAuthenticatedAdmission } from "@/lib/releaseControl";
import { requestIdentity, authenticationRequired, privateJson } from "@/lib/identity";
import { createProject, listProjects } from "@/lib/queries";
import { DEFAULT_MODEL, isModelChoice } from "@/lib/modelChoices";
import { modelAvailability } from "@/lib/design";
import { IMAGE_MODELS, buildMethods, defaultImageModel } from "@/lib/methods";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  return privateJson({
    projects: listProjects(identity),
    models: await modelAvailability(),
    defaultModel: DEFAULT_MODEL,
    methods: buildMethods(),
    imageModels: IMAGE_MODELS,
    defaultImageModel: defaultImageModel(),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

async function admittedPOST(request: Request) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const body = await request.json().catch(() => ({}));
  const name =
    typeof body?.name === "string" && body.name.trim() ? body.name.trim() : "Untitled model";
  if (body?.model !== undefined && !isModelChoice(body.model)) {
    return privateJson({ error: "model is not a known choice" }, { status: 400 });
  }
  const model = isModelChoice(body?.model) ? body.model : DEFAULT_MODEL;
  const brief = typeof body?.brief === "string" && body.brief.trim() ? body.brief.trim() : null;
  const project = createProject(identity, name, model, brief);
  return privateJson({ project }, { status: 201 });
}

export async function POST(...args: Parameters<typeof admittedPOST>) {
  return withAuthenticatedAdmission(args[0], undefined, () => admittedPOST(...args));
}
