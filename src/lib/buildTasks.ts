import { createHash, randomUUID } from "node:crypto";
import { db } from "./db";
import { getOwnedProject } from "./queries";
import { authenticationRequired, privateJson, requestIdentity } from "./identity";
import { isModelChoice } from "./modelChoices";
import { safeFailure } from "./providerErrors";

export type BuildTask = {
  candidateId?: string | null;
  id: string; project_id: string; kind: "generate" | "chat" | "image" | "review";
  status: "queued" | "running" | "done" | "error";
  error: string | null; result: string | null; created_at: number; updated_at: number;
};
type StoredTask = BuildTask & { body: string; request_fingerprint: string | null };

const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function imageRequestKey(projectId: string, requestId: string) {
  return requestIdPattern.test(requestId) ? `paid:${projectId}:${requestId}` : null;
}

function publicTask(task: StoredTask): BuildTask {
  const { id, project_id, kind, status, result, error, created_at, updated_at } = task;
  return { id, project_id, kind, status, result, error, created_at, updated_at };
}

export function imageRequestReceipt(projectId: string, key: string) {
  const task = db.prepare("SELECT * FROM build_tasks WHERE project_id = ? AND kind = 'generate' AND retry_key = ?")
    .get(projectId, key) as StoredTask | undefined;
  return task ? publicTask(task) : null;
}

const LEASE_MS = 10 * 60_000;

export function listBuildTasks(projectId: string): BuildTask[] {
  // Never return the stored body. A pending selection is the only input needed
  // to restore the chosen card while the worker is still processing other tasks.
  return db.prepare(`
    SELECT t.id, t.project_id, t.kind, t.status, t.error, t.result, t.created_at, t.updated_at,
      CASE WHEN t.kind = 'generate' AND t.status IN ('queued','running') AND json_valid(t.body)
        THEN (SELECT c.id FROM reference_candidates c JOIN reference_sets s ON s.id = c.set_id
              WHERE c.id = json_extract(t.body, '$.candidateId') AND s.project_id = t.project_id)
      END AS candidateId
    FROM build_tasks t WHERE t.project_id = ?
    ORDER BY t.created_at DESC, t.rowid DESC LIMIT 20
  `).all(projectId) as BuildTask[];
}

export function expireBuildTasks(now = Date.now()) {
  db.prepare("UPDATE build_tasks SET body = '', status = 'error', error = ?, updated_at = ? WHERE status = 'running' AND updated_at < ?")
    .run("The server stopped while processing this request. Check existing versions before retrying; no automatic retry was made.", now, now - LEASE_MS);
  db.prepare("UPDATE reference_candidates SET status='error', error='Image generation was interrupted. No automatic retry was made.' WHERE status='pending' AND set_id IN (SELECT id FROM reference_sets s WHERE status='generating' AND NOT EXISTS (SELECT 1 FROM build_tasks t WHERE t.project_id=s.project_id AND t.status IN ('queued','running')))").run();
  db.prepare("UPDATE reference_sets SET status='ready' WHERE status='generating' AND NOT EXISTS (SELECT 1 FROM reference_candidates c WHERE c.set_id=reference_sets.id AND c.status='pending')").run();
}

export function claimBuildTask(): StoredTask | undefined {
  return db.transaction(() => {
    expireBuildTasks();
    // Bound expensive work across server processes sharing this database.
    const task = db.prepare("SELECT * FROM build_tasks WHERE status = 'queued' AND NOT EXISTS (SELECT 1 FROM build_tasks WHERE status = 'running') ORDER BY created_at LIMIT 1").get() as StoredTask | undefined;
    if (task) db.prepare("UPDATE build_tasks SET status = 'running', updated_at = ? WHERE id = ?").run(Date.now(), task.id);
    return task;
  }).immediate();
}

