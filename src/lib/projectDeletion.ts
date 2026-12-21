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
  const removed = new Set<string>();
  // Do the bulk of the file I/O without holding a database write lock.
  for (const gen of getGenerations(id)) {
    for (const file of published(gen.id)) await fs.promises.rm(file, { force: true });
    removed.add(gen.id);
  }
  // Collection can finish while an earlier version is being unlinked.
  // Serialize the last sweep and cascade with its publication transaction.
  db.transaction(() => {
    for (const job of listJobs(id)) {
      if (job.remote_job_id && !jobs.some(prior => prior.id === job.id && prior.remote_job_id === job.remote_job_id))
        throw new Error("A reconstruction started during deletion. Retry shortly.");
      fs.rmSync(referencePath(job.id), { force: true });
      fs.rmSync(collectionDirectory(job.id), { recursive: true, force: true });
      // Publication may have stopped between a file rename and SQLite commit.
      if (!job.generation_id)
        for (const file of published(job.id)) fs.rmSync(file, { force: true });
    }
    for (const gen of getGenerations(id)) {
      if (!removed.has(gen.id))
        for (const file of published(gen.id)) fs.rmSync(file, { force: true });
    }
    fs.rmSync(editDirectory(id), { recursive: true, force: true });
    deleteProject(id);
  }).immediate();
}
