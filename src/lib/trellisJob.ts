import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { referencePath, stlPath } from "./storage";
import { renderStlThumbnail } from "./openscad";
import { fetchJobStl, getRemoteJob, submitTrellisJob, type TrellisOptions } from "./mesh";
import {
  addGeneration,
  addMessage,
  createJob,
  failJob,
  getJob,
  listActiveJobs,
  touchProject,
  updateJob,
} from "./queries";
import { enrichInBackground, reviewGeneration } from "./enrich";
import type { JobRow } from "./db";

/**
 * Drives image-to-3D jobs from submission to a finished generation.
 *
 * TRELLIS is one GPU and one replica on thorzero, so the mesh service owns the
 * queue and this only watches. A single in-process watcher is safe because the
 * app runs one replica with a Recreate rollout (RWO volume, SQLite) — see
 * k8s/app.yaml.
 */

const POLL_INTERVAL_MS = Number(process.env.TRELLIS_POLL_INTERVAL_MS ?? 5_000);
// A cold TRELLIS generation plus conditioning is minutes; give up well after
// that rather than watching a dead job forever.
const JOB_DEADLINE_MS = Number(process.env.TRELLIS_JOB_DEADLINE_MS ?? 45 * 60_000);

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
): Promise<JobRow> {
  const job = createJob(projectId, "trellis", {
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
    console.warn(`[trellis] could not store reference for job ${job.id}: ${String(err)}`);
  }

  try {
    const { job_id } = await submitTrellisJob(image, filename, options.trellis ?? {});
    updateJob(job.id, {
      status: "running",
      stage: "submitted to TRELLIS",
      remote_job_id: job_id,
      progress: 0.05,
    });
  } catch (err) {
    failJob(job.id, err instanceof Error ? err.message : "Failed to submit the TRELLIS job.");
    return getJob(job.id)!;
  }

  ensureWatcher();
  return getJob(job.id)!;
}

/** Idempotent: starts the poll loop once per process. */
export function ensureWatcher(): void {
  if (globalThis.__stlhubJobWatcher) return;
  const timer = setInterval(() => {
    void tick();
  }, POLL_INTERVAL_MS);
  // Never hold the process open for the watcher alone.
  timer.unref?.();
  globalThis.__stlhubJobWatcher = timer;
}

let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return; // a slow STL download must not overlap the next tick
  ticking = true;
  try {
    const active = listActiveJobs();
    if (active.length === 0) return;
    for (const job of active) {
      try {
        await advance(job);
      } catch (err) {
        failJob(job.id, err instanceof Error ? err.message : "Job failed while being watched.");
      }
    }
  } finally {
    ticking = false;
  }
}

async function advance(job: JobRow): Promise<void> {
  if (Date.now() - job.created_at > JOB_DEADLINE_MS) {
    failJob(job.id, `Gave up after ${Math.round(JOB_DEADLINE_MS / 60_000)} minutes.`);
    return;
  }
  if (!job.remote_job_id) {
    failJob(job.id, "Job has no mesh-service id; it never reached TRELLIS.");
    return;
  }

  const remote = await getRemoteJob(job.remote_job_id);

  if (remote.status === "error") {
    failJob(job.id, remote.error ?? "The mesh service reported an error.");
    return;
  }

  if (remote.status !== "done") {
    // Mirror the service's own progress rather than inventing one.
    updateJob(job.id, {
      status: "running",
      stage: remote.stage ?? remote.status,
      progress: remote.progress,
    });
    return;
  }

  updateJob(job.id, { stage: "downloading mesh", progress: 0.9 });

  const generationId = randomUUID();
  const stl = await fetchJobStl(job.remote_job_id);
  fs.writeFileSync(stlPath(generationId), stl);

  const thumbnailOk = renderStlThumbnail(generationId);
  const report = remote.report;

  // TRELLIS generations carry no OpenSCAD source; `source` is the discriminator.
  // The method records WHICH reconstruction route this was, which `source`
  // cannot: both routes end in a mesh.
  const method =
    job.reference_source === "generated" ? "generated-image" : "uploaded-image";
  addGeneration(job.project_id, "", true, thumbnailOk, null, generationId, "trellis", method);

  updateJob(job.id, {
    status: "done",
    stage: "done",
    progress: 1,
    generation_id: generationId,
    report_json: report ? JSON.stringify(report) : null,
  });

  addMessage(job.project_id, "assistant", describeOutcome(report));
  touchProject(job.project_id);

  // Mesh evaluation. A reconstruction has no source script to inspect, so the
  // render is the only evidence of whether it is what was asked for — and the
  // prompt is the only record of intent. Runs off the request path because
  // nothing is waiting on it.
  void (async () => {
    if (job.prompt) {
      await reviewGeneration(generationId, job.prompt);
    }
    enrichInBackground(generationId);
  })();
}

/** The conditioning result, in the chat, in plain language. */
function describeOutcome(report: import("./mesh").MeshReport | null): string {
  if (!report) {
    return "Reconstructed a mesh from your image with TRELLIS and converted it to an STL.";
  }

  const lines: string[] = [
    `Reconstructed a mesh from your image with TRELLIS and conditioned it for printing.`,
    ``,
    `- Watertight: ${report.watertight ? "yes" : "no"}`,
    `- Bodies: ${report.bodies_in} in, ${report.bodies_out} out`,
    `- Faces: ${report.faces_in.toLocaleString()} in, ${report.faces_out.toLocaleString()} out`,
  ];
  if (report.volume_drift_pct !== null) {
    lines.push(`- Volume drift: ${report.volume_drift_pct.toFixed(4)}%`);
  }
  const applied = report.rungs.filter((r) => r.result === "applied").map((r) => r.name);
  if (applied.length > 0) {
    lines.push(`- Repairs applied: ${applied.join(", ")}`);
  }
  if (report.refused) {
    lines.push(
      ``,
      `The conditioning ladder refused a repair: ${report.refused}. The mesh is usable but may need manual attention.`
    );
  }
  return lines.join("\n");
}
