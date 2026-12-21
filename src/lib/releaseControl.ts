import { getOwnedProject } from "./queries";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { db } from "./db";
import { authenticationRequired, requestIdentity, privateJson } from "./identity";

export class ReleaseDraining extends Error {}
export const releaseDeferred = () => privateJson({ error: "An update is in progress. Your saved work is safe. Please retry shortly." }, { status: 503, headers: { "Retry-After": "30" } });

export function assertAdmissionsOpen() {
  if (db.prepare("SELECT release_id FROM release_control WHERE singleton = 1").get())
    throw new ReleaseDraining();
}

// The drain change and admission insertion serialize in SQLite, including across
// Next server processes. No expiring lease can misclassify a slow mutation as idle.
export async function withAdmission(work: () => Promise<Response>): Promise<Response> {
  const id = randomUUID();
  try {
    db.transaction(() => {
      assertAdmissionsOpen();
      db.prepare("INSERT INTO release_admissions(id, created_at) VALUES (?, ?)").run(id, Date.now());
    }).immediate();
  } catch (error) {
    if (error instanceof ReleaseDraining) return releaseDeferred();
    throw error;
  }
  try { return await work(); }
  finally { db.prepare("DELETE FROM release_admissions WHERE id = ?").run(id); }
}

export function authenticatedRelease(request: Request): boolean {
  const token = process.env.RELEASE_CONTROL_TOKEN;
  if (!token || token.length < 32) return false;
  const expected = Buffer.from(`Bearer ${token}`), actual = Buffer.from(request.headers.get("authorization") ?? "");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function setReleaseDrain(id: string, draining: boolean) {
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(id)) throw new Error("Invalid release identifier");
  db.transaction(() => {
    const existing = db.prepare("SELECT release_id FROM release_control WHERE singleton = 1").get() as { release_id: string } | undefined;
    if (existing && existing.release_id !== id) throw new Error("Another release owns the drain; operator reconciliation required");
    if (draining) db.prepare("INSERT OR IGNORE INTO release_control(singleton, release_id, created_at) VALUES (1, ?, ?)").run(id, Date.now());
    else db.prepare("DELETE FROM release_control WHERE singleton = 1 AND release_id = ?").run(id);
  }).immediate();
}

export function releaseActivity() {
  return db.transaction(() => {
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  return {
    protocol: 1,
    drain: db.prepare("SELECT release_id, created_at FROM release_control WHERE singleton = 1").get() ?? null,
    withdrawals: count("SELECT COUNT(*) AS n FROM mesh_withdrawals"),
    admissions: count("SELECT COUNT(*) AS n FROM release_admissions"),
    tasks: count("SELECT COUNT(*) AS n FROM build_tasks WHERE status IN ('queued','running')"),
    jobs: count("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')"),
  };
  }).deferred();
}

// Background work accepted by an existing task may finish during a drain.
// Persist its presence so a slow provider call cannot disappear from CD's view.
export async function trackAcceptedWork<T>(work: () => Promise<T>): Promise<T> {
  const id = randomUUID();
  db.prepare("INSERT INTO release_admissions(id, created_at) VALUES (?, ?)").run(id, Date.now());
  try { return await work(); }
  finally { db.prepare("DELETE FROM release_admissions WHERE id = ?").run(id); }
}

export async function withAuthenticatedAdmission(request: Request, projectId: string | undefined, work: () => Promise<Response>) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  if (projectId && !getOwnedProject(projectId, identity)) return privateJson({ error: "Project not found" }, { status: 404 });
  return withAdmission(work);
}

export async function trackOptionalWork(work: () => Promise<void>): Promise<void> {
  const id = randomUUID();
  try {
    db.transaction(() => {
      assertAdmissionsOpen();
      db.prepare("INSERT INTO release_admissions(id, created_at) VALUES (?, ?)").run(id, Date.now());
    }).immediate();
  } catch (error) {
    if (error instanceof ReleaseDraining) return;
    throw error;
  }
  try { await work(); }
  finally { db.prepare("DELETE FROM release_admissions WHERE id = ?").run(id); }
}
