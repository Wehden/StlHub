import { failureCategory } from "./failureSummary";
import type { CompletionDiagnostics } from "./completion";
import { randomUUID } from "node:crypto";
import type { ModelAttribution } from "./types";
import {
  db,
  type GenerationRow,
  type BuildMethod,
  type GenerationSource,
  type JobKind,
  type JobRow,
  type ReferenceSource,
  type MessageRow,
  type ProjectRow,
} from "./db";
import { DEFAULT_MODEL, selectionFields, type ModelChoice } from "./modelChoices";

export function createProject(
  ownerIdentity: string,
  name: string,
  model: ModelChoice = DEFAULT_MODEL,
  brief: string | null = null
): ProjectRow {
  const now = Date.now();
  const project: ProjectRow = {
    id: randomUUID(),
    owner_identity: ownerIdentity,
    name,
    model,
    ...selectionFields(model),
    brief,
    created_at: now,
    updated_at: now,
  };
  db.prepare(
    `INSERT INTO projects (id, owner_identity, name, model, model_policy, model_provider, model_id, brief, created_at, updated_at)
     VALUES (@id, @owner_identity, @name, @model, @model_policy, @model_provider, @model_id, @brief, @created_at, @updated_at)`
  ).run(project);
  return project;
}

/** The instruction set every version in this group is an attempt at. */
export function setProjectBrief(id: string, brief: string) {
  db.prepare("UPDATE projects SET brief = ?, updated_at = ? WHERE id = ?").run(
    brief,
    Date.now(),
    id
  );
}

export type ProjectSummary = ProjectRow & {
  latest_generation_id: string | null;
  has_thumbnail: number;
  caption: string | null;
  caption_tags: string | null;
};

/**
 * Gallery rows: each project with its newest renderable generation, and that
 * generation's VLM caption so the gallery can be read and searched.
 */
export function listProjects(ownerIdentity: string): ProjectSummary[] {
  return db
    .prepare(
      `SELECT p.*,
        g.id AS latest_generation_id,
        COALESCE(g.has_thumbnail, 0) AS has_thumbnail,
        g.caption AS caption,
        g.caption_tags AS caption_tags
       FROM projects p
       LEFT JOIN generations g ON g.id = (
         SELECT id FROM generations
         WHERE project_id = p.id AND has_stl = 1
         ORDER BY created_at DESC LIMIT 1
       )
       WHERE p.owner_identity = ? ORDER BY p.updated_at DESC`
    )
    .all(ownerIdentity) as ProjectSummary[];
}

export function getOwnedProject(id: string, ownerIdentity: string): ProjectRow | undefined {
  return db.prepare("SELECT * FROM projects WHERE id = ? AND owner_identity = ?")
    .get(id, ownerIdentity) as ProjectRow | undefined;
}

export function getOwnedGeneration(id: string, ownerIdentity: string): GenerationRow | undefined {
  return db.prepare(`SELECT g.* FROM generations g JOIN projects p ON p.id = g.project_id
    WHERE g.id = ? AND p.owner_identity = ?`).get(id, ownerIdentity) as GenerationRow | undefined;
}

export function getOwnedJob(id: string, ownerIdentity: string): JobRow | undefined {
  return db.prepare(`SELECT j.* FROM jobs j JOIN projects p ON p.id = j.project_id
    WHERE j.id = ? AND p.owner_identity = ?`).get(id, ownerIdentity) as JobRow | undefined;
}

export function getProject(id: string): ProjectRow | undefined {
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
}

export function renameProject(id: string, name: string) {
  db.prepare("UPDATE projects SET name = ?, updated_at = ? WHERE id = ?").run(name, Date.now(), id);
}

export function setProjectModel(id: string, model: ModelChoice) {
  db.prepare("UPDATE projects SET model = @model, model_policy = @model_policy, model_provider = @model_provider, model_id = @model_id, updated_at = @now WHERE id = @id")
    .run({ id, model, now: Date.now(), ...selectionFields(model) });
}

export function touchProject(id: string) {
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(Date.now(), id);
}

export function deleteProject(id: string) {
  db.prepare("DELETE FROM projects WHERE id = ?").run(id);
}

export function getMessages(projectId: string): MessageRow[] {
  return db
    .prepare("SELECT * FROM messages WHERE project_id = ? ORDER BY created_at ASC")
    .all(projectId) as MessageRow[];
}

