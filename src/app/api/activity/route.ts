import { requestIdentity, authenticationRequired, privateJson } from "@/lib/identity";
import { listActivity } from "@/lib/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The event log on the landing page. Newest first, merged across the signed-in user's projects. */
export async function GET(request: Request) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const raw = Number(new URL(request.url).searchParams.get("limit") ?? 40);
  const limit = Number.isFinite(raw) ? Math.min(Math.max(raw, 1), 200) : 40;
  return privateJson({ events: listActivity(identity, limit) });
}
