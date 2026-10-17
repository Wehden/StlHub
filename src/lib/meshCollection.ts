import { db } from "./db";
import { acknowledgeRemoteJob, getRemoteJob, MeshTerminalError } from "./mesh";

/** Retry collection after a lost acknowledgement or an app restart, even idle. */
export async function collectTerminalMeshJobs(): Promise<void> {
  const rows = db.prepare(`SELECT id, remote_job_id, status FROM jobs
    WHERE mesh_acked = 0 AND remote_job_id IS NOT NULL
    AND ((status = 'done' AND generation_id IS NOT NULL) OR status = 'error')`)
    .all() as { id: string; remote_job_id: string; status: string }[];
  let failure: unknown;
  for (const row of rows) {
    try {
      if (row.status === "error") {
        const remote = await getRemoteJob(row.remote_job_id);
        // A local timeout is not proof that GPU work stopped. Keep interrupted
        // jobs until reconciliation so the durable retry proof can be recorded.
        if (remote.status !== "error" || remote.retry_safe !== true) continue;
        db.prepare("UPDATE jobs SET mesh_retry_safe = 1 WHERE id = ? AND status = 'error'").run(row.id);
      }
      await acknowledgeRemoteJob(row.remote_job_id);
    } catch (error) {
      if (!(error instanceof MeshTerminalError)) {
        failure = error;
        continue;
      }
      // Already reaped: do not invent retry proof if none was saved.
    }
    db.prepare("UPDATE jobs SET mesh_acked = 1 WHERE id = ?").run(row.id);
  }
  if (failure) throw failure;
}
