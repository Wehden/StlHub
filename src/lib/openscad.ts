import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { SCAD_DIR, scadPath, stlPath, thumbnailPath } from "./storage";

const TIMEOUT_MS = Number(process.env.OPENSCAD_TIMEOUT_MS ?? 30_000);
const OPENSCAD_BIN = process.env.OPENSCAD_BIN ?? "openscad";

export type RenderResult = {
  stlOk: boolean;
  thumbnailOk: boolean;
  error: string | null;
};

const THUMBNAIL_ARGS = [
  "--imgsize=640,480",
  "--autocenter",
  "--viewall",
  "--colorscheme=Tomorrow",
];

function runOpenscad(args: string[]) {
  // turbopackIgnore: OPENSCAD_BIN names a system binary on PATH, not a project
  // file. Without this, the dynamic path makes Turbopack trace the entire
  // project (including public/) into .next/standalone.
  return spawnSync(/*turbopackIgnore: true*/ OPENSCAD_BIN, args, {
    timeout: TIMEOUT_MS,
    encoding: "utf8",
  });
}

export function renderScad(generationId: string, scadCode: string): RenderResult {
  const scadFile = scadPath(generationId);
  fs.writeFileSync(scadFile, scadCode, "utf8");

  const stlResult = runOpenscad(["-o", stlPath(generationId), scadFile]);

  if (stlResult.error || stlResult.status !== 0) {
    return {
      stlOk: false,
      thumbnailOk: false,
      error:
        stlResult.stderr?.trim() ||
        stlResult.error?.message ||
        "OpenSCAD failed to produce an STL.",
    };
  }

  const pngResult = runOpenscad([
    "-o",
    thumbnailPath(generationId),
    ...THUMBNAIL_ARGS,
    scadFile,
  ]);

  return {
    stlOk: true,
    thumbnailOk: !pngResult.error && pngResult.status === 0,
    error: null,
  };
}

/**
 * Render a preview for an STL we did not author — a TRELLIS mesh, conditioned by
 * the mesh service — by importing it from a throwaway wrapper script.
 *
 * Reuses the same renderer and framing as script-authored generations so the two
 * kinds of model look alike in the gallery.
 */
export function renderStlThumbnail(generationId: string): boolean {
  const stlFile = stlPath(generationId);
  if (!fs.existsSync(stlFile)) return false;

  const wrapper = path.join(SCAD_DIR, `${generationId}.preview.scad`);
  // JSON.stringify gives correct quoting/escaping for the OpenSCAD string literal.
  fs.writeFileSync(wrapper, `import(${JSON.stringify(stlFile)});\n`, "utf8");

  try {
    const pngResult = runOpenscad([
      "-o",
      thumbnailPath(generationId),
      ...THUMBNAIL_ARGS,
      wrapper,
    ]);
    return !pngResult.error && pngResult.status === 0;
  } finally {
    fs.rmSync(wrapper, { force: true });
  }
}

/** Probe used by the health route: is the renderer actually present? */
export function openscadVersion(): string | null {
  const probe = runOpenscad(["--version"]);
  if (probe.error) return null;
  // OpenSCAD prints its version banner on stderr.
  const text = `${probe.stderr ?? ""}${probe.stdout ?? ""}`.trim();
  return text || null;
}
