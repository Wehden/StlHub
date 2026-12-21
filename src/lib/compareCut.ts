import type { BufferGeometry } from "three";
import { scanTriangles, sectionBuffer } from "./stlSection";

function source(geometry: BufferGeometry) {
  const positions = geometry.getAttribute("position");
  if (geometry.index || !positions || positions.itemSize !== 3 ||
      !(positions.array instanceof Float32Array) || !positions.count ||
      positions.count > 3_000_000 || positions.count % 3) return null;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box || box.isEmpty() || ![...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite)) return null;
  return { box, vertices: positions.array };
}

// Both preview exports already share coordinates. Never move them to separate
// origins, including when an edit expands a wall below the source's base.
export function cutFrame(before: BufferGeometry, after: BufferGeometry) {
  const a = source(before), b = source(after);
  if (!a || !b) return null;
  const bounds = a.box.clone().union(b.box);
  const { min, max } = bounds;
  const span = Math.max(max.x - min.x, max.y - min.y);
  if (!(span > 0 && max.z > min.z)) return null;
  const base = a.box.min.z;
  const low = Math.max(base, b.box.min.z);
  const high = Math.min(a.box.max.z, b.box.max.z);
  return {
    before: a.vertices, after: b.vertices,
    source: a.box, target: b.box, commonLow: low, commonHigh: high,
    x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, span, base,
    min: min.z - base, max: max.z - base,
    initial: (low < high ? (low + high) / 2 : (min.z + max.z) / 2) - base,
  };
}
export type CutFrame = NonNullable<ReturnType<typeof cutFrame>>;

// Yield small work units so a new slider position or closing the dialog can
// cancel both scans. No partial pair is returned.
export function* cutPair(frame: CutFrame, height: number, oriented = false) {
  if (!Number.isFinite(height) || height < frame.min || height > frame.max)
    throw new Error("Choose a height within the model.");
  const plane = frame.base + height;
  function* section(vertices: Float32Array) {
    const faces = vertices.length / 9;
    const result = sectionBuffer(faces);
    for (let start = 0; start < faces; start += 1024) {
      scanTriangles(vertices, 2, plane, start, Math.min(start + 1024, faces), result, oriented);
      yield;
    }
    return result;
  }
  const before = yield* section(frame.before);
  const after = yield* section(frame.after);
  return { before, after };
}
