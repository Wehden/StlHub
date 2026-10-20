import { trackAcceptedWork, trackOptionalWork } from "./releaseControl";
import fs from "node:fs";
import { thumbnailPath } from "./storage";
import { db, type GenerationRow } from "./db";
import { renderStlThumbnail } from "./openscad";
import { getGeneration, getMessages } from "./queries";
import { captionGeneration, critiqueGeneration, reviewGeneration } from "./enrich";

let recovering = false;
const retryAfter = new Map<string, number>();
type EnrichmentTask = { generationId: string; intent: string };
const enrichmentQueue: EnrichmentTask[] = [];
let enriching = false;

function enqueueEnrichment(task: EnrichmentTask) {
  enrichmentQueue.push(task);
  if (enriching) return;
  enriching = true;
  void trackAcceptedWork(async () => {
    try {
      while (enrichmentQueue.length) {
        const { generationId, intent } = enrichmentQueue.shift()!;
        try {
          if (!getGeneration(generationId)) continue;
          if (intent) await reviewGeneration(generationId, intent);
          await captionGeneration(generationId);
          await critiqueGeneration(generationId);
        } catch (error) {
          console.warn(`[preview enrichment] ${generationId}`, error);
        }
      }
    } finally {
      enriching = false;
    }
  });
}

/** Recover one missing preview at a time, without touching saved geometry. */
export function recoverMissingPreview(projectId?: string) {
  if (recovering) return;
  const candidates = db.prepare(
    `SELECT * FROM generations WHERE has_stl = 1 AND has_thumbnail = 0
     ${projectId ? "AND project_id = ?" : ""} ORDER BY created_at DESC`
  ).all(...(projectId ? [projectId] : [])) as GenerationRow[];
  const generation = candidates.find(g => (retryAfter.get(g.id) ?? 0) < Date.now());
  if (!generation) return;
  recovering = true;
  void trackOptionalWork(async () => {
    // A drain skips work entirely; it must not consume the retry window.
    retryAfter.set(generation.id, Date.now() + 10 * 60_000);
    let enrichment: EnrichmentTask | undefined;
    try {
      if (!await renderStlThumbnail(generation.id)) return;
      // The project may have been deleted while OpenSCAD was rendering.
      const saved = db.prepare("UPDATE generations SET has_thumbnail = 1 WHERE id = ?").run(generation.id);
      if (!saved.changes) {
        fs.rmSync(thumbnailPath(generation.id), { force: true });
        return;
      }
      retryAfter.delete(generation.id);
      // Imported geometry gets a thumbnail, never unsolicited model calls.
      if (generation.source === "imported") return;
      const job = db.prepare("SELECT prompt FROM jobs WHERE generation_id = ? LIMIT 1").get(generation.id) as { prompt: string | null } | undefined;
      // Use the recorded request history at this version, never today's brief.
      const intent = job?.prompt ?? getMessages(generation.project_id)
        .filter(m => m.role === "user" && m.created_at <= generation.created_at)
        .map(m => m.content).join("\n\nThen: ");
      enrichment = { generationId: generation.id, intent };
      console.log(`[preview recovery] restored ${generation.id}`);
    } catch (error) {
      console.warn(`[preview recovery] ${generation.id}`, error);
    } finally {
      recovering = false;
      if (enrichment) enqueueEnrichment(enrichment);
    }
  }).finally(() => { recovering = false; });
}
