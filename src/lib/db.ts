import path from "node:path";
import Database from "better-sqlite3";
import { enableWal } from "./sqliteStartup";
import { withRefinement } from "./brief";
import { ensureStorageDirs, STORAGE_ROOT } from "./storage";
import type { ModelChoice } from "./types";
import { isModelChoice, selectionFields } from "./modelChoices";

ensureStorageDirs();

declare global {
  var __stlhubDb: Database.Database | undefined;
}

/** Idempotent `ADD COLUMN`, since SQLite has no `IF NOT EXISTS` for columns. */
function addColumn(db: Database.Database, table: string, column: string, ddl: string) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

function createDb() {
  const db = new Database(path.join(STORAGE_ROOT, "app.db"));
  try {
    enableWal(db);
    db.pragma("foreign_keys = ON");
    // A delivered withdrawal must never outlive its deletion commit.
    db.pragma("synchronous = FULL");

    // The schema work below runs as ONE immediate transaction. `next build` and a
    // rolling deploy both evaluate this module in several processes at once, and
    // addColumn is check-then-alter: on a fresh database two of them saw no
    // `brief` column and both added it, failing the build with "duplicate column
    // name" (caught by CI's clean filesystem, 2026-09-19). BEGIN IMMEDIATE takes
    // the write lock up front, so a second process waits — better-sqlite3's 5s
    // busy timeout — and then finds the work already done.
    db.transaction(() => migrate(db)).immediate();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function migrate(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mesh_withdrawals (
      remote_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS release_control (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), release_id TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS release_admissions (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT 'qwen',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS generations (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      scad_code TEXT NOT NULL,
      has_stl INTEGER NOT NULL DEFAULT 0,
      has_thumbnail INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      created_at INTEGER NOT NULL
    );

    -- Reserve a publication path before touching the filesystem. A committed
    -- receipt outlives its preview, even when the client loses the response.
    CREATE TABLE IF NOT EXISTS mesh_saves (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      preview_id TEXT NOT NULL,
      parent_id TEXT NOT NULL,
      generation_id TEXT NOT NULL UNIQUE,
      fingerprint TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      committed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(project_id, preview_id)
    );

    CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project_id);
    CREATE INDEX IF NOT EXISTS idx_generations_project ON generations(project_id);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS reference_sets (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      brief TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'generating',
      selected_id TEXT, job_id TEXT, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reference_candidates (
      id TEXT PRIMARY KEY, set_id TEXT NOT NULL REFERENCES reference_sets(id) ON DELETE CASCADE,
      model TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      image BLOB, note TEXT, error TEXT, diagnostics TEXT
    );
    CREATE INDEX IF NOT EXISTS reference_sets_project ON reference_sets(project_id, created_at);
  `);
  addColumn(db, "generations", "operation_report", "TEXT");
  addColumn(db, "generations", "engineering_review", "TEXT");
  addColumn(db, "generations", "parent_generation_id", "TEXT");
  addColumn(db, "generations", "stl_frame", "TEXT");
  addColumn(db, "generations", "original_sha256", "TEXT");
  addColumn(db, "generations", "raw_available", "INTEGER NOT NULL DEFAULT 0");
  addColumn(db, "projects", "model", "TEXT NOT NULL DEFAULT 'qwen'");
  // The canonical instruction set for a model group. Every version in the group
  // is an attempt at THIS, whichever method produced it — which is what makes
  // "try another method" meaningful rather than a fresh unrelated request.
  addColumn(db, "projects", "brief", "TEXT");

  const projectColumns = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
  if (!projectColumns.some((column) => column.name === "owner_identity")) {
    db.exec("ALTER TABLE projects ADD COLUMN owner_identity TEXT");
    // The owner explicitly assigned all pre-privacy models to this account.
    db.prepare("UPDATE projects SET owner_identity = ?").run("karl@wehden.com");
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_identity, updated_at);
    CREATE TRIGGER IF NOT EXISTS projects_require_owner BEFORE INSERT ON projects
      WHEN NEW.owner_identity IS NULL OR length(trim(NEW.owner_identity)) = 0
      BEGIN SELECT RAISE(ABORT, 'project owner is required'); END;
    CREATE TRIGGER IF NOT EXISTS projects_keep_owner BEFORE UPDATE OF owner_identity ON projects
      WHEN NEW.owner_identity IS NOT OLD.owner_identity
      BEGIN SELECT RAISE(ABORT, 'project owner is immutable'); END;
  `);

  // Projects made before the Claude CLI provider was removed still say 'claude'.
  // Nothing serves that value any more, so requests would fall through to the
  // cluster model while the UI kept calling it Claude. OpenRouter is its direct
  // successor (it defaults to a Claude model), so migrate rather than guess per
  // request. Any other unrecognised value gets the same treatment.
  addColumn(db, "projects", "model_policy", "TEXT");
  addColumn(db, "projects", "model_provider", "TEXT");
  addColumn(db, "projects", "model_id", "TEXT");
  const legacyProjects = db.prepare("SELECT id, model FROM projects WHERE model_policy IS NULL").all() as { id: string; model: string }[];
  const migrateSelection = db.prepare("UPDATE projects SET model = @model, model_policy = @model_policy, model_provider = @model_provider, model_id = @model_id WHERE id = @id");
  for (const project of legacyProjects) {
    const model = isModelChoice(project.model) ? project.model : "openrouter";
    migrateSelection.run({ id: project.id, model, ...selectionFields(model) });
  }
  addColumn(db, "messages", "model_attribution", "TEXT");
  addColumn(db, "generations", "model_attribution", "TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS design_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    attribution TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    error TEXT
  )`);

  addColumn(db, "design_runs", "provider_diagnostics", "TEXT");

  // Pre-upgrade projects have no brief, which disables "try another method" for
  // them permanently. Their thread IS their brief: the first user message names
  // the object and each later one refined it — folded in the same way a live
  // chat turn now does, so the backfilled brief describes the design as it
  // stands rather than as it started.
  const briefless = db
    .prepare(
      `SELECT id FROM projects p WHERE brief IS NULL
         AND EXISTS (SELECT 1 FROM messages m WHERE m.project_id = p.id AND m.role = 'user')`
    )
    .all() as { id: string }[];
  if (briefless.length > 0) {
    const userMessages = db.prepare(
      "SELECT content FROM messages WHERE project_id = ? AND role = 'user' ORDER BY created_at ASC"
    );
    const setBrief = db.prepare("UPDATE projects SET brief = ? WHERE id = ?");
    db.transaction(() => {
      for (const { id } of briefless) {
        const turns = userMessages.all(id) as { content: string }[];
        const brief = turns.reduce<string | null>((acc, m) => withRefinement(acc, m.content), null);
        if (brief) setBrief.run(brief, id);
      }
    })();
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS build_tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      result TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_build_tasks_active ON build_tasks(project_id)
      WHERE status IN ('queued', 'running');
  `);

  // Where the geometry came from. TRELLIS generations carry an empty scad_code
  // (the column is NOT NULL from the original schema), so `source` — not the
  // presence of a script — is the discriminator.
  addColumn(db, "generations", "source", "TEXT NOT NULL DEFAULT 'openscad'");
  // Which of the three build methods produced this version. Finer than `source`,
  // which only says script-vs-mesh: both reconstruction methods yield a mesh.
  addColumn(db, "generations", "method", "TEXT NOT NULL DEFAULT 'parametric'");

  // VLM outputs, all nullable: absent means "not looked at yet", which is
  // different from "looked at and found nothing".
  addColumn(db, "generations", "caption", "TEXT");
  addColumn(db, "generations", "caption_tags", "TEXT"); // JSON array
  addColumn(db, "generations", "review_matches", "INTEGER"); // 1/0, null = unreviewed
  addColumn(db, "generations", "review_json", "TEXT");
  addColumn(db, "generations", "printability_json", "TEXT");
  // Which VLM endpoint answered — the failover list means this varies, and it is
  // the only way to tell a GPU answer from a CPU-fallback answer after the fact.
  addColumn(db, "generations", "vlm_endpoint", "TEXT");

  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      stage TEXT,
      progress REAL NOT NULL DEFAULT 0,
      error TEXT,
      reference_brief TEXT,
      generation_id TEXT,
      remote_job_id TEXT,
      report_json TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_project ON jobs(project_id);
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
  `);

  // The request the job came from, kept so the finished mesh can be evaluated
  // against what was actually asked for — the reconstruction path has no
  // OpenSCAD source to compare, so this is the only record of intent.
  addColumn(db, "jobs", "mesh_acked", "INTEGER NOT NULL DEFAULT 0");
  addColumn(db, "jobs", "mesh_retry_safe", "INTEGER NOT NULL DEFAULT 0");
  addColumn(db, "jobs", "mesh_submission_json", "TEXT");
  addColumn(db, "jobs", "requested_frame", "TEXT");
  addColumn(db, "jobs", "prompt", "TEXT");
  // 'upload' — the user attached an image; 'generated' — a frontier image model
  // drew the reference from a text prompt.
  addColumn(db, "jobs", "reference_source", "TEXT NOT NULL DEFAULT 'upload'");
  // Which image model drew it, when reference_source = 'generated'.
  addColumn(db, "jobs", "reference_model", "TEXT");
  // When the mesh service actually began work, as opposed to when we queued it.
  // The service is strictly serial, so time spent waiting behind other jobs must
  // not count against this job's deadline.
  addColumn(db, "jobs", "started_at", "INTEGER");
  // Since when polls have been failing, or null while they succeed. A single
  // dropped poll must not abandon a reconstruction that is still running.
  addColumn(db, "jobs", "poll_failing_since", "INTEGER");

  addColumn(db, "build_tasks", "retry_key", "TEXT");
  addColumn(db, "build_tasks", "request_fingerprint", "TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS build_tasks_retry_key ON build_tasks(retry_key) WHERE retry_key IS NOT NULL");

}

export const db = globalThis.__stlhubDb ?? createDb();
if (process.env.NODE_ENV !== "production") {
  globalThis.__stlhubDb = db;
}

export type ProjectRow = {
  id: string;
  owner_identity: string;
  name: string;
  model: ModelChoice;
  model_policy: string;
  model_provider: string;
  model_id: string | null;
  brief: string | null;
  created_at: number;
  updated_at: number;
};

export type MessageRow = {
  model_attribution: string | null;
  id: string;
  project_id: string;
  role: "user" | "assistant";
  content: string;
  created_at: number;
};

export type GenerationSource = "openscad" | "trellis" | "imported";
export type BuildMethod = "parametric" | "generated-image" | "uploaded-image" | "imported-stl";

export type GenerationRow = {
  engineering_review: string | null;
  operation_report: string | null;
  parent_generation_id: string | null;
  raw_available: number;
  stl_frame: string | null;
  original_sha256: string | null;
  model_attribution: string | null;
  id: string;
  project_id: string;
  scad_code: string;
  has_stl: number;
  has_thumbnail: number;
  error: string | null;
  created_at: number;
  source: GenerationSource;
  method: BuildMethod;
  caption: string | null;
  caption_tags: string | null;
  review_matches: number | null;
  review_json: string | null;
  printability_json: string | null;
  vlm_endpoint: string | null;
};

export type JobKind = "trellis";
export type JobStatus = "queued" | "running" | "done" | "error";
export type ReferenceSource = "upload" | "generated";

export type JobRow = {
  requested_frame: string | null;
  id: string;
  project_id: string;
  kind: JobKind;
  status: JobStatus;
  stage: string | null;
  progress: number;
  error: string | null;
  reference_brief: string | null;
  generation_id: string | null;
  remote_job_id: string | null;
  report_json: string | null;
  created_at: number;
  updated_at: number;
  prompt: string | null;
  reference_source: ReferenceSource;
  reference_model: string | null;
  started_at: number | null;
  poll_failing_since: number | null;
};
