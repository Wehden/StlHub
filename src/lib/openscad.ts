import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { scadPath, stlPath, thumbnailPath } from "./storage";

const TIMEOUT_MS = 30_000;

export type RenderResult = {
  stlOk: boolean;
  thumbnailOk: boolean;
  error: string | null;
};

export function renderScad(generationId: string, scadCode: string): RenderResult {
  const scadFile = scadPath(generationId);
  fs.writeFileSync(scadFile, scadCode, "utf8");

  const stlResult = spawnSync("openscad", ["-o", stlPath(generationId), scadFile], {
    timeout: TIMEOUT_MS,
    encoding: "utf8",
  });

  if (stlResult.error || stlResult.status !== 0) {
    return {
      stlOk: false,
      thumbnailOk: false,
      error: stlResult.stderr?.trim() || stlResult.error?.message || "OpenSCAD failed to produce an STL.",
    };
  }

  const pngResult = spawnSync(
    "openscad",
    [
      "-o",
      thumbnailPath(generationId),
      "--imgsize=640,480",
      "--autocenter",
      "--viewall",
      "--colorscheme=Tomorrow",
      scadFile,
    ],
    { timeout: TIMEOUT_MS, encoding: "utf8" }
  );

  return {
    stlOk: true,
    thumbnailOk: !pngResult.error && pngResult.status === 0,
    error: null,
  };
}
