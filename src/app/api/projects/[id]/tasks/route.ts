import { authenticationRequired, privateJson, requestIdentity } from "@/lib/identity";
import { db } from "@/lib/db";
import { getOwnedProject } from "@/lib/queries";
import { ensureBuildWorker, imageRequestKey, imageRequestReceipt, listBuildTasks } from "@/lib/buildTasks";
import { listReferenceSets } from "@/lib/referenceChoices";
export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await context.params;
  const requestId = new URL(request.url).searchParams.get("requestId");
  const key = requestId && imageRequestKey(id, requestId);
  if (requestId !== null && !key) return privateJson({ error: "Invalid image request." }, { status: 400 });
  // A single snapshot prevents an accepted POST between the receipt lookup
  // and history read from looking like a superseded, unaccepted purchase.
  const snapshot = db.transaction(() => {
    const project = getOwnedProject(id, identity);
    if (!project) return null;
    const receipt = key ? imageRequestReceipt(id, key) : undefined;
    return { receipt, brief: project.brief, tasks: listBuildTasks(id), referenceSets: listReferenceSets(id) };
  }).deferred();
  if (!snapshot) return privateJson({ error: "Project not found" }, { status: 404 });
  ensureBuildWorker();
  return privateJson(snapshot);
}
