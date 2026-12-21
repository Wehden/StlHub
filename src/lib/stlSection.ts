// STLLoader supplies consecutive XYZ triples, three vertices per face.
// Keep the plotted axes in XYZ order after removing the plane normal.
export function sectionAxes(normal: number) {
  return [normal === 0 ? 1 : 0, normal === 2 ? 1 : 2];
}

const limit = 100_000;
export function sectionBuffer(faces: number) {
  return { segments: new Float64Array(4 * Math.min(limit, faces)), count: 0, contacts: 0 };
}
export type SectionBuffer = ReturnType<typeof sectionBuffer>;

export function scanTriangles(vertices: Float32Array, normal: number, plane: number,
  start: number, end: number, out: SectionBuffer, oriented = false) {
  const [u, v] = sectionAxes(normal);
  const points = out.segments;
  for (let i = start * 9; i < end * 9; i += 9) {
    const a = vertices[i + normal], b = vertices[i + normal + 3], c = vertices[i + normal + 6];
    if (a === plane || b === plane || c === plane) out.contacts++;
    if ((a < plane) === (b < plane) && (a < plane) === (c < plane)) continue;
    // Half-open edge rule avoids counting a shared vertex from both sides.
    let x = 0, y = 0, first = true;
    for (let j = i; j < i + 9; j += 3) {
      const k = j === i + 6 ? i : j + 3;
      const from = vertices[j + normal], to = vertices[k + normal];
      if ((from < plane) === (to < plane)) continue;
      const t = (plane - from) / (to - from);
      const px = (1 - t) * vertices[j + u] + t * vertices[k + u];
      const py = (1 - t) * vertices[j + v] + t * vertices[k + v];
      if (!Number.isFinite(px) || !Number.isFinite(py)) throw new Error("Invalid STL coordinates.");
      if (first) {
        x = px;
        y = py;
        first = false;
      } else if (x !== px || y !== py) {
        if (out.count >= limit) throw new Error("Section too dense. Try another cut.");
        const offset = 4 * out.count++;
        // On a horizontal section, the downward edge starts the segment
        // that has material on its left for outward-facing triangles.
        if (oriented && normal === 2 && from > plane) {
          points[offset] = px;
          points[offset + 1] = py;
          points[offset + 2] = x;
          points[offset + 3] = y;
          continue;
        }
        points[offset] = x;
        points[offset + 1] = y;
        points[offset + 2] = px;
        points[offset + 3] = py;
      }
    }
  }
}

// Report boundary positions only. Pairing hits as material versus void would
// require assumptions about closed, consistently wound, disjoint shells.
export function probeSection({ segments, count }: SectionBuffer, row: number) {
  const hits: number[] = [];
  // Reversing an edge can move a computed intersection a few ulps either
  // side of zero. Use the section scale before rounding any coordinates.
  let magnitude = 1;
  for (let i = 0; i < 4 * count; i++) magnitude = Math.max(magnitude, Math.abs(segments[i]));
  const tolerance = 64 * Number.EPSILON * magnitude;
  let xTolerance = tolerance;
  let ambiguous = !Number.isFinite(tolerance) || !Number.isFinite(row);
  for (let i = 0; i < 4 * count; i += 4) {
    const a = segments[i + 1], b = segments[i + 3];
    if (Math.abs(a - row) <= tolerance || Math.abs(b - row) <= tolerance) ambiguous = true;
    if ((a < row) === (b < row)) continue;
    // Near-horizontal segments amplify uncertainty in Y. If any two
    // crossings could coincide, keep this row for inspection only.
    const slope = (segments[i + 2] - segments[i]) / (b - a);
    xTolerance = Math.max(xTolerance, tolerance * (1 + Math.abs(slope)));
    const t = (row - a) / (b - a);
    hits.push((1 - t) * segments[i] + t * segments[i + 2]);
  }
  hits.sort((a, b) => a - b);
  if (hits.some((x, i) => i > 0 && (x - hits[i - 1] <= xTolerance ||
      x.toPrecision(8) === hits[i - 1].toPrecision(8)))) ambiguous = true;
  return { positions: hits.slice(0, 64), total: hits.length, ambiguous };
}

type Crossings = ReturnType<typeof probeSection>;

export function rulerAvailable(hits: Crossings, contacts: number) {
  return !contacts && !hits.ambiguous && hits.total >= 2 && hits.total === hits.positions.length &&
    hits.positions.every((x, i) => Number.isFinite(x) && (i === 0 || x > hits.positions[i - 1]));
}

// A pointer chooses an interval. Its endpoints come from the actual section,
// never screen coordinates. Keep close or uncertain picks for the selectors.
export function pickSpan(hits: number[], x: number, margin: number): [number, number] | null {
  const end = hits.findIndex(value => value >= x);
  if (end < 1 || x - hits[end - 1] <= margin || hits[end] - x <= margin) return null;
  return [end - 1, end];
}
