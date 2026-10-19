import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { createProject, addGeneration } from "@/lib/queries";
import { DEFAULT_MODEL } from "@/lib/modelChoices";
import { requestIdentity, privateJson } from "@/lib/identity";
import { withAuthenticatedAdmission } from "@/lib/releaseControl";
import { stlPath } from "@/lib/storage";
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
    try {
      fs.writeFileSync(target, bytes, { flag: "wx" });
      const result = db.transaction(() => {
        const project = createProject(requestIdentity(request)!, name.slice(0, -4).trim() || "Imported STL", DEFAULT_MODEL, null);
        const generation = addGeneration(project.id, "", true, false, null, generationId, "imported", "imported-stl");
        return { project, generation };
      })();
      return privateJson(result, { status: 201 });
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw error;
    }
  });
}
