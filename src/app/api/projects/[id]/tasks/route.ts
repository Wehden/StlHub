import { authenticationRequired, privateJson, requestIdentity } from "@/lib/identity";
import { getOwnedProject } from "@/lib/queries";
import { ensureBuildWorker, listBuildTasks } from "@/lib/buildTasks";
export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await context.params;
  if (!getOwnedProject(id, identity)) return privateJson({ error: "Project not found" }, { status: 404 });
  ensureBuildWorker();
  return privateJson({ tasks: listBuildTasks(id) });
}