export async function runBuildTask() {
  const task = claimBuildTask();
  if (!task) return;
  const heartbeat = setInterval(() => {
    db.prepare("UPDATE build_tasks SET updated_at = ? WHERE id = ? AND status = 'running'").run(Date.now(), task.id);
  }, 15_000);
  heartbeat.unref();
  try {
    const project = db.prepare("SELECT owner_identity FROM projects WHERE id = ?").get(task.project_id) as { owner_identity: string } | undefined;
    if (!project) return;
    // These headers never leave the process. Reuse the existing ownership checks
    // and generation logic with the immutable owner of the queued project.
    let payload: BodyInit = task.body;
    const headers: Record<string, string> = { "X-Laminarauth-Identity": project.owner_identity,
      "X-Laminarauth-Identity-Kind": "email", "X-Laminarauth-Route": "stlhub-main" };
    if (task.kind === "image") {
      const stored = JSON.parse(task.body);
      const form = new FormData();
      form.append("image", new Blob([Buffer.from(stored.image, "base64")], { type: stored.type }), stored.name);
      form.append("mode", stored.mode);
      form.append("message", stored.message);
      form.append("model", stored.model);
      payload = form;
    } else headers["Content-Type"] = "application/json";
    const request = new Request("http://localhost/background-build", {
      method: "POST",
      headers,
      body: payload,
    });
    const context = { params: Promise.resolve({ id: task.project_id }) };
    const response = task.kind === "generate"
      ? await (await import("./generateTask.ts")).executeGenerate(request, context, task.id)
      : task.kind === "review" ? await (await import("./engineeringReviewTask.ts")).executeReview(request, context)
      : task.kind === "image" ? await (await import("./imageTask.ts")).executeImage(request, context)
      : await (await import("./chatTask.ts")).executeChat(request, context);
    const result = await response.json();
    const error = response.ok ? null : safeFailure(new Error(result.error || `Build failed (HTTP ${response.status}).`));
    if (error) result.error = error;
    db.prepare("UPDATE build_tasks SET body = '', status = ?, result = ?, error = ?, updated_at = ? WHERE id = ? AND status = 'running'")
      .run(response.ok ? "done" : "error", JSON.stringify(result), error, Date.now(), task.id);
    if (error) console.error(JSON.stringify({ event: "build_failed", taskId: task.id, projectId: task.project_id, error }));
  } catch (error) {
    const message = safeFailure(error);
    db.prepare("UPDATE build_tasks SET body = '', status = 'error', error = ?, updated_at = ? WHERE id = ? AND status = 'running'")
      .run(message, Date.now(), task.id);
    console.error(JSON.stringify({ event: "build_failed", taskId: task.id, error: message }));
  } finally {
    clearInterval(heartbeat);
  }
}

declare global { var __stlhubBuildWorker: ReturnType<typeof setInterval> | undefined; }
export function ensureBuildWorker() {
  if (globalThis.__stlhubBuildWorker) return;
  const tick = () => { void runBuildTask().catch(error => console.error("Build queue:", safeFailure(error))); };
  globalThis.__stlhubBuildWorker = setInterval(tick, 1000);
  globalThis.__stlhubBuildWorker.unref();
}

