import { adminRequired, privateJson } from "@/lib/identity";
import { listAllUsers } from "@/lib/queries";

import { readApprovalDirectory, mergeAdminAccounts } from "@/lib/approvalDirectory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const admission = adminRequired(request);
  if (admission instanceof Response) return admission;
  const directory = await readApprovalDirectory();
  return privateJson({ users: mergeAdminAccounts(listAllUsers(), directory),
    directory: { status: directory.status, observed_at: directory.observed_at } });
}
