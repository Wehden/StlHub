import { collectTerminalMeshJobs, COLLECTION_HELD, NOT_ADMITTED_STAGE } from "./meshCollection";
import { deliverWithdrawals } from "./meshWithdrawals";
import { trackAcceptedWork } from "./releaseControl";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { InvalidFrame, printFrame, rawDigest, toPrintFrame } from "./trellisFrame";
import { collectionDirectory, originalPath, RAW_DIR, REFERENCE_DIR, referencePath, stlPath, thumbnailPath } from "./storage";
import { renderStlThumbnail } from "./openscad";
import {
  acknowledgeRemoteJob,
  MeshTerminalError,
  ExportAdmissionError,
  fetchJobStl,
  fetchOriginalMesh,
  getRemoteJob,
  submitTrellisJob,
  type TrellisOptions,
  type RemoteJobStatus,
} from "./mesh";
import {
  addGeneration,
  addMessage,
  createJob,
  failJob,
  getJob,
  getProject,
  listActiveJobs,
  setMeshMetadata,
  touchProject,
  updateJob,
} from "./queries";
import { enrichInBackground, reviewGeneration } from "./enrich";
import { db, type JobRow } from "./db";

/**
 * Drives image-to-3D jobs from submission to a finished generation.
 *
 * TRELLIS is one GPU and one replica on thorzero, so the mesh service owns the
 * queue and this only watches. A single in-process watcher is safe because the
 * app runs one replica with a Recreate rollout (RWO volume, SQLite) — see
 * k8s/app.yaml.
 */

const POLL_INTERVAL_MS = Number(process.env.TRELLIS_POLL_INTERVAL_MS ?? 5_000);
// How long a job may RUN. Measured from when the mesh service starts it, not from
// when we queued it: the service is strictly serial, so a job behind two
// 30-minute reconstructions legitimately waits an hour before it begins.
const JOB_DEADLINE_MS = Number(process.env.TRELLIS_JOB_DEADLINE_MS ?? 45 * 60_000);
// How long a job may WAIT in the queue. Generous, and only a backstop against a
// service that accepted the job and then lost it without answering 404.
const QUEUE_DEADLINE_MS = Number(process.env.TRELLIS_QUEUE_DEADLINE_MS ?? 6 * 60 * 60_000);
// How long polls may keep failing before we give up on a job. One dropped poll,
// a 503 during a rollout, or a slow STL download says nothing about the job.
const POLL_FAILURE_GRACE_MS = Number(process.env.TRELLIS_POLL_GRACE_MS ?? 10 * 60_000);

declare global {
  var __stlhubJobWatcher: NodeJS.Timeout | undefined;
}

export type StartTrellisOptions = {
  /** The VLM's reading of the reference image, for the chat thread. */
  referenceBrief?: string | null;
  /** What the user actually asked for, used to evaluate the finished mesh. */
  prompt?: string | null;
  referenceSource?: "upload" | "generated";
  /** The image model, when the reference was generated rather than uploaded. */
  referenceModel?: string | null;
  trellis?: TrellisOptions;
};

export async function startTrellisJob(
  projectId: string,
  image: Uint8Array,
  filename: string,
  options: StartTrellisOptions = {}
): Promise<JobRow | null> {
  const prepared = db.transaction(() =>
    prepareTrellisJob(projectId, image, filename, options)).immediate();
  if (!prepared || prepared.job.status === "error") return prepared?.job ?? null;
  return submitPreparedJob(prepared);
}

