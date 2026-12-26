import type { BufferGeometry } from "three";
import { scanTriangles, sectionBuffer, type SectionBuffer } from "./stlSection";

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

// Applies only to exact fills. The server verifies that exterior facets form
// an ordered subsequence. At a regular cut their segments do too. Drop those
// unchanged segments before shading so open bores and sockets stay clear.
export function* addedSpans({ before, after }: {before: SectionBuffer; after: SectionBuffer},
  x: (n: number) => number, y: (n: number) => number, pixels: number) {
  if (before.contacts || after.contacts || !after.count || before.count <= after.count) return null;
  const rows = Array.from({length:pixels}, () => [] as number[]);
  const a = before.segments, b = after.segments;
  let j = 0, hits = 0;
  for (let i = 0; i < before.count * 4; i += 4) {
    if (!(i % 1024)) yield;
    if (j < 4 * after.count && a[i] === b[j] && a[i+1] === b[j+1] &&
        a[i+2] === b[j+2] && a[i+3] === b[j+3]) {
      j += 4;
      continue;
    }
    const y0 = y(a[i+1]), y1 = y(a[i+3]);
    const start = Math.max(0, Math.ceil(Math.min(y0,y1) - 0.5));
    const stop = Math.min(pixels, Math.ceil(Math.max(y0,y1) - 0.5));
    for (let row = start; row < stop; row++) {
      if (++hits > 500_000) return null;
      const t = (row + 0.5 - y0) / (y1 - y0);
      rows[row].push(x((1-t) * a[i] + t * a[i+2]));
    }
  }
  if (j !== 4 * after.count) return null;
  const spans: number[] = [];
  for (let row = 0; row < pixels; row++) {
    if (!(row % 16)) yield;
    const xs = rows[row];
    if (xs.length % 2 || xs.length > 4096) return null;
    xs.sort((a,b) => a-b);
    for (let k = 0; k < xs.length; k += 2) {
      const left = Math.max(0, xs[k]), right = Math.min(pixels, xs[k+1]);
      if (right - left >= 1) spans.push(left, row, right - left);
    }
  }
  return spans.length ? spans : null;
}
