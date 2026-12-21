import fs from "node:fs";
import path from "node:path";

// In the cluster this points at a PVC mount (/data); locally it defaults to
// ./storage so `npm run dev` needs no configuration.
export const STORAGE_ROOT = process.env.STORAGE_ROOT
  ? path.resolve(process.env.STORAGE_ROOT)
  : path.join(process.cwd(), "storage");

export const SCAD_DIR = path.join(STORAGE_ROOT, "scad");
export const STL_DIR = path.join(STORAGE_ROOT, "stl");
export const THUMB_DIR = path.join(STORAGE_ROOT, "thumbnails");
export const REFERENCE_DIR = path.join(STORAGE_ROOT, "references");

export function ensureStorageDirs() {
  for (const dir of [STORAGE_ROOT, SCAD_DIR, STL_DIR, THUMB_DIR, REFERENCE_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function scadPath(generationId: string) {
  return path.join(SCAD_DIR, `${generationId}.scad`);
}

export function stlPath(generationId: string) {
  return path.join(STL_DIR, `${generationId}.stl`);
}

export function thumbnailPath(generationId: string) {
  return path.join(THUMB_DIR, `${generationId}.png`);
}

/** The user-supplied image that seeded an image-to-3D or image-to-part request. */
export function referencePath(jobId: string) {
  return path.join(REFERENCE_DIR, `${jobId}.png`);
}

/** Versioned separately from printable STL exports. */
export function previewPath(generationId: string) {
  return path.join(THUMB_DIR, `${generationId}.preview-v1.json`);
}

export const RAW_DIR = path.join(STORAGE_ROOT, "originals");
export const EDIT_DIR = path.join(STORAGE_ROOT, "mesh-edits");
export function originalPath(id: string) { return path.join(RAW_DIR, `${id}.glb`); }
export function editDirectory(projectId: string) { return path.join(EDIT_DIR, projectId); }

// Per-job staging stays on the same filesystem as published generations.
export function collectionDirectory(jobId: string) {
  return path.join(STORAGE_ROOT, "collections", jobId);
}
