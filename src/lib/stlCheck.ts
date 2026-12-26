import type { MeshQuality } from "./types";

export type SurfaceExample = { face: number; faces: number };

export type StlCheck = {
  schema: 1;
  sha256: string;
  faces: number;
  flat: boolean;
  watertight: boolean;
  winding_consistent: boolean;
  positive_volume: boolean | null;
  quality: MeshQuality & { surface_examples?: SurfaceExample[] };
};

const count = (n: unknown, limit: number) =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= limit;
const strings = (values: unknown) => Array.isArray(values) && values.length <= 20 &&
  values.every(s => typeof s === "string" && s.length <= 512);

// The mesh service and web app roll independently. A missing, incomplete or
// contradictory response must never become an all-clear for the current file.
export function readStlCheck(value: unknown, digest: string, faces: number): StlCheck {
  const result = value as StlCheck;
  const q = result?.quality;
  if (!q || result.schema !== 1 || result.sha256 !== digest || !/^[a-f0-9]{64}$/.test(digest) ||
      !count(faces, 1_000_000) || faces < 1 || result.faces !== faces ||
      typeof result.flat !== "boolean" || (faces === 1 && !result.flat) ||
      (result.flat && result.positive_volume === true) ||
      typeof result.watertight !== "boolean" || typeof result.winding_consistent !== "boolean" ||
      !count(q.surface_components, faces) || q.surface_components < 1 ||
      !count(q.boundary_edges, faces * 3) || !count(q.nonmanifold_edges, faces) ||
      !count(q.degenerate_faces, faces) ||
      result.watertight !== (q.boundary_edges === 0 && q.nonmanifold_edges === 0) ||
      !strings(q.unchecked) || !q.unchecked.length || !strings(q.warnings))
    throw new Error("Invalid STL check");

  const examples = q.surface_examples;
  if (examples !== undefined) {
    const groups = q.surface_components;
    if (groups < 2 || !Array.isArray(examples) || !examples.length || examples.length > Math.min(3, groups))
      throw new Error("Invalid surface locations");
    const seen = new Set<number>();
    let total = 0;
    for (const item of examples) {
      if (!item || !count(item.face, faces - 1) || seen.has(item.face) ||
          !count(item.faces, faces) || item.faces < 1)
        throw new Error("Invalid surface location");
      total += item.faces;
      seen.add(item.face);
    }
    if (total + groups - examples.length > faces || (groups === examples.length && total !== faces))
      throw new Error("Inconsistent surface counts");
  }
  const closed = result.watertight && result.winding_consistent;
  const screen = q.thin_region_screen;
  const validDistances = screen && (screen.hits === 0
    ? screen.p05_mm === null && screen.median_mm === null
    : typeof screen.p05_mm === "number" && Number.isFinite(screen.p05_mm) && screen.p05_mm >= 0 &&
      typeof screen.median_mm === "number" && Number.isFinite(screen.median_mm) && screen.median_mm >= screen.p05_mm &&
      (screen.below_screening_distance > 0 || screen.p05_mm >= 0.4) &&
      // An even split can put the median on either side of the cutoff.
      (screen.below_screening_distance <= screen.hits / 2 || screen.median_mm < 0.4) &&
      (screen.below_screening_distance >= screen.hits / 2 || screen.median_mm >= 0.4));
  if ((closed ? typeof result.positive_volume !== "boolean" : result.positive_volume !== null) ||
      (q.singular_vertices !== null && (!closed || !count(q.singular_vertices, faces * 3))) ||
      (screen !== null && (!closed || !screen || screen.samples !== 256 || screen.screening_distance_mm !== 0.4 ||
        !count(screen.hits, screen.samples) || !count(screen.below_screening_distance, screen.hits) ||
        !validDistances)))
    throw new Error("Invalid surface measurements");

  const review = !result.positive_volume || q.degenerate_faces || q.singular_vertices !== 0 ||
    q.surface_components !== 1 || !screen || screen.hits < screen.samples ||
    screen.below_screening_distance > 0 || q.warnings.length > 0;
  if (q.status !== (review ? "needs_review" : "basic_topology_passed"))
    throw new Error("Inconsistent check status");
  // Never spread untrusted operation metadata over the saved repair history.
  const { schema, sha256, flat, watertight, winding_consistent, positive_volume } = result;
  return { schema, sha256, faces, flat, watertight, winding_consistent, positive_volume,
    quality: examples ? { ...q, surface_examples: examples.map(({face, faces}) => ({face, faces})) } : q };
}

// Only suggest a preview for a validated saved-file check. The worker still
// checks volume relative to area, resource limits and the resulting shape.
export function suggestThickening(check?: StlCheck): boolean {
  if (check?.schema !== 1 || check.flat !== false || !check.watertight ||
      !check.winding_consistent || check.positive_volume !== true) return false;
  const q = check.quality;
  const screen = q.thin_region_screen;
  return q.surface_components === 1 && q.boundary_edges === 0 && q.nonmanifold_edges === 0 &&
    q.degenerate_faces === 0 && q.singular_vertices === 0 &&
    screen?.screening_distance_mm === 0.4 && screen.samples === 256 && screen.hits === screen.samples &&
    screen.below_screening_distance >= 0.75 * screen.samples;
}
