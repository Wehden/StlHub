import { NextResponse } from "next/server";
import { recoverMissingPreview } from "@/lib/previewRecovery";
import { db } from "@/lib/db";
import { openscadVersion, previewStatus } from "@/lib/openscad";
import { ollamaConfig } from "@/lib/llm";
import { openRouterConfig } from "@/lib/openrouter";
import { imageGenConfig } from "@/lib/imagegen";
import { openAIConfig } from "@/lib/openai";
import { vlmConfig } from "@/lib/vlm";
import { meshConfig } from "@/lib/mesh";
import { ensureWatcher } from "@/lib/trellisJob";
import { authState, isAuthorized } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Readiness and liveness for the cluster, and a config dump for debugging.
 *
 * It reports what this pod is configured to talk to and
 * that SQLite, OpenSCAD, and a real PNG render work. The render probe is
 * asynchronous and cached for 30 seconds. Missing previews recover serially.
 * Health does not depend on
 * inference endpoints — the cluster already has a functional-prober for that, and
 * a readiness probe that fails when a shared GPU is busy would restart this pod
 * for someone else's problem.
 */
export async function GET(request: Request) {
  // Keep the TRELLIS job watcher alive. It lives in-process, so a pod restart
  // orphans any in-flight job until something re-attaches — and until then the
  // job sits at "running" forever, because the deadline check only runs inside
  // the watcher. The readiness probe hits this route every 10s, which makes it
  // the one thing guaranteed to be called in a healthy pod.
  ensureWatcher();

  const checks: Record<string, { ok: boolean; detail: string }> = {};

  try {
    db.prepare("SELECT 1").get();
    checks.database = { ok: true, detail: "sqlite reachable" };
  } catch (err) {
    checks.database = { ok: false, detail: (err as Error).message };
  }

  const scad = await openscadVersion();
  checks.preview = previewStatus();
  if (checks.preview.ok && checks.database.ok) recoverMissingPreview();
  checks.openscad = scad
    ? { ok: true, detail: scad.split("\n")[0] }
    : { ok: false, detail: "openscad binary not runnable" };

  const ok = Object.values(checks).every((c) => c.ok);

  // This route is exempt from the login (the kubelet cannot log in), so when a
  // login is required it answers anonymous callers with health only — the config
  // dump names internal endpoints and is for whoever operates the app.
  const auth = authState();
  if (auth !== "disabled" && !isAuthorized(request.headers.get("authorization"))) {
    return NextResponse.json(
      { status: ok ? "ok" : "degraded", checks, auth },
      { status: ok ? 200 : 503 }
    );
  }

  return NextResponse.json(
    {
      status: ok ? "ok" : "degraded",
      checks,
      auth,
      config: {
        text: ollamaConfig(),
        openrouter: openRouterConfig(),
        openai: openAIConfig(),
        imagegen: imageGenConfig(),
        vlm: vlmConfig(),
        mesh: meshConfig(),
        // Readiness remains local; catalogue refreshes belong to the selector.
        models: [
          { value: "qwen", available: true, reason: null },
          { value: "openrouter", available: openRouterConfig().configured, reason: "Account eligibility is checked when selecting a model." },
          { value: "openai", available: openAIConfig().configured, reason: null },
        ],
      },
    },
    { status: ok ? 200 : 503 }
  );
}
