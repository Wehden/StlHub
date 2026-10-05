import fs from "node:fs";
import { thumbnailPath } from "./storage";
import { db, type GenerationRow } from "./db";
import { renderStlThumbnail } from "./openscad";
import { getMessages } from "./queries";
import { captionGeneration, critiqueGeneration, reviewGeneration } from "./enrich";

let recovering = false;
const retryAfter = new Map<string, number>();

/** Recover one missing preview at a time, without touching saved geometry. */
export function recoverMissingPreview() {
  if (recovering) return;
  const candidates = db.prepare(
    "SELECT * FROM generations WHERE has_stl = 1 AND has_thumbnail = 0 ORDER BY created_at DESC"
  ).all() as GenerationRow[];
  const generation = candidates.find(g => (retryAfter.get(g.id) ?? 0) < Date.now());
  if (!generation) return;
  recovering = true;
  retryAfter.set(generation.id, Date.now() + 10 * 60_000);
  void (async () => {
    try {
      if (!await renderStlThumbnail(generation.id)) return;
      // The project may have been deleted while OpenSCAD was rendering.
      const saved = db.prepare("UPDATE generations SET has_thumbnail = 1 WHERE id = ?").run(generation.id);
      if (!saved.changes) {
        fs.rmSync(thumbnailPath(generation.id), { force: true });
        return;
      }
      retryAfter.delete(generation.id);
      const job = db.prepare("SELECT prompt FROM jobs WHERE generation_id = ? LIMIT 1").get(generation.id) as { prompt: string | null } | undefined;
      // Use the recorded request history at this version, never today's brief.
      const intent = job?.prompt ?? getMessages(generation.project_id)
        .filter(m => m.role === "user" && m.created_at <= generation.created_at)
        .map(m => m.content).join("\n\nThen: ");
      if (intent) await reviewGeneration(generation.id, intent);
      await captionGeneration(generation.id);
      await critiqueGeneration(generation.id);
      console.log(`[preview recovery] restored ${generation.id}`);
    } catch (error) {
      console.warn(`[preview recovery] ${generation.id}`, error);
    } finally {
      recovering = false;
    }
  })();
}
