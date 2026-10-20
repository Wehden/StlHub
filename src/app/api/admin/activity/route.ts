import { adminRequired, privateJson } from "@/lib/identity";
import { listAllActivity, summarizeActivity } from "@/lib/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function GET(request: Request) {
  const admission = adminRequired(request);
  if (admission instanceof Response) return admission;

  const url = new URL(request.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? 100);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 100;
  const rawDays = Number(url.searchParams.get("days") ?? 7);
  const windowDays = Number.isFinite(rawDays) ? Math.min(Math.max(rawDays, 1), 90) : 7;

  return privateJson({
    events: listAllActivity(limit),
    summary: summarizeActivity(windowDays * DAY_MS),
  });
}
