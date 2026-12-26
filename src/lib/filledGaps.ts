import { Triangle, Vector3 } from "three";
import { cutPair, type CutFrame } from "./compareCut";
import type { SectionBuffer } from "./stlSection";

type Axis = 0 | 1;
type Hit = { at: number; normal: number; tangent: number };
type Span = { left: number; right: number };
export type Gap = Span & { x: number; y: number; z: number; height: number; axis: Axis };

// Only for paired, outward-facing, closed Thicken previews. Inspect complete
// rows of a horizontal section. Avoid vertex hits and uncertain winding.
function crossings(cut: SectionBuffer, axis: Axis, row: number) {
  const s = cut.segments;
  const hits: Hit[] = [];
  for (let i = 0; i < cut.count * 4; i += 4) {
    const y0 = s[i + 1 - axis], y1 = s[i + 3 - axis];
    if (Math.abs(y0 - row) < 1e-6 || Math.abs(y1 - row) < 1e-6) return null;
    if ((y0 < row) === (y1 < row)) continue;
    if (hits.length >= 256) throw new Error("Dense row");
    const x0 = s[i + axis], dx = s[i + 2 + axis] - x0, dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (Math.abs(dy) < 1e-5 * length) return null;
    const sign = axis === 0 ? 1 : -1;
    hits.push({ at: x0 + dx * ((row - y0) / dy), normal: sign * dy / length, tangent: -sign * dx / length });
  }
  hits.sort((a,b) => a.at - b.at);
  if (hits.length % 2 || hits.some((hit,i) => (hit.normal < 0) !== (i % 2 === 0) ||
      (i && hit.at - hits[i-1].at < 1e-5))) return null;
  return hits;
}

function intervals(before: SectionBuffer, after: SectionBuffer, axis: Axis, row: number) {
  const gaps: Span[] = [];
  const a = crossings(before, axis, row);
  if (!a || a.length < 4) return gaps;
  const b = crossings(after, axis, row);
  if (!b) return gaps;
  let j = 0;
  for (let i = 1; i + 2 < a.length; i += 2) {
    const start = a[i], end = a[i+1], left = start.at, right = end.at;
    if (right - left < 0.25 || right - left > 1.5 ||
        left - a[i-1].at < 0.08 || a[i+2].at - right < 0.08) continue;
    // Skip glancing intersections near a corner or the lip of a larger opening.
    if (start.normal < 0.6 || end.normal > -0.6 ||
        start.normal * end.normal + start.tangent * end.tangent > -0.75) continue;
    while (j < b.length && b[j+1].at < right + 0.06) j += 2;
    if (j < b.length && b[j].at <= left - 0.06) gaps.push({ left, right });
  }
  return gaps;
}

function near(a: Span, b: Span) {
  return Math.abs((a.left + a.right) - (b.left + b.right)) < 0.16 &&
    Math.abs((a.right - a.left) - (b.right - b.left)) < 0.15;
}

// Reject a marker near either 3D boundary, including faces just above or
// below the cut. Use bounding boxes to avoid most point-to-triangle tests.
function* clear(vertices: Float32Array, { x, y, z }: Gap) {
  const p = new Vector3(x,y,z), q = new Vector3(), tri = new Triangle();
  const margin = 0.041;
  for (let i = 0; i < vertices.length; i += 9) {
    if (i % (9 * 1024) === 0) yield;
    if (Math.max(vertices[i+2], vertices[i+5], vertices[i+8]) < z-margin ||
        Math.min(vertices[i+2], vertices[i+5], vertices[i+8]) > z+margin ||
        Math.max(vertices[i+1], vertices[i+4], vertices[i+7]) < y-margin ||
        Math.min(vertices[i+1], vertices[i+4], vertices[i+7]) > y+margin ||
        Math.max(vertices[i], vertices[i+3], vertices[i+6]) < x-margin ||
        Math.min(vertices[i], vertices[i+3], vertices[i+6]) > x+margin) continue;
    tri.a.fromArray(vertices, i);
    tri.b.fromArray(vertices, i+3);
    tri.c.fromArray(vertices, i+6);
    if (!(tri.closestPointToPoint(p, q).distanceTo(p) > margin)) return false;
  }
  return true;
}

export function* filledGaps(frame: CutFrame): Generator<void, Gap[]> {
  const { commonLow, commonHigh, source, target } = frame;
  if (!(commonHigh > commonLow) || [...source.min.toArray(), ...source.max.toArray(),
    ...target.min.toArray(), ...target.max.toArray()].some(v => !Number.isFinite(v) || Math.abs(v) > 8192))
    throw new Error("Coordinates outside inspection range");
  const shortlist: Gap[] = [];
  let checked = 0;
  // Sample from the middle out so a long opening does not use every
  // marker near the build plate. Keep at most two candidates per plane.
  for (const plane of [5,6,4,7,3,8,2,9,1,10,0,11]) {
    const prior = shortlist.length;
    // Display at micron precision and verify that very plane.
    const height = Math.round((commonLow + (commonHigh - commonLow) * (plane + 0.5) / 12 - frame.base) * 1000) / 1000;
    const z = frame.base + height;
    const { before, after } = yield* cutPair(frame, height, true);
    if (Math.max(before.count, after.count) > 20_000) throw new Error("Dense section");
    if (before.contacts || after.contacts || !before.count || !after.count) continue;
    checked++;
    directions: for (const axis of [0,1] as const) {
      const dim = axis === 0 ? "y" : "x";
      const step = (source.max[dim] - source.min[dim]) / 96;
      for (let i = 0; i < 96; i++) {
        yield;
        const row = source.min[dim] + (i + 0.5) * step;
        const gaps = intervals(before, after, axis, row);
        if (!gaps.length) continue;
        const low = intervals(before, after, axis, row - 0.04);
        const high = intervals(before, after, axis, row + 0.04);
        for (const span of gaps) {
          if (!low.some(v => near(v,span)) || !high.some(v => near(v,span))) continue;
          const mid = (span.left + span.right)/2;
          const x = axis === 0 ? mid : row, y = axis === 0 ? row : mid;
          if (shortlist.some(p => Math.hypot(p.x-x,p.y-y) < 2 ||
              (p.axis === axis && near(p,span) && Math.hypot(p.x-x,p.y-y) < 4))) continue;
          shortlist.push({ ...span, axis, height, x, y, z });
          if (shortlist.length >= prior + 2) break directions;
        }
      }
    }
    if (shortlist.length >= 12) break;
  }
  if (!checked) throw new Error("No clear sections");
  const result: Gap[] = [];
  for (const gap of shortlist) {
    if ((yield* clear(frame.before, gap)) && (yield* clear(frame.after, gap))) result.push(gap);
    if (result.length === 3) break;
  }
  return result;
}
