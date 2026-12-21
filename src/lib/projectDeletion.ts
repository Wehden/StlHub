import fs from "node:fs";
import { deliverWithdrawals, rememberWithdrawals } from "./meshWithdrawals";
import { abandonRemoteJob, meshActivity } from "./mesh";
import { db } from "./db";
import { collectionDirectory, originalPath, editDirectory, referencePath, scadPath, stlPath, thumbnailPath, previewPath } from "./storage";
import { deleteProject, getGenerations, getProject, listJobs } from "./queries";

/**
 * Both owner and admin deletion use this path. A thrown error leaves the
 * project for retry. After the cascade, report pending remote cleanup
 * separately. Abandonment never proves the GPU execution has stopped.
 */
export async function deleteProjectCompletely(id: string) {
  const jobs = listJobs(id);
  const ids = [...new Set(jobs.flatMap(job => job.remote_job_id === null ? [] : [job.remote_job_id]))];
  // A legacy DELETE can cancel a known job even on a retained project.
  // Check support without touching the queue first.
  if (ids.length && (await meshActivity()).withdrawal_version !== 1)
    throw new Error("Waiting for a compatible mesh service. Retry shortly.");
  for (const remote of ids) await abandonRemoteJob(remote);
  const published = (key: string) => [scadPath(key), stlPath(key), thumbnailPath(key), previewPath(key), originalPath(key)];
  // Abandonment can yield to a fresh submission or a completed collection.
  // Check the entire snapshot under the publication lock before the first
  // unlink. A failed admission check must leave every saved version intact.
  // Explicit retries reuse both IDs but advance created_at.
  const known = new Map(jobs.map(job => [job.id, job]));
  const removed = db.transaction(() => {
    // A prior concurrent removal can still have a withdrawal in flight.
    if (!getProject(id)) return false;
    const current = listJobs(id);
    for (const job of current) {
      const prior = known.get(job.id);
      if (!prior || prior.remote_job_id !== job.remote_job_id || prior.created_at !== job.created_at)
        throw new Error("A reconstruction started during deletion. Retry shortly.");
    }
    rememberWithdrawals(ids);
    for (const job of current) {
      fs.rmSync(referencePath(job.id), { force: true });
      fs.rmSync(collectionDirectory(job.id), { recursive: true, force: true });
      // Publication may have stopped between a file rename and SQLite commit.
      if (!job.generation_id)
        for (const file of published(job.id)) fs.rmSync(file, { force: true });
    }
    // A mesh edit may have published its STL just before its writer died.
    const pending = db.prepare("SELECT generation_id FROM mesh_saves WHERE project_id = ? AND committed = 0")
      .all(id) as { generation_id: string }[];
    for (const row of pending) fs.rmSync(stlPath(row.generation_id), { force: true });
    for (const gen of getGenerations(id)) {
      for (const file of published(gen.id)) fs.rmSync(file, { force: true });
    }
    fs.rmSync(editDirectory(id), { recursive: true, force: true });
    deleteProject(id);
    return true;
  }).immediate();
  if (!removed) return { removed, cleanupPending: false };
  const complete = !ids.length || await deliverWithdrawals(ids).catch(() => false);
  return { removed, cleanupPending: !complete };
}
