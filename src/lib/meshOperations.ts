import { db } from "./db";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { hasFramedSource, rawDigest, toPrintFrame, verifySmoothedPair } from "./trellisFrame";
import { operateMesh } from "./mesh";
import { editDirectory, originalPath, stlPath, thumbnailPath } from "./storage";
import {
  getGeneration,
  getOwnedProject,
  addGeneration,
  setMeshMetadata,
  touchProject,
} from "./queries";
import { renderStlThumbnail } from "./openscad";

export type Rotation = { axis: "x" | "y" | "z"; degrees: -90 | 90 | 180 };
export type OperationReport = {
  operation: "repair" | "smooth" | "orient" | "solidify";
  rotation?: Rotation | null;
  strength: string | null;
  watertight: boolean;
  input_watertight: boolean;
  faces_in: number;
  faces_out: number;
  p95_displacement_mm: number;
  max_displacement_mm: number;
  displacement_measure: string;
  volume_change_pct: number | null;
  material_change: boolean;
  details: string[];
  warnings: string[];
  can_save: boolean;
};
export type MeshPreview = {
  id: string;
  parent: string;
  original: boolean;
  report: OperationReport;
  created: number;
  savedId?: string;
};
const TTL = 30 * 60_000;
function file(projectId: string, id: string, suffix: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid preview id");
  return path.join(editDirectory(projectId), `${id}.${suffix}`);
}
export function readMeshPreview(projectId: string, id: string): MeshPreview {
  const preview = JSON.parse(
    fs.readFileSync(file(projectId, id, "json"), "utf8"),
  ) as MeshPreview;
  if (Date.now() - preview.created > TTL)
    throw new Error("Preview expired; generate another preview");
  return preview;
}
export function previewBytes(projectId: string, id: string, original = false) {
  readMeshPreview(projectId, id);
  return fs.readFileSync(
    file(projectId, id, original ? "original.stl" : "stl"),
  );
}
export async function previewMeshOperation(
  projectId: string,
  identity: string,
  parentId: string,
  operation: "repair" | "smooth" | "orient" | "solidify",
  strength: string,
  original = false,
  rotation?: Rotation,
) {
  if (!getOwnedProject(projectId, identity))
    throw new Error("Project not found");
  const parent = getGeneration(parentId);
  if (!parent || parent.project_id !== projectId || !parent.has_stl)
    throw new Error("Version not found");
  const framed = original && hasFramedSource(parent);
  if (original && !framed && (!parent.raw_available || parent.stl_frame !== null || parent.original_sha256 !== null))
    throw new Error(
      "Original reconstruction is not available for this version",
    );
  const source = original ? originalPath(parent.id) : stlPath(parent.id);
  if (framed && (rotation !== undefined || !["repair", "smooth"].includes(operation)))
    throw new Error("Choose repair or smoothing to use the original model.");
  if (framed && !fs.existsSync(source))
    throw new Error("The original model is unavailable. Use the saved STL.");
  const bytes = fs.readFileSync(source);
  if (framed && rawDigest(bytes) !== parent.original_sha256)
    throw new Error("The original model changed. Use the saved STL.");
  const result = await operateMesh(
    bytes,
    original ? "original.glb" : "version.stl",
    operation,
    strength,
    rotation,
  );
  if (operation === "repair" && (!result.report.can_save || result.report.material_change))
    throw new Error(`Repair rejected: ${result.report.faces_in.toLocaleString()} → ${result.report.faces_out.toLocaleString()} triangles; sampled surface change ${result.report.p95_displacement_mm.toFixed(2)} mm at 95%, ${result.report.max_displacement_mm.toFixed(2)} mm maximum. The result failed topology or detail-preservation checks. Source version retained; no preview published.`);
  // No asynchronous gap between this check and publication: deletion wins.
  if (!getOwnedProject(projectId, identity) || !getGeneration(parentId))
    throw new Error("Project or version was deleted");
  const decode = (value: string) => {
    const data = Buffer.from(value, "base64");
    if (framed && data.toString("base64") !== value)
      throw new Error("The mesh service returned an incomplete edit.");
    return data;
  };
  const baseline = decode(result.source_stl);
  const edited = decode(result.stl);
  if (framed && (operation !== result.report.operation || result.report.rotation != null ||
      (operation === "smooth" && result.report.strength !== strength)))
    throw new Error("The edit does not match the requested operation.");
  const before = framed ? toPrintFrame(baseline, true) : baseline;
  const after = framed ? toPrintFrame(edited) : edited;
  if (framed && operation === "smooth")
    verifySmoothedPair(before, after, result.report.max_displacement_mm);
  const directory = editDirectory(projectId);
  fs.mkdirSync(directory, { recursive: true });
  for (const name of fs.readdirSync(directory)) {
    const target = path.join(directory, name);
    if (Date.now() - fs.statSync(target).mtimeMs > TTL)
      fs.rmSync(target, { force: true });
  }
  const preview: MeshPreview = {
    id: randomUUID(),
    parent: parentId,
    original,
    report: result.report,
    created: Date.now(),
  };
  fs.writeFileSync(file(projectId, preview.id, "stl"), after);
  fs.writeFileSync(file(projectId, preview.id, "original.stl"), before);
  fs.writeFileSync(
    file(projectId, preview.id, "json"),
    JSON.stringify(preview),
  );
  return preview;
}
export async function saveMeshPreview(
  projectId: string,
  id: string,
  acceptMaterialChange: boolean,
) {
  const preview = readMeshPreview(projectId, id);
  if (preview.savedId) return getGeneration(preview.savedId);
  if (!preview.report.can_save || (preview.report.operation === "repair" && preview.report.material_change))
    throw new Error("Repair is incomplete; the original has been retained");
  if ((preview.report.material_change || preview.report.operation === "solidify") && !acceptMaterialChange)
    throw new Error("Inspect and acknowledge the surface change before saving");
  const parent = getGeneration(preview.parent);
  if (!parent || parent.project_id !== projectId)
    throw new Error("Source version no longer exists");
  const generationId = randomUUID();
  fs.writeFileSync(stlPath(generationId), previewBytes(projectId, id));
  // Mesh operations have no SCAD source, even when their parent did.
  addGeneration(
    projectId,
    "",
    true,
    false,
    null,
    generationId,
    parent.source === "imported" ? "imported" : "trellis",
    parent.method,
  );
  setMeshMetadata(generationId, {
    parent: parent.id,
    report: JSON.stringify({
      ...preview.report,
      from_original: preview.original,
    }),
  });
  preview.savedId = generationId;
  fs.writeFileSync(file(projectId, id, "json"), JSON.stringify(preview));
  touchProject(projectId);
  // Publish the version before awaiting the renderer: duplicate saves reuse its ID.
  // Missing previews are also recovered by the health worker after a restart.
  const thumbnail = await renderStlThumbnail(generationId);
  if (!getGeneration(generationId)) {
    fs.rmSync(stlPath(generationId), { force: true });
    fs.rmSync(thumbnailPath(generationId), { force: true });
    throw new Error("The saved version was deleted during rendering");
  }
  if (thumbnail) db.prepare("UPDATE generations SET has_thumbnail = 1 WHERE id = ?").run(generationId);
  return getGeneration(generationId);
}
