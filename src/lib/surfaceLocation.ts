import { scanTriangles, sectionAxes, sectionBuffer } from "./stlSection";

// Resolve the original STL facet, not a welded vertex or the middle of
// a bounding box. A group can surround an empty space.
export function surfaceLocation(vertices: Float32Array, face: number) {
  if (!Number.isSafeInteger(face) || face < 0 || face >= vertices.length / 9 || vertices.length % 9) return null;
  const t = vertices.subarray(face * 9, face * 9 + 9);
  if (!t.every(Number.isFinite)) return null;
  const ab = [0, 1, 2].map(i => t[i + 3] - t[i]);
  const ac = [0, 1, 2].map(i => t[i + 6] - t[i]);
  // ASCII values can coincide after display conversion to Float32.
  if (ab.every((x, i) => x * ac[(i + 1) % 3] === ac[i] * ab[(i + 1) % 3])) return null;
  const spans = [0, 1, 2].map(i => Math.max(t[i], t[i + 3], t[i + 6]) - Math.min(t[i], t[i + 3], t[i + 6]));
  const axis = spans.indexOf(Math.max(...spans));
  // A transverse cut strictly between vertex planes, even on horizontal faces.
  const [a, b, c] = [t[axis], t[axis + 3], t[axis + 6]].sort((x, y) => x - y);
  const position = b - a > c - b ? (a + b) / 2 : (b + c) / 2;
  if (!(a < position && position < c) || position === b) return null;
  const single = sectionBuffer(1);
  scanTriangles(t, axis, position, 0, 1, single);
  if (single.count !== 1) return null;
  const [x, y, x2, y2] = single.segments;
  const marker: [number, number] = [(x + x2) / 2, (y + y2) / 2];
  const [u, v] = sectionAxes(axis);
  return { axis, position, marker, u, v, length: Math.hypot(x - x2, y - y2) };
}
