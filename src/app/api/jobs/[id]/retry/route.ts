import { db } from "@/lib/db";
import fs from "node:fs";
import { enqueueBuildRequest } from "@/lib/buildTasks";
import { getOwnedJob } from "@/lib/queries";
import { getRemoteJob, MeshTerminalError } from "@/lib/mesh";
import { COLLECTION_HELD } from "@/lib/meshCollection";
import { completeRemoteJob, retryPendingSubmission } from "@/lib/trellisJob";
import { referencePath } from "@/lib/storage";
import { authenticationRequired, privateJson, requestIdentity } from "@/lib/identity";
import { withAdmission } from "@/lib/releaseControl";
export const runtime = "nodejs";
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const job = getOwnedJob(id, identity);
  if (!job) return privateJson({ error: "Job not found" }, { status: 404 });
  return withAdmission(async () => {
    const existing = db.prepare("SELECT id, project_id, kind, status, error, result, created_at, updated_at FROM build_tasks WHERE retry_key = ? AND project_id = ?").get(`retry:${id}`, job.project_id);
    if (existing) return privateJson({ task: existing }, { status: 202 });
    if (job.status !== "error" || !job.remote_job_id) return privateJson({ error: "Only a confirmed stopped reconstruction can be retried." }, { status: 409 });
    try {
      if (job.stage === COLLECTION_HELD) {
        const remote = await getRemoteJob(job.remote_job_id);
        if (remote.status === "done") await completeRemoteJob(job, remote, true);
        const saved = getOwnedJob(id, identity);
        return saved?.status === "done" ? privateJson({ job: saved }) : privateJson({
          error: "Couldn’t verify the STL. The saved result is still held for inspection.",
        }, { status: 409 });
      }
      let retrySafe = false;
      try {
        const remote = await getRemoteJob(job.remote_job_id);
        retrySafe = remote.status === "error" && remote.retry_safe === true;
      } catch (error) {
        if (!(error instanceof MeshTerminalError)) throw error;
        const proof = db.prepare("SELECT mesh_retry_safe FROM jobs WHERE id = ?").get(id) as { mesh_retry_safe: number } | undefined;
        retrySafe = proof?.mesh_retry_safe === 1;
        if (!retrySafe) {
          const resumed = await retryPendingSubmission(job);
          if (resumed) return privateJson({ job: resumed }, { status: 202 });
        }
      }
      if (!retrySafe) return privateJson({ error: "Retry is held until the previous GPU session is confirmed stopped. Your reference image is saved." }, { status: 409 });
      const bytes = fs.readFileSync(referencePath(id));
      const form = new FormData();
      form.set("image", new File([bytes], "saved-reference.png", { type: "image/png" }));
      form.set("mode", "auto");
      form.set("message", job.prompt ?? "Reconstruct the saved reference image.");
      const headers = new Headers(request.headers);
      headers.delete("content-type");
      return enqueueBuildRequest(new Request(request.url, { method: "POST", headers, body: form }), job.project_id, "image", `retry:${id}`);
    } catch {
      if (job.stage === COLLECTION_HELD)
        return privateJson({ error: "Download unavailable. Try again later. No new build started." }, { status: 409 });
      return privateJson({ error: "Cannot verify a safe retry or read the saved reference. No reconstruction was submitted." }, { status: 409 });
    }
  });
}
