import fs from "node:fs";
import { abandonRemoteJob, MeshTerminalError } from "./mesh";
import { originalPath, editDirectory, referencePath, scadPath, stlPath, thumbnailPath, previewPath } from "./storage";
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
  for (const job of listJobs(id)) {
    if (!job.remote_job_id) continue;
    try {
      await abandonRemoteJob(job.remote_job_id);
    } catch (error) {
      if (!(error instanceof MeshTerminalError)) throw error;
    }
  }
  for (const gen of getGenerations(id)) {
    for (const file of [scadPath(gen.id), stlPath(gen.id), thumbnailPath(gen.id), previewPath(gen.id), originalPath(gen.id)]) {
      await fs.promises.rm(file, { force: true });
    }
  }
  // Job rows cascade with the project, but their reference images are files and
  // would otherwise be orphaned on disk with nothing left pointing at them.
  for (const job of listJobs(id)) {
    await fs.promises.rm(referencePath(job.id), { force: true });
    // A collector can have written the download before rendering finished
    // or before a crash. There may be no generation row for it yet.
    if (!job.generation_id) {
      for (const file of [originalPath(job.id), stlPath(job.id), thumbnailPath(job.id)])
        await fs.promises.rm(file, { force: true });
    }
  }
  fs.rmSync(editDirectory(id), { recursive: true, force: true });
  deleteProject(id);
}
