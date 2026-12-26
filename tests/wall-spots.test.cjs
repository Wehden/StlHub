const { test } = require('node:test');
const assert = require('node:assert/strict');
const { wallSpots } = require('../.test-build/lib/wallSpots');

const check = vertices => wallSpots(vertices, new AbortController().signal);

// Two large triangles with outward normals, separated along X. All inward
// rays should intersect their opposite face even far from all vertices.
function slab(width, reverse = false) {
  const [x, y] = reverse ? [width, 0] : [0, width];
  return new Float32Array([
    x, 15, 40, x, 15, 60, x, 35, 40,
    y, 15, 40, y, 35, 40, y, 15, 60,
  ]);
}

test('reproducible inward samples lie on the original STL in model coordinates', async () => {
  const data = slab(0.25);
  const saved = data.slice();
  const result = await check(data);
  assert.deepEqual(await check(data), result);
  assert.deepEqual(data, saved);
  assert.equal(result.sampled, 512);
  assert.equal(result.points.length, result.sampled);
  for (const [x, y, z] of result.points) {
    assert.ok(x === 0 || x === 0.25);
    assert.ok(y >= 15 && z >= 40 && y + z <= 75);
  }
});

test('excludes self, near-zero, outward, at-threshold and distant intersections', async () => {
  for (const data of [slab(0.25).slice(0, 9), slab(0), slab(0.000001), slab(0.25, true), slab(0.4), slab(1)]) {
    const result = await check(data);
    assert.equal(result.points.length, 0);
    assert.equal(result.sampled, 512);
  }
  assert.equal((await check(slab(0.399))).points.length, 512);
});

test('isolated thin region is located without marking a separate thick region', async () => {
  const thick = slab(3);
  for (let i = 0; i < thick.length; i += 3) thick[i] += 10;
  const data = new Float32Array([...thick, ...slab(0.2), ...new Array(9).fill(0)]);
  const result = await check(data);
  assert.equal(result.points.length, result.sampled / 2);
  assert.ok(result.points.every(([x]) => x < 1));
});

test('invalid geometry and excess work fail explicitly', async () => {
  const broken = slab(0.2);
  broken[0] = Infinity;
  for (const data of [broken, new Float32Array(), new Float32Array(8), new Float32Array(9)]) {
    await assert.rejects(check(data), RangeError);
  }
  const oversized = new Float32Array(9_000_009);
  oversized.set(slab(0.2));
  await assert.rejects(check(oversized), /1,000,000/);
});

test('aborts before work and after yielding to a pending task', async () => {
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(wallSpots(slab(0.2), aborted.signal), {name: 'AbortError'});
  const pending = new AbortController();
  setTimeout(() => pending.abort(), 0);
  await assert.rejects(wallSpots(slab(0.2), pending.signal), {name: 'AbortError'});
});