/** Register a fresh job within the caller's local publication transaction. */
export function prepareTrellisJob(
  projectId: string, image: Uint8Array, filename: string, options: StartTrellisOptions,
) {
  if (!db.inTransaction) throw new Error("Registration requires a transaction.");
  if (!getProject(projectId)) return null;
  const job = createJob(projectId, "trellis", {
    requestedFrame: process.env.STL_TRELLIS_LEGACY_AXES === "1" ? null : printFrame,
    prompt: options.prompt ?? null,
    referenceSource: options.referenceSource ?? "upload",
    referenceModel: options.referenceModel ?? null,
  });
  if (options.referenceBrief) updateJob(job.id, { reference_brief: options.referenceBrief });

  // Keep the reference alongside the job: for a generated image it is the only
  // record of what was actually reconstructed, and it is what makes a bad
  // reconstruction diagnosable after the fact.
  try {
    fs.writeFileSync(referencePath(job.id), image);
  } catch (err) {
    failJob(job.id, "Could not save the reference image. Reconstruction was not submitted.");
    console.warn(`[trellis] could not store reference for job ${job.id}: ${String(err)}`);
    return { job: getJob(job.id)!, image, filename, options };
  }

  try {
    const registered = db.prepare(`UPDATE jobs SET remote_job_id = id, mesh_submission_json = ?
      WHERE id = ? AND project_id = ? AND created_at = ? AND remote_job_id IS NULL`)
      .run(JSON.stringify({ filename, options: options.trellis ?? {} }), job.id, projectId, job.created_at);
    if (registered.changes !== 1) throw new Error("Could not register reconstruction.");
    return { job: getJob(job.id)!, image, filename, options };
  } catch (error) {
    fs.rmSync(referencePath(job.id), { force: true });
    throw error;
  }
}

/** Only the creator dispatches, after the registration transaction commits. */
export async function submitPreparedJob(
  { job, image, filename, options }: NonNullable<ReturnType<typeof prepareTrellisJob>>,
): Promise<JobRow | null> {
  if (db.inTransaction) throw new Error("Commit registration before dispatch.");
  // A watcher can confirm or even finish this ID before the POST returns.
  // Only the still-pending admission may consume this response.
  const pending = `WHERE id = ? AND remote_job_id = id AND created_at = ?
    AND status = 'queued' AND generation_id IS NULL AND mesh_submission_json IS NOT NULL`;
  if (!db.prepare(`SELECT 1 FROM jobs ${pending}`).get(job.id, job.created_at))
    return getJob(job.id) ?? null;
  try {
    await submitTrellisJob(image, filename, options.trellis ?? {}, job.id);
    db.prepare(`UPDATE jobs SET mesh_submission_json = NULL, updated_at = ?,
      stage = 'queued behind other reconstructions' ${pending}`).run(Date.now(), job.id, job.created_at);
  } catch (err) {
    if (err instanceof ExportAdmissionError) {
      // Only the first attempt can be known to have been refused before admission.
      db.prepare(`UPDATE jobs SET status = 'error', stage = ?, error = ?, updated_at = ? ${pending}`)
        .run(NOT_ADMITTED_STAGE, err.message, Date.now(), job.id, job.created_at);
    } else {
      db.prepare(`UPDATE jobs SET stage = 'confirming reconstruction submission', updated_at = ? ${pending}`)
        .run(Date.now(), job.id, job.created_at);
      console.warn(`[trellis] submission response unavailable for ${job.id}: ${String(err)}`);
    }
  }

  ensureWatcher();
  return getJob(job.id) ?? null;
}

/** Retry only the original uncertain submission, using its idempotency key. */
export async function retryPendingSubmission(job: JobRow): Promise<JobRow | null> {
  if (job.remote_job_id !== job.id || job.started_at !== null) return null;
  const saved = db.prepare("SELECT mesh_submission_json FROM jobs WHERE id = ?").get(job.id) as { mesh_submission_json: string | null } | undefined;
  if (!saved?.mesh_submission_json) return null;
  const submission = JSON.parse(saved.mesh_submission_json) as { filename: string; options: TrellisOptions };
  const image = fs.readFileSync(referencePath(job.id));
  // Start a new observation window for this explicit retry. Persist before the
  // request so a crash or lost response leaves the same ID under observation.
  // Advance the window even for a retry within the original millisecond.
  const changed = db.prepare(`UPDATE jobs SET status = 'queued', stage = 'confirming reconstruction submission',
    error = NULL, poll_failing_since = NULL, created_at = MAX(created_at + 1, ?), mesh_acked = 0
    WHERE id = ? AND created_at = ? AND status = 'error' AND generation_id IS NULL
      AND mesh_submission_json IS NOT NULL AND remote_job_id = id AND started_at IS NULL`)
    .run(Date.now(), job.id, job.created_at);
  if (!changed.changes) return null;
  const retry = getJob(job.id)!;
  try {
    await submitTrellisJob(image, submission.filename, submission.options, job.id);
    db.prepare("UPDATE jobs SET mesh_submission_json = NULL WHERE id = ? AND created_at = ?")
      .run(job.id, retry.created_at);
  } catch (error) {
    console.warn(`[trellis] retry submission response unavailable for ${job.id}: ${String(error)}`);
  }
  ensureWatcher();
  return getJob(job.id) ?? null;
}

