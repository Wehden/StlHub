import { Box3, Ray, Triangle, Vector3 } from 'three';

const LIMIT_MM = 0.4;
const SELF_MM = 0.00001;
const SAMPLES = 512;

type Probe = { source: number; ray: Ray; hit: boolean };
type Node = { bounds: Box3 } & ({ probes: Probe[] } | { left: Node; right: Node });

// Index the short ray segments, not the mesh. Space is bounded by the
// sample count even on a million-triangle STL.
function index(probes: Probe[]): Node {
  const bounds = new Box3();
  const end = new Vector3();
  for (const { ray } of probes) {
    bounds.expandByPoint(ray.origin);
    bounds.expandByPoint(ray.at(LIMIT_MM, end));
  }
  if (probes.length <= 4) return { bounds, probes };
  const size = bounds.getSize(end);
  const axis = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z';
  probes.sort((a, b) => a.ray.origin[axis] - b.ray.origin[axis]);
  const half = probes.length >> 1;
  return { bounds, left: index(probes.slice(0, half)), right: index(probes.slice(half)) };
}

/**
 * Independent local spot check, in unindexed STL coordinates (mm). Winding
 * determines inward. These sample locations do not reconstruct a saved
 * assessment, and a miss does not establish adequate thickness.
 */
export async function wallSpots(vertices: Float32Array, signal: AbortSignal):
    Promise<{ points: number[][]; sampled: number }> {
  signal.throwIfAborted();
  if (!(vertices instanceof Float32Array) || !vertices.length || vertices.length % 9 !== 0
      || vertices.length > 9_000_000) {
    throw new RangeError('Expected an unindexed STL with 1 to 1,000,000 triangles.');
  }

  const triangle = new Triangle();
  const { a, b, c } = triangle;
  const box = new Box3();
  const intersection = new Vector3();
  // Bound work on pathological inputs with many overlapping triangles.
  let remaining = 40_000_000;
  let intersections = 5_000_000;
  function visit(node: Node, offset: number) {
    if (--remaining < 0) throw new RangeError('Too much overlap for a local wall check.');
    if (!node.bounds.intersectsBox(box)) return;
    if ('probes' in node) {
      for (const probe of node.probes) {
        if (probe.hit || probe.source === offset) continue;
        if (--intersections < 0) throw new RangeError('Too much overlap for a local wall check.');
        const { ray } = probe;
        if (!ray.intersectTriangle(a, b, c, false, intersection)) continue;
        const distance = ray.origin.distanceTo(intersection);
        if (distance > SELF_MM && distance < LIMIT_MM) probe.hit = true;
      }
    } else {
      visit(node.left, offset);
      visit(node.right, offset);
    }
  }

  let deadline = 0;
  async function scan(consume: (offset: number) => void) {
    for (let i = 0; i < vertices.length; i += 9) {
      if (i % (9 * 128) === 0 && performance.now() >= deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        deadline = performance.now() + 6;
      }
      a.fromArray(vertices, i);
      b.fromArray(vertices, i + 3);
      c.fromArray(vertices, i + 6);
      consume(i);
    }
    signal.throwIfAborted();
  }

  let area = 0;
  await scan(() => { area += triangle.getArea(); });
  if (!Number.isFinite(area) || area <= 0) throw new RangeError('Invalid STL surface area.');

  // One reproducible location per equal-area stratum. Reflect a unit
  // square across its diagonal to sample inside the selected triangle.
  const probes: Probe[] = [];
  let seed = 17;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  let cumulative = 0;
  let target = random() * area / SAMPLES;
  await scan(source => {
    cumulative += triangle.getArea();
    while (probes.length < SAMPLES && target < cumulative) {
      let u = random(), v = random();
      if (u + v > 1) { u = 1 - u; v = 1 - v; }
      const origin = a.clone().multiplyScalar(1 - u - v).addScaledVector(b, u).addScaledVector(c, v);
      const inward = triangle.getNormal(new Vector3()).negate();
      probes.push({ source, ray: new Ray(origin, inward), hit: false });
      target = (probes.length + random()) * area / SAMPLES;
    }
  });

  const root = index(probes);
  await scan(offset => {
    box.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c);
    visit(root, offset);
  });
  signal.throwIfAborted();
  return { points: probes.filter(p => p.hit).map(p => p.ray.origin.toArray()), sampled: probes.length };
}
