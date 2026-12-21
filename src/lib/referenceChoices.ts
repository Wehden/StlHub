import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { db, type MessageRow } from "./db";
import { generateReferenceImage } from "./imagegen";
import { referencePath } from "./storage";
import { prepareTrellisJob, submitPreparedJob } from "./trellisJob";
import { privateJson } from "./identity";
import { safeFailure } from "./providerErrors";
import type { DesignContext } from "./designPrompt";

// Three configured candidates, not a claim of a measured quality ranking.
export const REFERENCE_MODELS = [
  "google/gemini-nano-banana-3", "openai/gpt-5.4-image-2", "google/gemini-3-pro-image",
] as const;
export type ReferenceCandidate = { id: string; model: string; status: string; note: string | null; error: string | null };
export type ReferenceSet = { id: string; brief: string; status: string; selected_id: string | null; job_id: string | null; candidates: ReferenceCandidate[] };
export function listReferenceSets(projectId: string): ReferenceSet[] {
  const sets = db.prepare("SELECT id, brief, status, selected_id, job_id FROM reference_sets WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 5").all(projectId) as Omit<ReferenceSet,"candidates">[];
  return sets.map(set => ({...set,candidates:db.prepare("SELECT id, model, status, note, error FROM reference_candidates WHERE set_id = ? ORDER BY rowid").all(set.id) as ReferenceCandidate[]}));
}
export async function generateReferenceChoices(projectId: string, brief: string, context: DesignContext, history: MessageRow[]) {
  const setId = randomUUID();
  const candidates = REFERENCE_MODELS.map(model=>({id:randomUUID(),model}));
  db.transaction(()=>{
    db.prepare("INSERT INTO reference_sets(id,project_id,brief,created_at) VALUES (?,?,?,?)").run(setId,projectId,brief,Date.now());
    for(const c of candidates) db.prepare("INSERT INTO reference_candidates(id,set_id,model) VALUES (?,?,?)").run(c.id,setId,c.model);
  })();
  await Promise.all(candidates.map(async c=>{
    try {
      const result = await generateReferenceImage(brief,c.model,context,history);
      if(result.bytes.length>16*1024*1024) throw new Error("Reference image exceeds 16 MiB.");
      db.prepare("UPDATE reference_candidates SET status='ready', image=?, note=?, diagnostics=? WHERE id=?")
        .run(result.bytes,result.note,JSON.stringify(result.diagnostics ?? {}),c.id);
    } catch(error) {
      db.prepare("UPDATE reference_candidates SET status='error', error=? WHERE id=?").run(safeFailure(error),c.id);
    }
  }));
  db.prepare("UPDATE reference_sets SET status='ready' WHERE id=?").run(setId);
  return listReferenceSets(projectId).find(set=>set.id===setId);
}
type Selection = {
  id: string; set_id: string; model: string; image: Buffer | null; brief: string;
  set_status: string; selected_id: string | null; job_id: string | null;
};

// Publish the choice together with the job receipt. No worker, watcher or
// restart can see a new selection without the ID needed to follow it.
const claim = db.transaction((projectId: string, candidateId: string, taskId?: string) => {
  const c = db.prepare(`SELECT c.id, c.set_id, c.model, c.image, s.brief,
      s.status AS set_status, s.selected_id, s.job_id
    FROM reference_candidates c JOIN reference_sets s ON s.id = c.set_id
    WHERE c.id = ? AND s.project_id = ? AND c.status = 'ready'`).get(candidateId, projectId) as Selection | undefined;
  if (!c) return { error: "Reference candidate is unavailable.", status: 404 };
  if (c.selected_id !== null || c.job_id !== null || c.set_status === "starting") {
    if (c.selected_id !== candidateId)
      return { error: "Another candidate was already selected for this set.", status: 409 };
    if (c.set_status === "selected" && c.job_id &&
        db.prepare("SELECT 1 FROM jobs WHERE id = ? AND project_id = ?").get(c.job_id, projectId))
      return { existing: c.job_id };
    // A legacy interrupted choice has no trustworthy linkage. Never guess
    // from the prompt, image bytes or timestamps, and never resubmit it.
    return { error: "Selection already recorded. Check the project for an existing build.", status: 409 };
  }
  if (c.set_status !== "ready" || !c.image?.length)
    return { error: "Reference candidate is unavailable.", status: 404 };
  // The ID comes from the worker, never from the request body.
  if (taskId !== undefined && !db.prepare(`SELECT 1 FROM build_tasks
      WHERE id = ? AND project_id = ? AND kind = 'generate' AND status = 'running'
      AND json_extract(body, '$.candidateId') = ?`).get(taskId, projectId, candidateId))
    return { error: "Selection request is no longer active.", status: 409 };

  const prepared = prepareTrellisJob(projectId, c.image, "selected-reference.png", {
    prompt: c.brief, referenceSource: "generated", referenceModel: c.model,
  });
  if (!prepared) return { error: "Project not found.", status: 404 };
  try {
    if (prepared.job.status === "error") throw new Error("Reference unavailable");
    const linked = db.prepare(`UPDATE reference_sets SET selected_id = ?, job_id = ?, status = 'selected'
      WHERE project_id = ? AND id = ? AND status = 'ready' AND selected_id IS NULL AND job_id IS NULL`)
      .run(candidateId, prepared.job.id, projectId, c.set_id);
    if (linked.changes !== 1) throw new Error("Selection unavailable");
    return { prepared };
  } catch (error) {
    // This fresh ID cannot have committed yet. Never unlink on a transport
    // or commit error, where another process might already own the file.
    fs.rmSync(referencePath(prepared.job.id), { force: true });
    throw error;
  }
});

export async function selectReferenceCandidate(projectId: string, candidateId: string, taskId?: string) {
  let selection;
  try {
    selection = claim.immediate(projectId, candidateId, taskId);
  } catch {
    return privateJson({ error: "Couldn’t save the selection. Refresh the project to check its status." }, { status: 503 });
  }
  if (selection.error !== undefined) return privateJson({ error: selection.error }, { status: selection.status });
  if (selection.existing !== undefined) return privateJson({ selectedCandidateId: candidateId, jobId: selection.existing });
  const job = await submitPreparedJob(selection.prepared);
  if (!job) return privateJson({ error: "Project not found." }, { status: 404 });
  return privateJson({ selectedCandidateId: candidateId, job }, { status: job.status === "error" ? 502 : 202 });
}
