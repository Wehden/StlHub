import { NextResponse } from "next/server";
import { listActivity } from "@/lib/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The event log on the landing page. Newest first, merged across all projects. */
export async function GET(request: Request) {
  const raw = Number(new URL(request.url).searchParams.get("limit") ?? 40);
  const limit = Number.isFinite(raw) ? Math.min(Math.max(raw, 1), 200) : 40;
  return NextResponse.json({ events: listActivity(limit) });
}
