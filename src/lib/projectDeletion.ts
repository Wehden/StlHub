import fs from "node:fs";
import { abandonRemoteJob, MeshTerminalError } from "./mesh";
import { db } from "./db";
import { collectionDirectory, originalPath, editDirectory, referencePath, scadPath, stlPath, thumbnailPath, previewPath } from "./storage";
import { deleteProject, getGenerations, listJobs } from "./queries";

/**
 * Stops a project's outstanding mesh work, removes every file it owns, and
 * deletes its row (DB rows below it cascade). Shared by the single-project
 * DELETE route and admin bulk user-data deletion so both follow one cleanup
 * path rather than two that can drift apart.
 *
 * Throws when file cleanup fails or a remote mesh job could not be abandoned for a reason
 * other than it already being terminal — callers should treat that as
 * "retry shortly", not "this project is gone".
 */
export async function deleteProjectCompletely(id: string): Promise<void> {
  const jobs = listJobs(id);
  for (const job of jobs) {
    if (!job.remote_job_id) continue;
    try {
      await abandonRemoteJob(job.remote_job_id);
    } catch (error) {
      if (!(error instanceof MeshTerminalError)) throw error;
    }
  }
  const published = (key: string) => [scadPath(key), stlPath(key), thumbnailPath(key), previewPath(key), originalPath(key)];
  // Abandonment can yield to a fresh submission or a completed collection.
  // Check the entire snapshot under the publication lock before the first
  // unlink. A failed admission check must leave every saved version intact.
  // Explicit retries reuse both IDs but advance created_at.
  const known = new Map(jobs.map(job => [job.id, job]));
  db.transaction(() => {
    const current = listJobs(id);
    for (const job of current) {
      const prior = known.get(job.id);
      if (!prior || prior.remote_job_id !== job.remote_job_id || prior.created_at !== job.created_at)
        throw new Error("A reconstruction started during deletion. Retry shortly.");
    }
    for (const job of current) {
      fs.rmSync(referencePath(job.id), { force: true });
      fs.rmSync(collectionDirectory(job.id), { recursive: true, force: true });
      // Publication may have stopped between a file rename and SQLite commit.
      if (!job.generation_id)
        for (const file of published(job.id)) fs.rmSync(file, { force: true });
    }
    for (const gen of getGenerations(id)) {
      for (const file of published(gen.id)) fs.rmSync(file, { force: true });
    }
    fs.rmSync(editDirectory(id), { recursive: true, force: true });
    deleteProject(id);
  }).immediate();
}
