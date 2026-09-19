import path from "node:path";
import Database from "better-sqlite3";
import { ensureStorageDirs, STORAGE_ROOT } from "./storage";
import type { ModelChoice } from "./types";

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
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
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

    CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project_id);
    CREATE INDEX IF NOT EXISTS idx_generations_project ON generations(project_id);
  `);

  addColumn(db, "projects", "model", "TEXT NOT NULL DEFAULT 'qwen'");
  // The canonical instruction set for a model group. Every version in the group
  // is an attempt at THIS, whichever method produced it — which is what makes
  // "try another method" meaningful rather than a fresh unrelated request.
  addColumn(db, "projects", "brief", "TEXT");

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
  addColumn(db, "jobs", "prompt", "TEXT");
  // 'upload' — the user attached an image; 'generated' — a frontier image model
  // drew the reference from a text prompt.
  addColumn(db, "jobs", "reference_source", "TEXT NOT NULL DEFAULT 'upload'");
  // Which image model drew it, when reference_source = 'generated'.
  addColumn(db, "jobs", "reference_model", "TEXT");

  return db;
}

export const db = globalThis.__stlhubDb ?? createDb();
if (process.env.NODE_ENV !== "production") {
  globalThis.__stlhubDb = db;
}

export type ProjectRow = {
  id: string;
  name: string;
  model: ModelChoice;
  brief: string | null;
  created_at: number;
  updated_at: number;
};

export type MessageRow = {
  id: string;
  project_id: string;
  role: "user" | "assistant";
  content: string;
  created_at: number;
};

export type GenerationSource = "openscad" | "trellis";
export type BuildMethod = "parametric" | "generated-image" | "uploaded-image";

export type GenerationRow = {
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
};
