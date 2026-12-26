import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { authenticationRequired, privateJson, requestIdentity } from "@/lib/identity";
import { inspectStl } from "@/lib/mesh";
import { getOwnedGeneration } from "@/lib/queries";
import { withAdmission } from "@/lib/releaseControl";
import { readStlCheck } from "@/lib/stlCheck";
import { STL_IMPORT_LIMIT, validateStl } from "@/lib/stlImport";
import { stlPath } from "@/lib/storage";

export const runtime = "nodejs";
const fail = (status: number, error: string) => privateJson({ error }, { status });
const busy = () => fail(429, "Another model is being checked. Try again shortly.");
const changed = () => fail(409, "This version changed. Reload the model.");
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
let checking = false;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const owner = requestIdentity(request);
  if (!owner) return authenticationRequired();
  const { id } = await params;
  const owns = () => getOwnedGeneration(id, owner)?.has_stl;
  if (!owns()) return fail(404, "Saved STL unavailable.");
  const digest = request.headers.get("X-STL-SHA256");
  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) return fail(400, "Reload the saved model.");
  if (checking) return busy();

  return withAdmission(async () => {
    checking = true;
    try {
      const file = stlPath(id);
      if ((await stat(file)).size > STL_IMPORT_LIMIT) return fail(422, "Check files over 64 MiB in your slicer.");
      const bytes = await readFile(file);
      if (hash(bytes) !== digest || !owns()) return changed();
      let faces: number;
      try { faces = validateStl(bytes); }
      catch { return fail(422, "Couldn’t read this STL. Check the file in your slicer."); }
      const response = await inspectStl(bytes);
      if (response.status === 429) return busy();
      const length = Number(response.headers.get("content-length"));
      if (!response.ok || !Number.isInteger(length) || length < 1 || length > 32768 ||
          response.headers.has("content-encoding")) throw new Error();
      const body = await response.arrayBuffer();
      if (body.byteLength !== length) throw new Error();
      const result = readStlCheck(JSON.parse(new TextDecoder().decode(body)), digest, faces);
      if (!owns() || (await stat(file)).size !== bytes.length ||
          hash(await readFile(file)) !== digest || !owns()) return changed();
      return privateJson({ generation: id, result });
    } catch {
      return fail(503, "Couldn’t check this STL. Try again shortly.");
    } finally {
      checking = false;
    }
  });
}
