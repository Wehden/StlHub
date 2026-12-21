import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { authenticationRequired, PRIVATE_HEADERS, privateJson, requestIdentity } from "@/lib/identity";
import { maxPathBytes, readLayerPaths } from "@/lib/layerPaths";
import { layerPilotEnabled } from "@/lib/layerPilot";
import { getOwnedGeneration } from "@/lib/queries";
import { withAdmission } from "@/lib/releaseControl";
import { stlPath } from "@/lib/storage";
import { validateStl } from "@/lib/stlImport";

export const runtime = "nodejs";
const fail = (status: number, error: string) => privateJson({ error }, { status });
let busy = false;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const owns = () => getOwnedGeneration(id, identity)?.has_stl;
  if (!layerPilotEnabled() || !owns()) return fail(404, "Layer preview unavailable.");
  const expected = request.headers.get("X-STL-SHA256");
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) return fail(400, "Reload the saved model.");
  const retry = () => fail(429, "Another model is slicing. Try again shortly.");
  if (busy) return retry();
  return withAdmission(async () => {
    busy = true;
    try {
      const file = stlPath(id);
      const unavailable = () => fail(422, "Use a binary STL up to 250 mm per side or open the file in your slicer.");
      if ((await stat(file)).size > 50_000_084) return unavailable();
      const bytes = await readFile(file);
      const changed = () => fail(409, "This version changed. Reload the model.");
      if (createHash("sha256").update(bytes).digest("hex") !== expected) return changed();
      if (bytes.length < 134 || bytes.readUInt32LE(80) * 50 + 84 !== bytes.length) return unavailable();
      try { validateStl(bytes); } catch { return unavailable(); }
      if (!owns()) return changed();
      const response = await fetch("http://127.0.0.1:3461/slice", {
        method: "POST", redirect: "error", cache: "no-store",
        headers: { "X-STL-SHA256": expected, Authorization: "Bearer " + process.env.STL_LAYER_TOKEN },
        body: new Uint8Array(bytes), signal: AbortSignal.timeout(79000),
      });
      if (response.status === 429) return retry();
      if (!response.ok) throw new Error();
      const length = Number(response.headers.get("content-length"));
      if (!Number.isInteger(length) || length < 16 || length > maxPathBytes ||
          response.headers.has("content-encoding")) throw new Error();
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.length !== length) throw new Error();
      readLayerPaths(data, expected);
      if (!owns() || (await stat(file)).size !== bytes.length ||
          createHash("sha256").update(await readFile(file)).digest("hex") !== expected || !owns()) return changed();
      return new Response(data, { headers: { ...PRIVATE_HEADERS, "Content-Type": "application/octet-stream" } });
    } catch {
      return fail(503, "This example slice is unavailable. Check the downloaded STL in your slicer.");
    } finally {
      busy = false;
    }
  });
}
