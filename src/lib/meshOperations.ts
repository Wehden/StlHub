import { contactRefusal } from "./pointContacts";
import { db } from "./db";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { withOriginalAccess, rawDigest, toPrintFrame, verifySmoothedPair } from "./trellisFrame";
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
  quality?: import("./types").MeshQuality;
  operation: "repair" | "smooth" | "orient" | "solidify" | "resize" | "thicken";
  thicken?: { before_mm: number[]; after_mm: number[]; pitch_mm: number; offset_mm: number; genus_before: number; genus_after: number };
  resize?: { before_mm: number[]; after_mm: number[]; factor: number; target_longest_mm: number } | null;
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
// A partial worker response must not publish an edit that crashes either
// the comparison or the saved version when the report is displayed.
function completeThickeningReport(report: OperationReport) {
  const strings = (value: unknown) => Array.isArray(value) && value.every(s => typeof s === "string");
  const q = report.quality;
  return !report.resize && report.input_watertight === true &&
    [report.faces_in, report.faces_out].every(n => Number.isSafeInteger(n) && n > 0) &&
    Number.isFinite(report.p95_displacement_mm) && report.p95_displacement_mm >= 0 &&
    Number.isFinite(report.max_displacement_mm) && report.max_displacement_mm >= report.p95_displacement_mm &&
    typeof report.displacement_measure === "string" &&
    (report.volume_change_pct === null || Number.isFinite(report.volume_change_pct)) &&
    strings(report.details) && strings(report.warnings) && strings(q?.warnings) && strings(q?.unchecked) &&
    q?.degenerate_faces === 0 && q.boundary_edges === 0 && q.nonmanifold_edges === 0;
}

export async function previewMeshOperation(
  projectId: string,
  identity: string,
  parentId: string,
  operation: OperationReport["operation"],
  strength: string,
  original = false,
  rotation?: Rotation,
  targetLongestMm?: number,
) {
  if (!getOwnedProject(projectId, identity))
    throw new Error("Project not found");
  const sourceRow = getGeneration(parentId);
  const parent = sourceRow && withOriginalAccess(sourceRow);
  if (!parent || parent.project_id !== projectId || !parent.has_stl)
    throw new Error("Version not found");
  if (operation === "thicken" && (original || rotation !== undefined || targetLongestMm !== undefined))
    throw new Error("Thickening needs a saved STL without another edit");
  if (operation === "resize" && (original || rotation !== undefined || targetLongestMm === undefined ||
      !Number.isFinite(targetLongestMm) || targetLongestMm < 1 || targetLongestMm > 2000))
    throw new Error("Resize requires a saved STL and a longest side of 1–2000 mm");
  if (original && !parent.raw_available)
    throw new Error(
      "Original reconstruction is not available for this version",
    );
  const source = original ? originalPath(parent.id) : stlPath(parent.id);
  const framed = original && parent.stl_frame !== null;
  if (framed && (rotation !== undefined || !["repair", "smooth"].includes(operation)))
    throw new Error("Choose repair or smoothing to use the original model.");
  if (framed && !fs.existsSync(source))
    throw new Error("The original model is unavailable. Use the saved STL.");
  const bytes = fs.readFileSync(source);
  if (framed && rawDigest(bytes) !== sourceRow.original_sha256)
    throw new Error("The original model changed. Use the saved STL.");
  const result = await operateMesh(
    bytes,
    original ? "original.glb" : "version.stl",
    operation,
    strength,
    rotation,
    targetLongestMm,
  );
  const dimensions = (values: number[]) => Array.isArray(values) && values.length === 3 &&
    values.every(value => Number.isFinite(value) && value >= 0) && Math.max(...values) > 0;
  if (operation === "thicken") {
    const { thicken, quality, watertight, material_change, can_save } = result.report;
    const screen = quality?.thin_region_screen;
    if (result.report.operation !== operation || !completeThickeningReport(result.report) ||
        !thicken || thicken.offset_mm !== 0.45 || thicken.pitch_mm !== 0.15 ||
        !Number.isSafeInteger(thicken.genus_before) || !Number.isSafeInteger(thicken.genus_after) ||
        thicken.genus_after < 0 || thicken.genus_after > thicken.genus_before ||
        !dimensions(thicken.before_mm) || !dimensions(thicken.after_mm) || watertight !== true ||
        material_change !== true || can_save !== true || quality?.surface_components !== 1 ||
        !screen || screen.samples !== 256 || screen.hits !== screen.samples ||
        !Number.isInteger(screen.below_screening_distance) || screen.below_screening_distance < 0 ||
        screen.below_screening_distance > screen.samples / 4 || screen.screening_distance_mm !== 0.4)
      throw new Error("Thickening checks failed. Source retained.");
  }
  if (operation === "resize") {
    const resize = result.report.resize;
    if (result.report.operation !== "resize" || result.report.material_change !== true ||
        !resize || !dimensions(resize.before_mm) || !dimensions(resize.after_mm) ||
        !Number.isFinite(resize.factor) || resize.factor <= 0 || resize.target_longest_mm !== targetLongestMm ||
        Math.abs(Math.max(...resize.after_mm) - resize.target_longest_mm) > resize.target_longest_mm * 1e-5 ||
        resize.before_mm.some((value, index) => !Number.isFinite(value * resize.factor) || Math.abs(resize.after_mm[index] - value * resize.factor) > value * resize.factor * 1e-5))
      throw new Error("Resize measurements could not be verified. Source retained.");
  }
  if (operation === "repair" && (!result.report.can_save || result.report.material_change))
    throw new Error(`Repair rejected: ${result.report.faces_in.toLocaleString()} → ${result.report.faces_out.toLocaleString()} triangles; sampled surface change ${result.report.p95_displacement_mm.toFixed(2)} mm at 95%, ${result.report.max_displacement_mm.toFixed(2)} mm maximum. The result failed topology or detail-preservation checks. Source version retained; no preview published.`);
  if (result.report.operation !== operation)
    throw new Error("The preview returned a different edit. This version is unchanged.");
  const refusal = contactRefusal(result.report);
  if (refusal) throw new Error(refusal);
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
  const refusal = contactRefusal(preview.report);
  if (refusal) throw new Error(refusal);
  if (preview.report.operation === "resize" && !acceptMaterialChange)
    throw new Error("Acknowledge the new size and scaled features before saving");
  if ((preview.report.material_change || preview.report.operation === "solidify" || preview.report.operation === "thicken") && !acceptMaterialChange)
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