/** Idempotent: starts the poll loop once per process. */
/**
 * Remove reference images no job owns.
 *
 * Until 2026-09-19 every upload left a copy under an id nothing recorded, which
 * project deletion therefore never found. The upload route no longer does that;
 * this clears what it left behind, and anything a crash strands mid-read later.
 * Files younger than an hour are left alone — one may belong to a request that
 * is reading it right now.
 */
function sweepOrphanReferences(): void {
  try {
    const cutoff = Date.now() - 60 * 60 * 1000;
    let removed = 0;
    for (const name of fs.readdirSync(REFERENCE_DIR)) {
      if (!name.endsWith(".png")) continue;
      if (getJob(name.slice(0, -4))) continue;
      const file = path.join(REFERENCE_DIR, name);
      if (fs.statSync(file).mtimeMs > cutoff) continue;
      fs.rmSync(file, { force: true });
      removed += 1;
    }
    if (removed) console.log(`[jobs] removed ${removed} orphaned reference image(s)`);
  } catch (err) {
    console.warn(`[jobs] reference sweep failed: ${String(err)}`);
  }
}

export function ensureWatcher(): void {
  if (globalThis.__stlhubJobWatcher) return;
  sweepOrphanReferences();
  // Cleanup must still progress during a long collection or release drain.
  let delivering = false;
  const timer = setInterval(() => {
    if (!delivering) {
      delivering = true;
      void deliverWithdrawals().catch(error => {
        console.warn(`[mesh] Cleanup delayed: ${String(error)}`);
      }).finally(() => { delivering = false; });
    }
    return tick().catch(error => {
      console.warn(`[trellis] watcher failed: ${String(error)}`);
    });
  }, POLL_INTERVAL_MS);
  // Never hold the process open for the watcher alone.
  timer.unref?.();
  globalThis.__stlhubJobWatcher = timer;
}

// A poll may outlive the admission response or an explicit same-ID retry.
function isCurrentPoll(job: JobRow): boolean {
  const current = getJob(job.id);
  return !!current && (current.status === "queued" || current.status === "running")
    && current.remote_job_id === job.remote_job_id && current.created_at === job.created_at;
}

let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return; // a slow STL download must not overlap the next tick
  ticking = true;
  try {
    const active = listActiveJobs();

    for (const job of active) {
      if (!isCurrentPoll(job)) continue;
      try {
        await trackAcceptedWork(() => advance(job));
        // A poll that succeeds ends any failure streak.
        if (job.poll_failing_since !== null && isCurrentPoll(job)) updateJob(job.id, { poll_failing_since: null });
      } catch (err) {
        if (!isCurrentPoll(job)) continue;
        const message = err instanceof Error ? err.message : "Job failed while being watched.";

        // The service answered and the job is gone for good.
        if (err instanceof MeshTerminalError) {
          if (job.remote_job_id === job.id && job.started_at === null && Date.now() - job.created_at < POLL_FAILURE_GRACE_MS) {
            updateJob(job.id, { stage: "confirming reconstruction submission" });
            continue;
          }
          failJob(job.id, message);
          continue;
        }

        // Anything else is transport: keep the job ACTIVE and retry. Marking it
        // failed would drop it from listActiveJobs, and a reconstruction that
        // then finished remotely would leave an STL nobody ever collects.
        const since = job.poll_failing_since ?? Date.now();
        if (job.poll_failing_since === null) updateJob(job.id, { poll_failing_since: since });
        if (Date.now() - since > POLL_FAILURE_GRACE_MS) {
          failJob(
            job.id,
            `Lost contact with the mesh service for ${Math.round(POLL_FAILURE_GRACE_MS / 60_000)} minutes: ${message}`
          );
        } else {
          console.warn(`[trellis] poll failed for job ${job.id}, will retry: ${message}`);
        }
      }
    }
    try {
      await trackAcceptedWork(collectTerminalMeshJobs);
    } catch (error) {
      console.warn(`[trellis] collection pending: ${String(error)}`);
    }
  } finally {
    ticking = false;
  }
}

