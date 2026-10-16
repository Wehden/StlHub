import { authenticatedRelease, releaseActivity, setReleaseDrain } from "@/lib/releaseControl";
import { privateJson } from "@/lib/identity";
import { acknowledgeRemoteJob, meshActivity, MeshTerminalError } from "@/lib/mesh";
import { db } from "@/lib/db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function status() {
  // Reconcile acknowledgements lost after committing a finished generation.
  const rows = db.prepare("SELECT remote_job_id FROM jobs WHERE status = 'done' AND generation_id IS NOT NULL AND remote_job_id IS NOT NULL AND mesh_acked = 0").all() as { remote_job_id: string }[];
  for (const row of rows) {
    try { await acknowledgeRemoteJob(row.remote_job_id); }
    catch (error) { if (!(error instanceof MeshTerminalError)) throw error; }
    db.prepare("UPDATE jobs SET mesh_acked = 1 WHERE remote_job_id = ?").run(row.remote_job_id);
  }
  const local = releaseActivity(), mesh = await meshActivity();
  return { ...local, mesh, ready: Boolean(local.drain) && !local.admissions && !local.tasks && !local.jobs && !mesh.active && !mesh.uncollected && !mesh.recovery_held };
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