export async function enqueueBuildRequest(request: Request, projectId: string, kind: BuildTask["kind"], retryKey?: string) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const project = getOwnedProject(projectId, identity);
  if (!project) return privateJson({ error: "Project not found" }, { status: 404 });
  let body;
  if (kind === "image") {
    const form = await request.formData().catch(() => null);
    const file = form?.get("image");
    if (!(file instanceof File) || !file.size) return privateJson({ error: "An image file is required." }, { status: 400 });
    const max = Number(process.env.MAX_UPLOAD_BYTES ?? 16 * 1024 * 1024);
    if (file.size > max) return privateJson({ error: "Image exceeds the upload size limit." }, { status: 413 });
    body = { image: Buffer.from(await file.arrayBuffer()).toString("base64"), type: file.type, name: file.name,
      mode: typeof form?.get("mode") === "string" ? form.get("mode") : "auto",
      message: typeof form?.get("message") === "string" ? form.get("message") : "" };
  } else body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return privateJson({ error: "A JSON object is required." }, { status: 400 });
  if ((kind === "generate" && body.method === "parametric") || (kind === "image" && body.mode === "openscad"))
    return privateJson({ error: "Parametric generation is temporarily disabled. Choose Generated image → 3D or Your image → 3D." }, { status: 400 });
  if (kind === "chat" && (typeof body.message !== "string" || !body.message.trim()))
    return privateJson({ error: "message is required" }, { status: 400 });
  if (kind === "generate") {
    if (body.model !== undefined && !isModelChoice(body.model)) return privateJson({ error: "model is not a known choice" }, { status: 400 });
    if (body.method !== undefined && !["auto", "parametric", "generated-image"].includes(body.method))
      return privateJson({ error: "Unknown build method; image uploads use the upload control." }, { status: 400 });
    if (body.candidateId !== undefined && (typeof body.candidateId !== "string" || !db.prepare("SELECT c.id FROM reference_candidates c JOIN reference_sets s ON s.id=c.set_id WHERE c.id=? AND s.project_id=? AND c.status='ready'").get(body.candidateId,projectId)))
      return privateJson({error:"Reference candidate not found."},{status:404});
    if (!body.candidateId && !(typeof body.message === "string" && body.message.trim()) && !project.brief)
      return privateJson({ error: "Describe what you want first." }, { status: 400 });
  }
  if (kind === "review") {
    const generation = typeof body.generationId === "string" ? db.prepare("SELECT id FROM generations WHERE id = ? AND project_id = ? AND has_stl = 1").get(body.generationId, projectId) : null;
    if (!generation) return privateJson({ error: "Printable version not found." }, { status: 404 });
    body = { generationId: body.generationId, brief: project.brief ?? "" };
  }
  // Paid images are a separate namespace from GPU retries. Freeze the
  // approved payload because completed tasks deliberately forget their body.
  const requestId = request.headers.get("Idempotency-Key");
  const previous = request.headers.get("X-STL-Previous-Task");
  let fingerprint: string | null = null;
  if (requestId !== null || previous !== null) {
    const key = requestId && imageRequestKey(projectId, requestId);
    if (!key || retryKey || kind !== "generate" || body.method !== "generated-image" ||
        body.candidateId !== undefined || typeof body.message !== "string" || !body.message.trim() ||
        !isModelChoice(body.model) || !previous || previous.length > 100 ||
        (body.draftTaskId !== undefined && typeof body.draftTaskId !== "string"))
      return privateJson({ error: "Invalid image request." }, { status: 400 });
    body = { method: body.method, message: body.message, model: body.model, draftTaskId: body.draftTaskId };
    retryKey = key;
    fingerprint = createHash("sha256").update(JSON.stringify([previous, body])).digest("hex");
  }
  // A retry while work is outstanding returns the same task rather than charging
  // twice. The per-project unique index enforces this across simultaneous requests.
  if (kind !== "review") {
    if (kind !== "generate") body.model = project.model;
    else body.model ??= project.model;
  }
  const staleDraft = Symbol("stale-draft");
  const staleRequest = Symbol("stale-request");
  const mismatch = Symbol("mismatch");
  const task = db.transaction(() => {
    if (retryKey) {
      const existing = db.prepare("SELECT * FROM build_tasks WHERE retry_key = ? AND project_id = ?").get(retryKey, projectId) as StoredTask | undefined;
      if (existing) return fingerprint && existing.request_fingerprint !== fingerprint ? mismatch : existing;
    }
    if (fingerprint) {
      // A second tab can mint a different key while showing the same state.
      const last = db.prepare("SELECT id FROM build_tasks WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
        .get(projectId) as { id: string } | undefined;
      if ((last?.id ?? "none") !== previous) return staleRequest;
    }
    const active = db.prepare("SELECT * FROM build_tasks WHERE project_id = ? AND status IN ('queued','running')").get(projectId) as StoredTask | undefined;
    if (active) {
      if (fingerprint || active.kind !== kind || active.body !== JSON.stringify(body)) return null;
      if (retryKey) {
        const changed = db.prepare("UPDATE build_tasks SET retry_key = ? WHERE id = ? AND (retry_key IS NULL OR retry_key = ?)").run(retryKey, active.id, retryKey);
        if (!changed.changes) return null;
      }
      return active;
    }
    // Confirm a paid chat proposal against the latest durable state under the
    // same write lock as enqueue. An exact outstanding duplicate already returned.
    if (kind === "generate" && body.draftTaskId !== undefined) {
      const draft = typeof body.draftTaskId === "string" && typeof body.message === "string" &&
        body.message.trim() && body.candidateId === undefined && db.prepare(`
          SELECT 1 FROM build_tasks t
          WHERE t.project_id = ? AND t.id = ? AND t.kind = 'chat' AND t.status = 'done'
            AND t.rowid = (SELECT rowid FROM build_tasks WHERE project_id = t.project_id
                           ORDER BY created_at DESC, rowid DESC LIMIT 1)
            AND NOT EXISTS (SELECT 1 FROM generations g WHERE g.project_id = t.project_id AND g.created_at > t.created_at)
            AND json_extract(t.result, '$.proposedBrief') = ?
        `).get(projectId, body.draftTaskId, body.message);
      if (!draft) return staleDraft;
    }
    const id = randomUUID(), now = Date.now();
    db.prepare("INSERT INTO build_tasks(id, project_id, kind, body, created_at, updated_at, retry_key, request_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, projectId, kind, JSON.stringify(body), now, now, retryKey ?? null, fingerprint);
    return db.prepare("SELECT * FROM build_tasks WHERE id = ?").get(id) as StoredTask;
  }).immediate();
  if (task === mismatch) return privateJson({ error: "This request already has a different brief. Check its status." }, { status: 409 });
  if (task === staleRequest) return privateJson({ superseded: true, error: "The project changed. Review the latest results before requesting more images." }, { status: 409 });
  if (task === staleDraft) return privateJson({ superseded: true, error: "This draft is out of date. Review the latest project before requesting images." }, { status: 409 });
  if (!task) return privateJson({ error: "A build is already queued or running for this model. Wait for it to finish before submitting another." }, { status: 409 });
  ensureBuildWorker();
  return privateJson({ task: publicTask(task) }, { status: 202 });
}