async function advance(job: JobRow): Promise<void> {
  if (job.started_at !== null) {
    if (Date.now() - job.started_at > JOB_DEADLINE_MS) {
      failJob(job.id, `Gave up after running for ${Math.round(JOB_DEADLINE_MS / 60_000)} minutes.`);
      return;
    }
  } else if (Date.now() - job.created_at > QUEUE_DEADLINE_MS) {
    failJob(job.id, `Still queued after ${Math.round(QUEUE_DEADLINE_MS / 3_600_000)} hours.`);
    return;
  }
  if (!job.remote_job_id) {
    failJob(job.id, "Job has no mesh-service id; it never reached TRELLIS.");
    return;
  }

  const remote = await getRemoteJob(job.remote_job_id);
  if (!isCurrentPoll(job)) return;
  db.prepare("UPDATE jobs SET mesh_submission_json = NULL WHERE id = ?").run(job.id);

  if (remote.status === "error") {
    failJob(job.id, remote.error ?? "The mesh service reported an error.");
    return;
  }

  if (remote.status === "queued") {
    updateJob(job.id, { status: "queued", stage: "queued behind other reconstructions" });
    return;
  }

  // First poll that sees it running starts the run clock.
  if (job.started_at === null) updateJob(job.id, { started_at: Date.now() });

  if (remote.status !== "done") {
    // Mirror the service's own progress rather than inventing one.
    updateJob(job.id, {
      status: "running",
      stage: remote.stage ?? remote.status,
      progress: remote.progress,
    });
    return;
  }

  await completeRemoteJob(job, remote);
}

/** Also used when a locally timed-out job subsequently completes remotely. */
export async function completeRemoteJob(job: JobRow, remote: RemoteJobStatus, retryDownload = false): Promise<void> {
  if (remote.status !== "done" || !job.remote_job_id) return;
  const currentJob = () => {
    const row = getJob(job.id);
    return row && (retryDownload ? row.stage === COLLECTION_HELD : row.stage !== COLLECTION_HELD) &&
      row.status !== "done" && !row.generation_id && row.created_at === job.created_at &&
      row.project_id === job.project_id &&
      row.remote_job_id === job.remote_job_id ? row : null;
  };
  const persisted = currentJob();
  if (!persisted) return;
  const frame = persisted.requested_frame;
  if (frame !== null && (frame !== printFrame || job.remote_job_id !== job.id || remote.job_id !== job.remote_job_id))
    throw new Error("Cannot verify the reconstruction identity or coordinate system.");
  if (!retryDownload) updateJob(job.id, { stage: "downloading mesh", progress: 0.9 });

  const generationId = job.id;
  let stl: Buffer;
  try {
    const downloaded = await fetchJobStl(job.remote_job_id, !!frame);
    stl = frame ? toPrintFrame(downloaded) : downloaded;
  } catch (error) {
    if (!(error instanceof InvalidFrame)) throw error;
    // Keep the remote artifact unacknowledged. A failed conversion should
    // neither run on every poll nor authorize another GPU submission.
    if (currentJob()) updateJob(job.id, {
      status: "error", stage: COLLECTION_HELD,
      error: "Couldn’t verify the STL. Retry the download without starting another build.",
    });
    return;
  }
  // A large optional GLB cannot prevent delivery of a verified STL.
  // Transient archive failures still use the existing polling grace period.
  let original: Buffer | null = null;
  let skippedOriginal = false;
  try {
    original = await fetchOriginalMesh(job.remote_job_id, !!frame);
  } catch (error) {
    if (!(error instanceof InvalidFrame)) throw error;
    skippedOriginal = true;
  }
  if (!currentJob()) return;
  const digest = frame && original ? rawDigest(original) : null;
  const report = remote.report;

  // TRELLIS generations carry no OpenSCAD source; `source` is the discriminator.
  // The method records WHICH reconstruction route this was, which `source`
  // cannot: both routes end in a mesh.
  const method =
    job.reference_source === "generated" ? "generated-image" : "uploaded-image";
  // The watcher, release status and an explicit download may overlap. Give
  // each renderer its own files. Only the transaction that creates the row
  // can publish those files, even across different Next server processes.
  const directory = collectionDirectory(generationId);
  const stage = path.join(directory, randomUUID());
  const stagedStl = path.join(stage, "model.stl");
  const stagedPng = path.join(stage, "preview.png");
  const stagedRaw = path.join(stage, "original.glb");
  // Serialise directory creation with deletion. Later writes may only use
  // this existing directory, so a stopped collector cannot recreate it.
  const acquired = db.transaction(() => {
    if (!currentJob()) return false;
    fs.mkdirSync(stage, { recursive: true });
    return true;
  }).immediate();
  if (!acquired) return;
  try {
    fs.writeFileSync(stagedStl, stl);
    if (original) {
      fs.mkdirSync(RAW_DIR, { recursive: true });
      fs.writeFileSync(stagedRaw, original);
    }
    const thumbnailOk = await renderStlThumbnail(generationId, stage) && fs.existsSync(stagedPng);
    const committed = db.transaction(() => {
      if (!currentJob()) return false;
      addGeneration(job.project_id, "", true, thumbnailOk, null, generationId, "trellis", method);

      fs.renameSync(stagedStl, stlPath(generationId));
      if (thumbnailOk) fs.renameSync(stagedPng, thumbnailPath(generationId));
      if (original) fs.renameSync(stagedRaw, originalPath(generationId));
      if (frame) {
        // Older readers know only raw_available. Leave it false so that a
        // downgrade cannot offer a sideways GLB edit on a converted version.
        db.prepare("UPDATE generations SET stl_frame = ?, original_sha256 = ? WHERE id = ?")
          .run(frame, digest, generationId);
      } else {
        setMeshMetadata(generationId, { raw: Boolean(original) });
      }
      updateJob(job.id, {
        status: "done",
        error: null,
        poll_failing_since: null,
        stage: "done",
        progress: 1,
        generation_id: generationId,
        report_json: report ? JSON.stringify(report) : null,
      });

      const note = skippedOriginal ? " The original surface was too large to keep. Edit the saved STL instead." : "";
      addMessage(job.project_id, "assistant", describeOutcome(report) + note);
      return true;
    }).immediate();
    if (!committed) return;
  } finally {
    fs.rmSync(stage, { force: true, recursive: true });
  }
  // The saved generation won. Earlier interrupted attempts can no longer
  // publish, even if their renderer is still running.
  fs.rmSync(directory, { force: true, recursive: true });
  await acknowledgeRemoteJob(job.remote_job_id);
  db.prepare("UPDATE jobs SET mesh_acked = 1 WHERE id = ?").run(job.id);
  touchProject(job.project_id);

  // Mesh evaluation. A reconstruction has no source script to inspect, so the
  // render is the only evidence of whether it is what was asked for — and the
  // prompt is the only record of intent. Runs off the request path because
  // nothing is waiting on it.
  void trackAcceptedWork(async () => {
    if (job.prompt) {
      await reviewGeneration(generationId, job.prompt);
    }
    enrichInBackground(generationId);
  });
}

