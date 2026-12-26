import test from "node:test";
import assert from "node:assert/strict";
import {BufferGeometry, Float32BufferAttribute} from "three";
import {cutFrame, cutPair} from "../.test-build/lib/compareCut.js";
import {probeSection} from "../.test-build/lib/stlSection.js";

function sides(radius, bottom = 20, top = 30) {
  const corners = [[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y]) => [100+x*radius, -50+y*radius]);
  return corners.flatMap((a,i) => {
    const b = corners[(i+1)%4];
    return [...a,bottom, ...b,bottom, ...b,top, ...a,bottom, ...b,top, ...a,top];
  });
}
function mesh(...walls) {
  return new BufferGeometry().setAttribute("position", new Float32BufferAttribute(walls.flat(), 3));
}
function scan(frame, height) {
  const work = cutPair(frame,height);
  let next;
  do { next = work.next(); } while (!next.done);
  return next.value;
}

test("one elevated cut retains the translated opening and shows its closure", () => {
  const before = mesh(sides(5),sides(2));
  const frame = cutFrame(before, mesh(sides(6,19,31)));
  assert.deepEqual([frame.x,frame.y,frame.span,frame.base,frame.min,frame.max,frame.initial],
    [100,-50,12,20,-1,11,5]);
  const pair = scan(frame,5);
  assert.deepEqual(probeSection(pair.before,-49).positions,[95,98,102,105]);
  const hits = probeSection(pair.after,-49).positions;
  assert.equal(hits.length,2);
  assert.ok(Math.abs(hits[0]-94) < 1e-10 && Math.abs(hits[1]-106) < 1e-10);
  const lower = scan(frame,-0.5);
  assert.equal(lower.before.count,0);
  assert.ok(lower.after.count > 0);
  assert.equal(before.boundingBox.min.z,20);
  assert.ok(scan(frame,0).before.contacts > 0);
  assert.throws(() => scan(frame,NaN));
  assert.throws(() => scan(frame,11.01));
});

test("equal outlines stay registered and partially scanned pairs are never returned", () => {
  const same = mesh(sides(4),sides(1));
  const frame = cutFrame(same,same);
  const pair = scan(frame,6);
  assert.deepEqual(pair.before,pair.after);
  const work = cutPair(frame,6);
  assert.deepEqual(work.next(),{done:false,value:undefined});
  work.return();
  assert.equal(work.next().value, undefined);
  assert.equal(cutFrame(same,new BufferGeometry()),null);
  assert.equal(cutFrame(same,mesh(sides(4)).setIndex([0,1,2])),null);
});

test("an over-dense side fails the entire comparison", () => {
  const dense = mesh(Array(12501).fill(sides(1)).flat());
  assert.throws(() => scan(cutFrame(mesh(sides(2)),dense),5), /too dense/);
});

test("sealed cuts shade only added material and preserve annular through-holes", async () => {
  const { addedSpans } = await import("../.test-build/lib/compareCut.js");
  const frame = cutFrame(mesh(sides(6), sides(4), sides(2), sides(1)), mesh(sides(6), sides(1)));
  function fill(pair) {
    const work = addedSpans(pair, x => x-90, y => y+60, 20);
    let next;
    do { next = work.next(); } while (!next.done);
    return next.value;
  }
  const spans = fill(scan(frame,5));
  const row = y => Array.from({length:spans.length/3},(_,i)=>spans.slice(i*3,i*3+3)).filter(s=>s[1]===y);
  assert.deepEqual(row(10),[[6,10,2],[12,10,2]]);
  assert.deepEqual(row(6),[[6,6,8]]);
  assert.deepEqual(row(4),[]);
  assert.equal(fill(scan(frame,0)),null);
  assert.equal(fill(scan(cutFrame(mesh(sides(6), sides(3)), mesh(sides(5))),5)),null);
  assert.equal(fill(scan(cutFrame(mesh(sides(6)), mesh(sides(6))),5)),null);
});
