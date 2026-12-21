import { randomUUID } from "node:crypto";
import { db, type MessageRow } from "./db";
import { generateReferenceImage } from "./imagegen";
import { startTrellisJob } from "./trellisJob";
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
export async function selectReferenceCandidate(projectId: string, candidateId: string) {
  const selection = db.transaction(()=>{
    const c=db.prepare("SELECT c.*, s.project_id, s.brief, s.status AS set_status, s.job_id, s.selected_id FROM reference_candidates c JOIN reference_sets s ON s.id=c.set_id WHERE c.id=? AND s.project_id=?").get(candidateId,projectId) as {id:string;set_id:string;model:string;status:string;image:Buffer;brief:string;set_status:string;job_id:string|null;selected_id:string|null}|undefined;
    if(!c || c.status!=="ready") return null;
    if(c.selected_id) return c;
    if(c.set_status!=="ready") return null;
    db.prepare("UPDATE reference_sets SET selected_id=?, status='starting' WHERE id=?").run(c.id,c.set_id);
    return {...c,claimed:true};
  }).immediate();
  if(!selection) return privateJson({error:"Reference candidate is unavailable."},{status:404});
  if(!("claimed" in selection)) {
    if(selection.selected_id!==candidateId) return privateJson({error:"Another candidate was already selected for this set."},{status:409});
    return privateJson({selectedCandidateId:candidateId,jobId:selection.job_id,error:selection.job_id ? undefined : "Submission is already recorded. Check build status before retrying."},{status:selection.job_id ? 200 : 409});
  }
  // A persisted claim precedes submission. An interrupted submission must never
  // silently launch a second GPU job. Existing job recovery owns remote retries.
  const job=await startTrellisJob(projectId,selection.image,"selected-reference.png",{
    prompt:selection.brief,referenceSource:"generated",referenceModel:selection.model,
  });
  if (!job) return privateJson({error:"Project not found."},{status:404});
  db.prepare("UPDATE reference_sets SET job_id=?, status='selected' WHERE id=?").run(job.id,selection.set_id);
  return privateJson({selectedCandidateId:candidateId,job},{status:job.status==="error"?502:202});
}
