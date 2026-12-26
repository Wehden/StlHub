import { getJob } from "./queries";
import { db } from "./db";
import { acknowledgeRemoteJob, getRemoteJob, MeshTerminalError } from "./mesh";
import { COLLECTION_HELD } from "./types";
export { COLLECTION_HELD };

// An explicit retry replaces this stage before submitting the saved request.
export const NOT_ADMITTED_STAGE = "reconstruction not submitted";

/** Retry collection after a lost acknowledgement or an app restart, even idle. */
export async function collectTerminalMeshJobs(): Promise<void> {
  const rows = db.prepare(`SELECT id, remote_job_id, status, mesh_submission_json FROM jobs
    WHERE mesh_acked = 0 AND remote_job_id IS NOT NULL
    AND ((status = 'done' AND generation_id IS NOT NULL) OR (status = 'error' AND stage IS NOT ? AND stage IS NOT ?))`)
    .all(NOT_ADMITTED_STAGE, COLLECTION_HELD) as { id: string; remote_job_id: string; status: string; mesh_submission_json: string | null }[];
  let failure: unknown;
  for (const row of rows) {
    try {
      if (row.status === "error") {
        const remote = await getRemoteJob(row.remote_job_id);
        if (remote.status === "done") {
          const job = getJob(row.id);
          if (job && job.stage !== COLLECTION_HELD && job.status === "error") {
            const { completeRemoteJob } = await import("./trellisJob.ts");
            try {
              await completeRemoteJob(job, remote);
            } catch (error) {
              // A missing artifact is not a missing job. Keep collection
              // pending rather than treating its HTTP 404 as an acknowledgement.
              failure = error;
            }
          }
          continue;
        }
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
      // An uncertain submission can still arrive after this 404. Keep watching
      // its deterministic ID; only an explicit retry resends the saved request.
      if (row.status === "error" && row.mesh_submission_json !== null) continue;
      // Already reaped: do not invent retry proof if none was saved.
    }
    db.prepare("UPDATE jobs SET mesh_acked = 1 WHERE id = ? AND status = ?").run(row.id, row.status);
  }
  if (failure) throw failure;
}
