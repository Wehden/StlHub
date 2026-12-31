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
  assert.equal(duplicate.positions.length, 12);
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