export function addMessage(
  projectId: string,
  role: "user" | "assistant",
  content: string,
  attribution: ModelAttribution | null = null
): MessageRow {
  const message: MessageRow = {
    id: randomUUID(),
    project_id: projectId,
    role,
    content,
    model_attribution: attribution ? JSON.stringify(attribution) : null,
    created_at: Date.now(),
  };
  db.prepare(
    "INSERT INTO messages (id, project_id, role, content, created_at, model_attribution) VALUES (@id, @project_id, @role, @content, @created_at, @model_attribution)"
  ).run(message);
  return message;
}

export function getGenerations(projectId: string): GenerationRow[] {
  return db
    .prepare("SELECT * FROM generations WHERE project_id = ? ORDER BY created_at ASC")
    .all(projectId) as GenerationRow[];
}

export function getGeneration(id: string): GenerationRow | undefined {
  return db.prepare("SELECT * FROM generations WHERE id = ?").get(id) as GenerationRow | undefined;
}

export function getLatestGeneration(projectId: string): GenerationRow | undefined {
  return db
    .prepare("SELECT * FROM generations WHERE project_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(projectId) as GenerationRow | undefined;
}

export function addGeneration(
  projectId: string,
  scadCode: string,
  hasStl: boolean,
  hasThumbnail: boolean,
  error: string | null,
  id: string = randomUUID(),
  source: GenerationSource = "openscad",
  method: BuildMethod = "parametric",
  attribution: ModelAttribution | null = null
): GenerationRow {
  db.prepare(
    `INSERT INTO generations
       (id, project_id, scad_code, has_stl, has_thumbnail, error, created_at, source, method, model_attribution)
     VALUES (@id, @project_id, @scad_code, @has_stl, @has_thumbnail, @error, @created_at,
             @source, @method, @model_attribution)`
  ).run({
    id,
    project_id: projectId,
    scad_code: scadCode,
    has_stl: hasStl ? 1 : 0,
    has_thumbnail: hasThumbnail ? 1 : 0,
    error,
    created_at: Date.now(),
    source,
    method,
    model_attribution: attribution ? JSON.stringify(attribution) : null,
  });
  return getGeneration(id)!;
}

const METHOD_LABEL: Record<BuildMethod, string> = {
  parametric: "Parametric",
  "generated-image": "Generated image",
  "uploaded-image": "Your image",
  "imported-stl": "Imported STL",
};

export function methodLabel(method: BuildMethod): string {
  return METHOD_LABEL[method] ?? method;
}

// ── VLM results ──────────────────────────────────────────────────────────────

export function setGenerationReview(
  id: string,
  matches: boolean,
  reviewJson: string,
  endpoint: string
) {
  db.prepare(
    "UPDATE generations SET review_matches = ?, review_json = ?, vlm_endpoint = ? WHERE id = ?"
  ).run(matches ? 1 : 0, reviewJson, endpoint, id);
}

export function setGenerationCaption(id: string, caption: string, tags: string[]) {
  db.prepare("UPDATE generations SET caption = ?, caption_tags = ? WHERE id = ?").run(
    caption,
    JSON.stringify(tags),
    id
  );
}

export function setGenerationPrintability(id: string, critiqueJson: string) {
  db.prepare("UPDATE generations SET printability_json = ? WHERE id = ?").run(critiqueJson, id);
}

// ── TRELLIS jobs ─────────────────────────────────────────────────────────────

export function createJob(
  projectId: string,
  kind: JobKind,
  options: {
    id?: string;
    prompt?: string | null;
    requestedFrame?: string | null;
    referenceSource?: ReferenceSource;
    referenceModel?: string | null;
  } = {}
): JobRow {
  const now = Date.now();
  const id = options.id ?? randomUUID();
  db.prepare(
    `INSERT INTO jobs
       (id, project_id, kind, status, stage, progress, created_at, updated_at,
        prompt, reference_source, reference_model, requested_frame)
     VALUES (?, ?, ?, 'queued', 'queued', 0, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    projectId,
    kind,
    now,
    now,
    options.prompt ?? null,
    options.referenceSource ?? "upload",
    options.referenceModel ?? null,
    options.requestedFrame ?? null
  );
  return getJob(id)!;
}

export function getJob(id: string): JobRow | undefined {
  return db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
}

export function listJobs(projectId: string): JobRow[] {
  return db
    .prepare("SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at DESC")
    .all(projectId) as JobRow[];
}

/** Jobs that a restarted pod should resume watching. */
export function listActiveJobs(): JobRow[] {
  return db
    .prepare("SELECT * FROM jobs WHERE status IN ('queued','running') ORDER BY created_at ASC")
    .all() as JobRow[];
}

export function updateJob(
  id: string,
  patch: Partial<
    Pick<
      JobRow,
      | "status"
      | "stage"
      | "progress"
      | "error"
      | "reference_brief"
      | "generation_id"
      | "remote_job_id"
      | "report_json"
      | "started_at"
      | "poll_failing_since"
    >
  >
) {
  const keys = Object.keys(patch) as (keyof typeof patch)[];
  if (keys.length === 0) return;
  const assignments = keys.map((k) => `${k} = @${k}`).join(", ");
  db.prepare(`UPDATE jobs SET ${assignments}, updated_at = @updated_at WHERE id = @id`).run({
    ...patch,
    id,
    updated_at: Date.now(),
  });
}

export function failJob(id: string, message: string) {
  updateJob(id, { status: "error", error: message, stage: "failed" });
}

// ── Activity feed ────────────────────────────────────────────────────────────

export type ActivityEvent = {
  at: number;
  kind: "project" | "generation" | "job" | "task";
  status: "ok" | "warn" | "error" | "info";
  project_id: string;
  project_name: string;
  owner_identity: string;
  detail: string;
  generation_id: string | null;
};

/**
 * A merged, newest-first feed of what has happened.
 *
 * Derived from the existing tables rather than an events table: every row here
 * already records a timestamped fact, and a separate log would be a second thing
 * to keep true. Bounded queries merged in JS beats a UNION that has to
 * agree on column shape.
 *
 * `ownerIdentity` scopes the feed to one person's projects (the landing page);
 * omit it for the admin feed across everyone.
 */
function queryActivity(ownerIdentity: string | undefined, limit: number): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  const ownerFilter = ownerIdentity ? "WHERE p.owner_identity = ?" : "";
  const ownerArgs = ownerIdentity ? [ownerIdentity] : [];

  const projects = db
    .prepare(
      `SELECT id, name, owner_identity, created_at FROM projects p ${ownerFilter}
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(...ownerArgs, limit) as { id: string; name: string; owner_identity: string; created_at: number }[];
  for (const p of projects) {
    events.push({
      at: p.created_at,
      kind: "project",
      status: "info",
      project_id: p.id,
      project_name: p.name,
      owner_identity: p.owner_identity,
      detail: "Model created",
      generation_id: null,
    });
  }

  const generations = db
    .prepare(
      `SELECT g.id, g.project_id, g.created_at, g.error, g.source, g.method, g.has_stl, g.has_thumbnail,
              g.review_matches, g.caption, p.name AS project_name, p.owner_identity
         FROM generations g JOIN projects p ON p.id = g.project_id
        ${ownerFilter} ORDER BY g.created_at DESC LIMIT ?`
    )
    .all(...ownerArgs, limit) as {
    id: string;
    project_id: string;
    created_at: number;
    error: string | null;
    source: string;
    method: string;
    has_stl: number;
    has_thumbnail: number;
    review_matches: number | null;
    caption: string | null;
    project_name: string;
    owner_identity: string;
  }[];
  for (const g of generations) {
    let detail: string;
    let status: ActivityEvent["status"];
    if (g.error) {
      detail = `Failed to compile — ${g.error.split("\n")[0].slice(0, 120)}`;
      status = "error";
    } else if (g.has_stl && !g.has_thumbnail) {
      detail = "STL ready; preview unavailable and visual checks have not run";
      status = "warn";
    } else if (g.review_matches === 0) {
      detail = g.caption
        ? `Built "${g.caption}" — visual check flagged a mismatch`
        : "Built a version — visual check flagged a mismatch";
      status = "warn";
    } else {
      const what = g.source === "imported" ? "Imported or edited an STL" : g.source === "trellis" ? "Reconstructed a mesh" : "Built a version";
      detail = g.caption ? `${what} — ${g.caption}` : what;
      status = g.has_stl ? "ok" : "warn";
    }
    detail = `[${methodLabel((g.method ?? "parametric") as BuildMethod)}] ${detail}`;
    events.push({
      at: g.created_at,
      kind: "generation",
      status,
      project_id: g.project_id,
      project_name: g.project_name,
      owner_identity: g.owner_identity,
      detail,
      generation_id: g.id,
    });
  }

  const jobs = db
    .prepare(
      `SELECT j.id, j.project_id, j.updated_at, j.status, j.stage, j.error,
              j.reference_source, p.name AS project_name, p.owner_identity
         FROM jobs j JOIN projects p ON p.id = j.project_id
        ${ownerFilter} ORDER BY j.updated_at DESC LIMIT ?`
    )
    .all(...ownerArgs, limit) as {
    id: string;
    project_id: string;
    updated_at: number;
    status: string;
    stage: string | null;
    error: string | null;
    reference_source: string;
    project_name: string;
    owner_identity: string;
  }[];
  for (const j of jobs) {
    const origin = j.reference_source === "generated" ? "Generated image → 3D" : "Image → 3D";
    events.push({
      at: j.updated_at,
      kind: "job",
      status: j.status === "error" ? "error" : j.status === "done" ? "ok" : "info",
      project_id: j.project_id,
      project_name: j.project_name,
      owner_identity: j.owner_identity,
      detail:
        j.status === "error"
          ? `${origin} failed — ${(j.error ?? "").slice(0, 120)}`
          : j.status === "done"
            ? `${origin} finished`
            : `${origin} — ${j.stage ?? j.status}`,
      generation_id: null,
    });
  }

  const tasks = db.prepare(`SELECT t.updated_at, t.status, t.kind, t.error, t.project_id, p.name AS project_name, p.owner_identity
    FROM build_tasks t JOIN projects p ON p.id = t.project_id
    ${ownerFilter} ORDER BY t.updated_at DESC LIMIT ?`).all(...ownerArgs, limit) as {
      updated_at: number; status: string; kind: string; error: string | null;
      project_id: string; project_name: string; owner_identity: string;
    }[];
  for (const t of tasks) events.push({
    at: t.updated_at, kind: "task", status: t.status === "error" ? "error" : "info",
    project_id: t.project_id, project_name: t.project_name, owner_identity: t.owner_identity,
    detail: `${t.kind} request — ${t.status}${t.error ? `: ${t.error.slice(0, 120)}` : ""}`,
    generation_id: null,
  });

  return events.sort((a, b) => b.at - a.at).slice(0, limit);
}

export function listActivity(ownerIdentity: string, limit = 40): ActivityEvent[] {
  return queryActivity(ownerIdentity, limit);
}

export function listAllActivity(limit = 100): ActivityEvent[] {
  return queryActivity(undefined, limit);
}

// ── Admin ─────────────────────────────────────────────────────────────────────

export type AdminUserSummary = {
  owner_identity: string;
  project_count: number;
  generation_count: number;
  success_count: number;
  error_count: number;
  task_error_count: number;
  job_error_count: number;
  first_project_at: number;
  last_activity_at: number;
};

/** One row per distinct identity that owns at least one project — there is no users table. */
export function listAllUsers(): AdminUserSummary[] {
  return db
    .prepare(
      `SELECT p.owner_identity,
              COUNT(DISTINCT p.id) AS project_count,
              COUNT(g.id) AS generation_count,
              SUM(CASE WHEN g.has_stl = 1 AND g.error IS NULL THEN 1 ELSE 0 END) AS success_count,
              SUM(CASE WHEN g.error IS NOT NULL THEN 1 ELSE 0 END) AS error_count,
              MIN(p.created_at) AS first_project_at,
              (SELECT COUNT(*) FROM build_tasks t JOIN projects tp ON tp.id = t.project_id
                WHERE tp.owner_identity = p.owner_identity AND t.status = 'error') AS task_error_count,
              (SELECT COUNT(*) FROM jobs j JOIN projects jp ON jp.id = j.project_id
                WHERE jp.owner_identity = p.owner_identity AND j.status = 'error') AS job_error_count,
              MAX(MAX(p.updated_at, COALESCE(g.created_at, 0),
                COALESCE((SELECT MAX(updated_at) FROM build_tasks WHERE project_id = p.id), 0),
                COALESCE((SELECT MAX(updated_at) FROM jobs WHERE project_id = p.id), 0))) AS last_activity_at
         FROM projects p
         LEFT JOIN generations g ON g.project_id = p.id
        GROUP BY p.owner_identity
        ORDER BY last_activity_at DESC`
    )
    .all() as AdminUserSummary[];
}

export function listProjectIdsForIdentity(ownerIdentity: string): string[] {
  return (
    db.prepare("SELECT id FROM projects WHERE owner_identity = ?").all(ownerIdentity) as { id: string }[]
  ).map((row) => row.id);
}

export type AdminActivitySummary = {
  windowMs: number;
  activeUsers: number;
  totalGenerations: number;
  successCount: number;
  errorCount: number;
  topErrors: { message: string; count: number; last_at: number; example: string }[];
  byMethod: { method: string; count: number }[];
  totalTasks: number;
  taskErrorCount: number;
  totalJobs: number;
  jobErrorCount: number;
};

/**
 * A rollup over a recent time window, meant to answer "what's worth fixing":
 * recurring error messages point at a prompt or OpenSCAD gap, a lopsided
 * byMethod split shows which build path people actually use.
 */
export function summarizeActivity(windowMs: number): AdminActivitySummary {
  const since = Date.now() - windowMs;

  const generations = db
    .prepare(
      `SELECT g.error, g.method, g.has_stl, g.created_at, p.owner_identity
         FROM generations g JOIN projects p ON p.id = g.project_id
        WHERE g.created_at >= ?`
    )
    .all(since) as { error: string | null; method: string | null; has_stl: number; created_at: number; owner_identity: string }[];

  const jobs = db.prepare(`SELECT j.status, j.error, j.updated_at, p.owner_identity FROM jobs j
    JOIN projects p ON p.id = j.project_id WHERE j.updated_at >= ?`).all(since) as { status: string; error: string | null; updated_at: number; owner_identity: string }[];
  const tasks = db.prepare(`SELECT t.status, t.error, t.result, t.updated_at, p.owner_identity FROM build_tasks t
    JOIN projects p ON p.id = t.project_id WHERE t.updated_at >= ?`).all(since) as {
      status: string; error: string | null; result: string | null; updated_at: number; owner_identity: string;
    }[];

  const activeUsers = new Set<string>();
  const errorCounts = new Map<string, { count: number; last_at: number; example: string }>();
  function recordError(error: string, at: number) {
    const key = failureCategory(error);
    const previous = errorCounts.get(key);
    errorCounts.set(key, { count: (previous?.count ?? 0) + 1,
      last_at: Math.max(previous?.last_at ?? 0, at),
      example: previous && previous.last_at > at ? previous.example : error.slice(0, 2000) });
  }
  const methodCounts = new Map<string, number>();
  let successCount = 0;
  let errorCount = 0;

  for (const g of generations) {
    activeUsers.add(g.owner_identity);
    const method = methodLabel((g.method ?? "parametric") as BuildMethod);
    methodCounts.set(method, (methodCounts.get(method) ?? 0) + 1);
    if (g.error) {
      errorCount++;
      recordError(g.error, g.created_at);
    } else if (g.has_stl) {
      successCount++;
    }
  }

  // Stage counts stay separate: a successful request may only have queued a mesh job.
  // Do not count a job error twice when the request returns that same failed job.
  for (const entry of [...jobs, ...tasks]) {
    activeUsers.add(entry.owner_identity);
    if (entry.status !== "error" || !entry.error) continue;
    if ("result" in entry && typeof entry.result === "string" && entry.result) {
      try { if (JSON.parse(entry.result).job?.status === "error") continue; } catch { /* legacy result */ }
    }
    recordError(entry.error, entry.updated_at);
  }
  const projects = db.prepare("SELECT DISTINCT owner_identity FROM projects WHERE updated_at >= ?").all(since) as { owner_identity: string }[];
  for (const project of projects) activeUsers.add(project.owner_identity);

  return {
    windowMs,
    activeUsers: activeUsers.size,
    totalGenerations: generations.length,
    successCount,
    errorCount,
    topErrors: [...errorCounts.entries()]
      .sort((a, b) => b[1].count - a[1].count || b[1].last_at - a[1].last_at)
      .slice(0, 10)
      .map(([message, detail]) => ({ message, ...detail })),
    byMethod: [...methodCounts.entries()].map(([method, count]) => ({ method, count })),
    totalTasks: tasks.length,
    taskErrorCount: tasks.filter(t => t.status === "error").length,
    totalJobs: jobs.length,
    jobErrorCount: jobs.filter((j) => j.status === "error").length,
  };
}

export function startDesignRun(projectId: string, attribution: ModelAttribution) {
  const id = randomUUID();
  db.prepare("INSERT INTO design_runs (id, project_id, attribution, status, created_at) VALUES (?, ?, ?, 'running', ?)")
    .run(id, projectId, JSON.stringify(attribution), Date.now());
  return id;
}

export function finishDesignRun(id: string, attribution: ModelAttribution, error: string | null = null, diagnostics?: CompletionDiagnostics) {
  db.prepare("UPDATE design_runs SET attribution = ?, status = ?, error = ?, provider_diagnostics = ? WHERE id = ?")
    .run(JSON.stringify(attribution), error ? "failed" : "completed", error, diagnostics ? JSON.stringify(diagnostics) : null, id);
}

export function setMeshMetadata(id: string, metadata: { report?: string; parent?: string; raw?: boolean }) {
  db.prepare("UPDATE generations SET operation_report = COALESCE(?, operation_report), parent_generation_id = COALESCE(?, parent_generation_id), raw_available = COALESCE(?, raw_available) WHERE id = ?")
    .run(metadata.report ?? null, metadata.parent ?? null, metadata.raw === undefined ? null : Number(metadata.raw), id);
}