/** The conditioning result, in the chat, in plain language. */
export function describeOutcome(report: import("./mesh").MeshReport | null): string {
  if (!report) {
    return "Reconstructed a mesh from your image with TRELLIS and converted it to an STL.";
  }

  const lines: string[] = [
    `Reconstructed a mesh from your image with TRELLIS and converted it to an STL.`,
    ``,
    `- Watertight: ${report.watertight ? "yes" : "no"}`,
    `- Bodies: ${report.bodies_in} in, ${report.bodies_out} out`,
    `- Faces: ${report.faces_in.toLocaleString()} in, ${report.faces_out.toLocaleString()} out`,
  ];
  if (report.volume_drift_pct !== null) {
    lines.push(`- Volume drift: ${report.volume_drift_pct.toFixed(4)}%`);
  }
  lines.push("", "Watertight means closed edges; it does not establish printability. Wall thickness, self-intersections, supports, and slicer behavior still need checking.");
  for (const warning of report.quality?.warnings ?? []) lines.push(`- ${warning}`);
  const applied = report.rungs.filter((r) => r.result === "applied").map((r) => r.name);
  if (applied.length > 0) {
    lines.push(`- Repairs applied: ${applied.join(", ")}`);
  }
  if (report.rungs.some((r) => r.name === "voxel remesh" && r.result === "applied")) {
    lines.push("", "The surface was rebuilt on a voxel grid. Fine detail may be lost and gaps bridged; watertight does not mean the shape was preserved.");
  }
  if (report.refused) {
    lines.push(
      ``,
      `The conditioning ladder refused a repair: ${report.refused}. Inspect and repair the mesh before printing.`
    );
  }
  return lines.join("\n");
}
