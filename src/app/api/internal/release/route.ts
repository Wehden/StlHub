import { authenticatedRelease, releaseActivity, setReleaseDrain } from "@/lib/releaseControl";
import { privateJson } from "@/lib/identity";
import { meshActivity } from "@/lib/mesh";
import { db } from "@/lib/db";
import { COLLECTION_HELD, collectTerminalMeshJobs } from "@/lib/meshCollection";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function status() {
  await collectTerminalMeshJobs();
  const local = releaseActivity(), mesh = await meshActivity();
  const { held } = db.prepare("SELECT COUNT(*) AS held FROM jobs WHERE status = 'error' AND stage = ?")
    .get(COLLECTION_HELD) as { held: number };
  return { ...local, mesh, held, ready: !held && Boolean(local.drain) && !local.admissions && !local.withdrawals && !local.tasks && !local.jobs && mesh.withdrawal_version === 1 && mesh.active === 0 && mesh.uncollected === 0 && mesh.recovery_held === false };
}
export async function GET(request: Request) {
  if (!authenticatedRelease(request)) return privateJson({ error: "Release authentication required" }, { status: 403 });
  try { return privateJson(await status()); }
  catch { return privateJson({ error: "Cannot verify release readiness" }, { status: 503 }); }
}
export async function POST(request: Request) {
  if (!authenticatedRelease(request)) return privateJson({ error: "Release authentication required" }, { status: 403 });
  const body = await request.json().catch(() => null);
  if (typeof body?.releaseId !== "string" || typeof body?.draining !== "boolean") return privateJson({ error: "Invalid release request" }, { status: 400 });
  try {
    setReleaseDrain(body.releaseId, body.draining);
    return privateJson(body.draining ? await status() : { ...releaseActivity(), resumed: true });
  } catch (error) {
    return privateJson({ error: error instanceof Error ? error.message : "Release control failed" }, { status: 409 });
  }
}
