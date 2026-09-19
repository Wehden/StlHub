import { NextResponse } from "next/server";
import { getGeneration, getJob } from "@/lib/queries";
import { ensureWatcher } from "@/lib/trellisJob";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = getJob(id);
  if (!job) {
    return NextResponse.json({ error: "Job not found" }, { status: 404 });
  }

  // A pod that restarted mid-job has no watcher until something asks; the UI
  // polling this route is what re-attaches it.
  ensureWatcher();

  return NextResponse.json({
    job,
    report: job.report_json ? JSON.parse(job.report_json) : null,
    generation: job.generation_id ? getGeneration(job.generation_id) : null,
  });
}
