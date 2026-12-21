import { authenticationRequired, privateJson, requestIdentity } from "@/lib/identity";
import { getOwnedProject } from "@/lib/queries";
import { ensureBuildWorker, listBuildTasks } from "@/lib/buildTasks";
import { listReferenceSets } from "@/lib/referenceChoices";
export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await context.params;
  const project = getOwnedProject(id, identity);
  if (!project) return privateJson({ error: "Project not found" }, { status: 404 });
  ensureBuildWorker();
  return privateJson({ brief: project.brief, tasks: listBuildTasks(id), referenceSets: listReferenceSets(id) });
}
