import { withAuthenticatedAdmission } from "@/lib/releaseControl";
import { enqueueBuildRequest } from "@/lib/buildTasks";
export const runtime = "nodejs";
async function admittedPOST(request: Request, context: { params: Promise<{ id: string }> }) {
  return enqueueBuildRequest(request, (await context.params).id, "generate");
}

export async function POST(...args: Parameters<typeof admittedPOST>) {
  return withAuthenticatedAdmission(args[0], (await args[1].params).id, () => admittedPOST(...args));
}
