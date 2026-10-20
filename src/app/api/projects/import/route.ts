import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { createProject, addGeneration, getGeneration } from "@/lib/queries";
import { DEFAULT_MODEL } from "@/lib/modelChoices";
import { requestIdentity, privateJson } from "@/lib/identity";
import { withAuthenticatedAdmission } from "@/lib/releaseControl";
import { renderStlThumbnail } from "@/lib/openscad";
import { stlPath, thumbnailPath } from "@/lib/storage";
import { readStlUpload, validateStl } from "@/lib/stlImport";

export const runtime = "nodejs";
export async function POST(request: Request) {
  return withAuthenticatedAdmission(request, undefined, async () => {
    let name: string, bytes: Buffer;
    try {
      name = path.basename(decodeURIComponent(request.headers.get("x-stl-filename") ?? "").replaceAll("\\", "/"));
      if (!/\.stl$/i.test(name) || name.length > 255) throw new Error("Choose an .stl file");
      bytes = await readStlUpload(request);
      validateStl(bytes);
    } catch (error) {
      return privateJson({ error: error instanceof Error ? error.message : "Invalid STL" }, { status: 400 });
    }
    const generationId = randomUUID();
    const target = stlPath(generationId);
    let result;
    try {
      fs.writeFileSync(target, bytes, { flag: "wx" });
      result = db.transaction(() => {
        const project = createProject(requestIdentity(request)!, name.slice(0, -4).trim() || "Imported STL", DEFAULT_MODEL, null);
        const generation = addGeneration(project.id, "", true, false, null, generationId, "imported", "imported-stl");
        return { project, generation };
      })();
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw error;
    }
    // Render this import directly, even when no external health probe runs.
    // Keep admission active while rendering; failure must not undo the import.
    try {
      if (await renderStlThumbnail(generationId)) {
        db.prepare("UPDATE generations SET has_thumbnail = 1 WHERE id = ?").run(generationId);
      }
    } catch (error) {
      console.warn("[STL import thumbnail]", error);
    }
    const generation = getGeneration(generationId);
    if (!generation) {
      // Deletion may win while the asynchronous renderer is writing its PNG.
      fs.rmSync(thumbnailPath(generationId), { force: true });
      return privateJson({ error: "Imported project was deleted during rendering" }, { status: 404 });
    }
    return privateJson({ project: result.project, generation }, { status: 201 });
  });
}
