import { enqueueBuildRequest } from "@/lib/buildTasks";
export const runtime = "nodejs";
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return enqueueBuildRequest(request, (await context.params).id, "generate");
}
