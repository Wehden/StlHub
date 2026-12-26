import { test } from "node:test";
import assert from "node:assert/strict";
import { sectionWidth } from "../.test-build/lib/sectionWidth.js";

function cut(xs, slope = 0) {
  const segments = Float64Array.from(xs.flatMap(x => [x - slope, -1, x + slope, 1]));
  return {segments, count: xs.length, contacts: 0};
}

const slot = cut([-10,-4,4,10]);

test("width uses local crossings despite unrelated shell removal", () => {
  // 16 crossings become 8. The two edges at this point remain unambiguous.
  const before = cut([-15,-14,-13,-12,-11,-10,-9,-8.06,8.07,9,10,11,12,13,14,15]);
  const after = cut([-16,-13,-10,-7.58,7.57,10,13,16]);
  const {before:a,after:b} = sectionWidth({before,after}, 0, 0, .01);
  assert.equal((a.right-a.left).toFixed(2), "16.13");
  assert.equal((b.right-b.left).toFixed(2), "15.15");
});

test("an oblique edge measures the horizontal chord at the selected row", () => {
  const before = cut([-10,-4,4,10], 1);
  const after = cut([-11,-3,3,11], 2);
  const {before:a,after:b} = sectionWidth({before, after}, 0, .5, 0);
  assert.deepEqual([a.left, a.right, b.left, b.right], [-3.5,4.5,-2,4]);
});

test("closure, a disappearing shell around the point, split, merge and shifted edges are not paired", () => {
  for (const other of [
    cut([-10,10]), cut([-10,-4,-2,2,4,10]), cut([-10,-4,1,2,4,10]), cut([-10,1,5,10]),
  ]) {
    assert.equal(sectionWidth({before: slot, after: other}, 0, 0, 0), null);
    assert.equal(sectionWidth({before: other, after: slot}, 0, 0, 0), null);
  }
});

test("decline ambiguous, truncated, incomplete and out-of-range results", () => {
  for (const other of [
    {...slot, contacts: 1}, cut([-4,-4,4,4]), cut([-4,0,4]), cut([]),
    cut(Array.from({length:66}, (_, i)=>i - 32.5)), cut([-4,4,5,5+1e-12]),
  ]) {
    assert.equal(sectionWidth({before: slot, after: other}, 0, 0, 0), null);
  }
  const pair = {before: slot, after: slot};
  for (const [x,y,margin] of [[NaN,0,0],[0,Infinity,0],[0,1,0],[0,-1,0],[12,0,0],[4,0,0],[3.99,0,.02]]) {
    assert.equal(sectionWidth(pair,x,y,margin),null);
  }
});

test("a tap near a horizontal lip cannot rely on distant left and right crossings", () => {
  const after = { count: 5, contacts: 0, segments: Float64Array.from([...slot.segments, -4,.01,4,.01]) };
  assert.equal(sectionWidth({before:slot, after}, 0, 0, .02), null);
  assert.ok(sectionWidth({before:slot, after}, 0, 0, .005));
});
