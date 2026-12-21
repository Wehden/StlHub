const { test } = require("node:test");
const assert = require("node:assert/strict");
const { probeSection, scanTriangles, sectionBuffer } = require("../.test-build/lib/stlSection.js");

function scan(faces, axis = 2, plane = 0) {
  const out = sectionBuffer(faces.length);
  const positions = new Float32Array(faces.flat(2));
  for (let i = 0; i < faces.length; i++) scanTriangles(positions, axis, plane, i, i + 1, out);
  return out;
}

test("orthogonal cuts project the saved coordinates in XYZ order", () => {
  const face = [[-4,2,-9], [6,2,21], [-4,22,21]];
  for (const [axis, at, expected] of [[0,1,[2,6,12,21]], [1,12,[1,21,-4,6]], [2,6,[1,2,-4,12]]]) {
    const result = scan([face], axis, at);
    assert.deepEqual(Array.from(result.segments), expected);
  }
});

test("on-plane contacts are reported without fabricating filled space", () => {
  const edge = [[0,0,0],[0,1,0]];
  const out = scan([[...edge,[1,0,0]], [...edge,[1,1,-1]], [...edge,[1,1,1]], [[0,0,0],[0,1,-1],[1,0,-1]]]);
  assert.equal(out.count, 1);
  assert.equal(out.contacts, 4);
  assert.equal(scan([[...edge,[1,1,-1]]], 2, 9).count, 0);
});

test("probe resolves paired walls and reports touching rows and extra crossings", () => {
  const wall = x => [[x,-1,-1],[x,3,-1],[x,-1,1]];
  const section = scan([-4,5,-5,4].map(wall));
  assert.deepEqual(probeSection(section, 0), {positions:[-5,-4,4,5], total:4, ambiguous:false});
  assert.equal(probeSection(section, 1).ambiguous, true);
  const duplicate = probeSection(scan(Array(15).fill(wall(1))), 0);
  assert.equal(duplicate.ambiguous, true);
  assert.equal(duplicate.total, 15);
  assert.equal(duplicate.positions.length, 15);
});

test("probe distinguishes an open path from the floor of a socket", () => {
  const floor = [[-4,-1,-1], [4,-1,-1], [0,1,-1]];
  const out = scan([floor], 0, 0.5);
  assert.deepEqual(probeSection(out, 0).positions, []);
  assert.deepEqual(probeSection(out, -1).positions, []);
  assert.equal(probeSection(out, -1).ambiguous, true);
  const alongDepth = scan([floor], 1, 0);
  assert.equal(alongDepth.count, 1);
  assert.equal(alongDepth.segments[1], -1);
  assert.equal(alongDepth.segments[3], -1);
});

test("refuse an over-budget section, never present a partial result", () => {
  const vertices = new Float32Array(100001 * 9);
  for (let i = 0; i < vertices.length; i += 9) vertices.set([0,0,-1,1,0,1,0,1,1], i);
  const out = sectionBuffer(100001);
  assert.equal(out.segments.byteLength, 3_200_000);
  assert.throws(() => scanTriangles(vertices, 2, 0, 0, 100001, out), /too dense/);
});

test("the ruler keeps enough crossings for a socket and never pairs a truncated row", () => {
  const { rulerAvailable, pickSpan } = require("../.test-build/lib/stlSection.js");
  const strip = n => scan(Array.from({length:n}, (_,i) => [[i,-1,-1],[i,3,-1],[i,-1,1]]));
  const row = probeSection(strip(16), 0);
  assert.equal(row.positions.length, 16);
  assert.equal(rulerAvailable(row, 0), true);
  assert.equal(rulerAvailable(row, 1), false);
  assert.equal(rulerAvailable(probeSection(strip(16), 1), 0), false);
  assert.equal(rulerAvailable(probeSection(strip(65), 0), 0), false);
  assert.equal(rulerAvailable(probeSection(strip(1), 0), 0), false);
  assert.deepEqual(pickSpan(row.positions, 14.5, .1), [14,15]);
  for(const x of [0, -2, 4.05, 4.98, 10, 15, 16, NaN])
    assert.equal(pickSpan(row.positions, x, .1), null);
  assert.equal(pickSpan([1,1.001],1.0005,.01),null);
  assert.deepEqual(pickSpan([-7,-6,-1],-3,.02), [1,2]);
});

test("roundoff near zero never turns a doubled outline or vertex touch into a span", () => {
  const wall = x => [[x,-1,-1],[x,3,-1],[x,-1,1]];
  const duplicate=[[-1,-1,-2],[3,3,-1],[-2,-2,1]];
  assert.equal(probeSection(scan([duplicate, [...duplicate].reverse(),wall(5)]),0).ambiguous, true);
  const touch=[[1,-1,-1],[1,2,2],[1,-3,2]];
  assert.equal(probeSection(scan([touch,wall(5),wall(6)]),0).ambiguous, true);
  assert.equal(probeSection(scan([wall(100000),wall(100000.125)]),0).ambiguous, false);
});

test("near-horizontal copies of a triangle do not define two marks", () => {
  for (let i=0; i<20; i++) {
    const k=2**(-i);
    const face=[[-2,-2-2*k,-2],[3,-1+3*k,-1],[-2,1-2*k,1]];
    const out=scan([face, [...face].reverse(), [[5,-1,-1],[5,3,-1],[5,-1,1]]]);
    assert.equal(probeSection(out, 0).ambiguous,true);
  }
});
