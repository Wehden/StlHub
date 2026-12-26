import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import { SCAD_DIR, scadPath, stlPath, thumbnailPath } from "./storage";

const execFileAsync = promisify(execFile);
const TIMEOUT_MS = Number(process.env.OPENSCAD_TIMEOUT_MS ?? 30_000);
// Solid boolean compilation can take longer than a gallery preview.
const STL_TIMEOUT_MS = Number(process.env.OPENSCAD_STL_TIMEOUT_MS ?? process.env.OPENSCAD_TIMEOUT_MS ?? 120_000);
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

async function runOpenscad(args: string[], timeout = TIMEOUT_MS) {
  try {
    const result = await execFileAsync(/*turbopackIgnore: true*/ OPENSCAD_BIN, args, {
      timeout, killSignal: "SIGKILL", encoding: "utf8", maxBuffer: 2 * 1024 * 1024,
    });
    return { ...result, error: null, status: 0 };
  } catch (err) {
    const error = err as Error & { stderr?: string; killed?: boolean; signal?: string; code?: string | number };
    if (error.killed && error.signal === "SIGKILL" && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return { stdout: "", stderr: "", error: new Error(`OpenSCAD exceeded its ${timeout / 1000}-second render budget. Simplify the geometry or reduce curve resolution before retrying.`), status: 1 };
    }
    return { stdout: "", stderr: error.stderr ?? "", error, status: 1 };
  }
}

function validPng(file: string): boolean {
  try {
    const bytes = fs.readFileSync(file);
    return bytes.length > 32 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  } catch { return false; }
}

export async function renderScad(generationId: string, scadCode: string): Promise<RenderResult> {
  const scadFile = scadPath(generationId);
  fs.writeFileSync(scadFile, scadCode, "utf8");

  const stlResult = await runOpenscad(["-o", stlPath(generationId), scadFile], STL_TIMEOUT_MS);

  if (stlResult.error || stlResult.status !== 0) {
    fs.rmSync(stlPath(generationId), { force: true });
    return {
      stlOk: false,
      thumbnailOk: false,
      error:
        stlResult.stderr?.trim() ||
        stlResult.error?.message ||
        "OpenSCAD failed to produce an STL.",
    };
  }

  const pngResult = await runOpenscad([
    "-o",
    thumbnailPath(generationId),
    ...THUMBNAIL_ARGS,
    scadFile,
  ]);

  if (pngResult.error) console.warn(`[preview] ${generationId}: ${pngResult.stderr || pngResult.error.message}`);
  return {
    stlOk: true,
    thumbnailOk: !pngResult.error && validPng(thumbnailPath(generationId)),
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
export async function renderStlThumbnail(generationId: string, stage?: string): Promise<boolean> {
  const stlFile = stage ? path.join(stage, "model.stl") : stlPath(generationId);
  const png = stage ? path.join(stage, "preview.png") : thumbnailPath(generationId);
  if (!fs.existsSync(stlFile)) return false;

  const wrapper = path.join(stage ?? SCAD_DIR, `${generationId}.${randomUUID()}.preview.scad`);
  // JSON.stringify gives correct quoting/escaping for the OpenSCAD string literal.
  fs.writeFileSync(wrapper, `import(${JSON.stringify(stlFile)});\n`, "utf8");

  try {
    const pngResult = await runOpenscad([
      "-o",
      png,
      ...THUMBNAIL_ARGS,
      wrapper,
    ]);
    if (pngResult.error) console.warn(`[preview] ${generationId}: ${pngResult.stderr || pngResult.error.message}`);
    return !pngResult.error && validPng(png);
  } finally {
    fs.rmSync(wrapper, { force: true });
  }
}

/** A cached, asynchronous render probe keeps kubelet requests fast. */
let previewHealth = { ok: false, detail: "Preview render check starting" };
let checkedAt = 0;
let checking = false;
export function previewStatus() {
  if (!checking && Date.now() - checkedAt > 30_000) {
    checking = true;
    void (async () => {
      let dir: string | undefined;
      try {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "stlhub-health-"));
        const source = path.join(dir, "probe.scad");
        const target = path.join(dir, "probe.png");
        fs.writeFileSync(source, "cube(1);");
        const result = await runOpenscad(["-o", target, ...THUMBNAIL_ARGS, source], 10_000);
        previewHealth = !result.error && validPng(target)
          ? { ok: true, detail: "OpenSCAD rendered a PNG successfully" }
          : { ok: false, detail: "Preview render failed; check the display and renderer logs" };
        if (!previewHealth.ok) console.warn(`[preview health] ${result.stderr || result.error?.message || "Invalid PNG"}`);
      } catch (err) {
        previewHealth = { ok: false, detail: "Preview render check failed" };
        console.warn("[preview health]", err);
      } finally {
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
        checkedAt = Date.now();
        checking = false;
      }
    })();
  }
  return previewHealth;
}

export async function openscadVersion(): Promise<string | null> {
  const probe = await runOpenscad(["--version"], 2_000);
  if (probe.error) return null;
  return `${probe.stderr}${probe.stdout}`.trim() || null;
}
