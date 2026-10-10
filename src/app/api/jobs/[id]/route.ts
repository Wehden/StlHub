import { requestIdentity, authenticationRequired, privateJson } from "@/lib/identity";
import { getOwnedGeneration, getOwnedJob } from "@/lib/queries";
import { ensureWatcher } from "@/lib/trellisJob";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const job = getOwnedJob(id, identity);
  if (!job) {
    return privateJson({ error: "Job not found" }, { status: 404 });
  }

  // A pod that restarted mid-job has no watcher until something asks; the UI
  // polling this route is what re-attaches it.
  ensureWatcher();

  return privateJson({
    job,
    report: job.report_json ? JSON.parse(job.report_json) : null,
    generation: job.generation_id ? getOwnedGeneration(job.generation_id, identity) : null,
  });
}
