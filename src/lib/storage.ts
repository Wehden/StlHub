import fs from "node:fs";
import path from "node:path";

export const STORAGE_ROOT = path.join(process.cwd(), "storage");
export const SCAD_DIR = path.join(STORAGE_ROOT, "scad");
export const STL_DIR = path.join(STORAGE_ROOT, "stl");
export const THUMB_DIR = path.join(STORAGE_ROOT, "thumbnails");

export function ensureStorageDirs() {
  for (const dir of [STORAGE_ROOT, SCAD_DIR, STL_DIR, THUMB_DIR]) {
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
