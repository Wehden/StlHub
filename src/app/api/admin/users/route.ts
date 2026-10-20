import { adminRequired, privateJson } from "@/lib/identity";
import { listAllUsers } from "@/lib/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const admission = adminRequired(request);
  if (admission instanceof Response) return admission;
  return privateJson({ users: listAllUsers() });
}
