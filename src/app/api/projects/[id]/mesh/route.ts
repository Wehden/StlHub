import { withAuthenticatedAdmission } from "@/lib/releaseControl";
import {
  requestIdentity,
  authenticationRequired,
  privateJson,
  PRIVATE_HEADERS,
} from "@/lib/identity";
import { getOwnedProject } from "@/lib/queries";
import {
  previewBytes,
  previewMeshOperation,
  saveMeshPreview,
} from "@/lib/meshOperations";
export const runtime = "nodejs";
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  if (!getOwnedProject(id, identity))
    return privateJson({ error: "Project not found" }, { status: 404 });
  const url = new URL(request.url);
  try {
    return new Response(
      new Uint8Array(
        previewBytes(
          id,
          url.searchParams.get("preview") ?? "",
          url.searchParams.get("original") === "1",
        ),
      ),
      { headers: { "Content-Type": "model/stl", ...PRIVATE_HEADERS } },
    );
  } catch {
    return privateJson(
      { error: "Preview unavailable or expired" },
      { status: 404 },
    );
  }
}
async function admittedPOST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  if (!getOwnedProject(id, identity))
    return privateJson({ error: "Project not found" }, { status: 404 });
  const body = await request.json().catch(() => null);
  try {
    if (typeof body?.previewId === "string")
      return privateJson({
        generation: await saveMeshPreview(
          id,
          body.previewId,
          body.acceptMaterialChange === true,
        ),
      });
    if (
      !body ||
      !["repair", "smooth", "orient", "solidify"].includes(body.operation) ||
      (body.operation === "orient" && (!["x", "y", "z"].includes(body.rotation?.axis) || ![-90, 90, 180].includes(body.rotation?.degrees))) ||
      !["light", "medium", "strong"].includes(body.strength ?? "medium") ||
      (body.original === true && (body.rotation !== undefined || body.targetLongestMm !== undefined ||
        !["smooth", "repair"].includes(body.operation))) ||
      typeof body.generationId !== "string"
    )
      return privateJson(
        { error: "Specify a version, operation and valid strength" },
        { status: 400 },
      );
    return privateJson({
      preview: await previewMeshOperation(
        id,
        identity,
        body.generationId,
        body.operation,
        body.strength ?? "medium",
        body.original === true,
        body.rotation,
      ),
    });
  } catch (error) {
    return privateJson(
      {
        error: error instanceof Error ? error.message : "Mesh operation failed",
      },
      { status: 422 },
    );
  }
}

export async function POST(...args: Parameters<typeof admittedPOST>) {
  return withAuthenticatedAdmission(args[0], (await args[1].params).id, () => admittedPOST(...args));
}
