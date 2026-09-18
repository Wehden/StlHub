import path from "node:path";
import Database from "better-sqlite3";
import { ensureStorageDirs, STORAGE_ROOT } from "./storage";

ensureStorageDirs();

declare global {
  var __stlhubDb: Database.Database | undefined;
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

  const projectColumns = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
  if (!projectColumns.some((c) => c.name === "model")) {
    db.exec("ALTER TABLE projects ADD COLUMN model TEXT NOT NULL DEFAULT 'qwen'");
  }

  return db;
}

export const db = globalThis.__stlhubDb ?? createDb();
if (process.env.NODE_ENV !== "production") {
  globalThis.__stlhubDb = db;
}

export type ProjectRow = {
  id: string;
  name: string;
  model: "qwen" | "claude";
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

export type GenerationRow = {
  id: string;
  project_id: string;
  scad_code: string;
  has_stl: number;
  has_thumbnail: number;
  error: string | null;
  created_at: number;
};
