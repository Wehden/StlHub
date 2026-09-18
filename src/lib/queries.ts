import { randomUUID } from "node:crypto";
import { db, type GenerationRow, type MessageRow, type ProjectRow } from "./db";
import { DEFAULT_MODEL, type ModelChoice } from "./modelChoices";

export function createProject(name: string, model: ModelChoice = DEFAULT_MODEL): ProjectRow {
  const now = Date.now();
  const project: ProjectRow = { id: randomUUID(), name, model, created_at: now, updated_at: now };
  db.prepare(
    "INSERT INTO projects (id, name, model, created_at, updated_at) VALUES (@id, @name, @model, @created_at, @updated_at)"
  ).run(project);
  return project;
}

export type ProjectSummary = ProjectRow & {
  latest_generation_id: string | null;
  has_thumbnail: number;
};

export function listProjects(): ProjectSummary[] {
  return db
    .prepare(
      `SELECT p.*,
        (SELECT g.id FROM generations g
         WHERE g.project_id = p.id AND g.has_stl = 1
         ORDER BY g.created_at DESC LIMIT 1) AS latest_generation_id,
        (SELECT g.has_thumbnail FROM generations g
         WHERE g.project_id = p.id AND g.has_stl = 1
         ORDER BY g.created_at DESC LIMIT 1) AS has_thumbnail
       FROM projects p
       ORDER BY p.updated_at DESC`
    )
    .all() as ProjectSummary[];
}

export function getProject(id: string): ProjectRow | undefined {
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
}

export function renameProject(id: string, name: string) {
  db.prepare("UPDATE projects SET name = ?, updated_at = ? WHERE id = ?").run(name, Date.now(), id);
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

export function addMessage(projectId: string, role: "user" | "assistant", content: string): MessageRow {
  const message: MessageRow = {
    id: randomUUID(),
    project_id: projectId,
    role,
    content,
    created_at: Date.now(),
  };
  db.prepare(
    "INSERT INTO messages (id, project_id, role, content, created_at) VALUES (@id, @project_id, @role, @content, @created_at)"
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
  id: string = randomUUID()
): GenerationRow {
  const generation: GenerationRow = {
    id,
    project_id: projectId,
    scad_code: scadCode,
    has_stl: hasStl ? 1 : 0,
    has_thumbnail: hasThumbnail ? 1 : 0,
    error,
    created_at: Date.now(),
  };
  db.prepare(
    `INSERT INTO generations (id, project_id, scad_code, has_stl, has_thumbnail, error, created_at)
     VALUES (@id, @project_id, @scad_code, @has_stl, @has_thumbnail, @error, @created_at)`
  ).run(generation);
  return generation;
}
