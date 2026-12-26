import { adminRequired, privateJson } from "@/lib/identity";
import { withAdmission } from "@/lib/releaseControl";
import { listProjectIdsForIdentity } from "@/lib/queries";
import { deleteProjectCompletely } from "@/lib/projectDeletion";

export const runtime = "nodejs";

async function admittedDELETE(request: Request, targetIdentity: string) {
  const body = await request.json().catch(() => ({}));
  // Defense in depth: the admin UI requires typing the identity to confirm,
  // but this endpoint is destructive and irreversible enough to also refuse
  // a bare call (e.g. a stray curl) that skips that confirmation.
  if (body?.confirmIdentity !== targetIdentity) {
    return privateJson({ error: "confirmIdentity must match the target identity exactly." }, { status: 400 });
  }

  const projectIds = listProjectIdsForIdentity(targetIdentity);
  let deleted = 0, pending = 0, unavailable = 0;
  const failed: { id: string; error: string }[] = [];
  for (const id of projectIds) {
    try {
      const { removed, cleanupPending } = await deleteProjectCompletely(id);
      if (!removed) unavailable++;
      else if (cleanupPending) pending++;
      else deleted++;
    } catch (error) {
      failed.push({ id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return privateJson({ deleted, pending, unavailable, failed }, { status: pending ? 202 : 200 });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ identity: string }> }) {
  const admission = adminRequired(request);
  if (admission instanceof Response) return admission;
  const { identity: targetIdentity } = await params;
  return withAdmission(() => admittedDELETE(request, targetIdentity));
}
