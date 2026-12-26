import { createHash } from "node:crypto";
import type { GenerationRow } from "./db";

// The service exports GLB world coordinates, scaled to 60 mm on the longest
// axis. This convention belongs to a particular generation, never to an STL
// import, a camera, or a subsequent edit of the already converted STL.
export class InvalidFrame extends Error {}
export const printFrame = "trellis-y-up-60mm-v1";
export const maxFrameBytes = 64 * 1024 * 1024;

export function rawDigest(data: Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

export function hasFramedSource(row: GenerationRow) {
  return row.stl_frame === printFrame && row.source === "trellis" &&
    row.parent_generation_id === null && row.raw_available === 0 &&
    !!row.original_sha256 && /^[0-9a-f]{64}$/.test(row.original_sha256);
}

// Legacy readers only understand raw_available, which stays zero on disk.
// Publish the capability only after recognising the applied convention.
export function withOriginalAccess(row: GenerationRow) {
  const legacy = row.stl_frame === null && row.original_sha256 === null;
  return {
    ...row,
    raw_available: legacy ? row.raw_available : Number(hasFramedSource(row)),
    original_sha256: undefined,
  };
}

// Rotate the four XYZ triples (normal and vertices) in each binary facet.
// (x, y, z) -> (x, -z, y) preserves winding, the origin and every float bit.
// Work on a copy so retries always start from the untouched service response.
export function toPrintFrame(bytes: Buffer, checkOriginalScale = false): Buffer {
  const faces = bytes.length >= 84 ? bytes.readUInt32LE(80) : 0;
  if (!faces || bytes.length > maxFrameBytes || bytes.length !== 84 + faces * 50)
    throw new InvalidFrame("Expected a complete binary STL from the mesh service.");
  const out = Buffer.from(bytes);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 84; i < out.length; i += 50) {
    for (let j = i; j < i + 48; j += 12) {
      for (let axis = 0; axis < 3; axis++) {
        const value = bytes.readFloatLE(j + 4 * axis);
        if (!Number.isFinite(value)) throw new InvalidFrame("Invalid STL coordinate or normal.");
        if (j !== i) {
          lo[axis] = Math.min(lo[axis], value);
          hi[axis] = Math.max(hi[axis], value);
        }
      }
      out.writeUInt32LE((bytes.readUInt32LE(j + 8) ^ 0x80000000) >>> 0, j + 4);
      out.writeUInt32LE(bytes.readUInt32LE(j + 4), j + 8);
    }
  }
  const longest = Math.max(...hi.map((v, i) => v - lo[i]));
  // Repairs and smoothing may move extreme vertices, but a unit mismatch
  // or collapsed result must not silently replace the 60 mm reconstruction.
  if (longest < 30 || longest > 120)
    throw new InvalidFrame("Unexpected reconstruction size.");
  if (checkOriginalScale && Math.abs(longest - 60) > 0.0005)
    throw new InvalidFrame("The original model has an unexpected scale. Use the saved STL.");
  return out;
}


// The smoothing service preserves vertex correspondence. Check the reported
// displacement against the actual exported pair, allowing for STL rounding.
export function verifySmoothedPair(before: Buffer, after: Buffer, maxMm: number) {
  if (before.length !== after.length || !Number.isFinite(maxMm) || maxMm < 0)
    throw new InvalidFrame("Smoothing changed the mesh unexpectedly.");
  const bound = (maxMm + 0.002) ** 2;
  for (let i = 84; i < before.length; i += 50) {
    for (let j = i + 12; j < i + 48; j += 12) {
      let squared = 0;
      for (let k = j; k < j + 12; k += 4)
        squared += (before.readFloatLE(k) - after.readFloatLE(k)) ** 2;
      if (squared > bound) throw new InvalidFrame("Smoothing exceeded the reported movement.");
    }
  }
}
