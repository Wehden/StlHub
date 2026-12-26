import test from "node:test";
import assert from "node:assert/strict";
import {BufferGeometry, Float32BufferAttribute} from "three";
import {cutFrame} from "../.test-build/lib/compareCut.js";
import {filledGaps} from "../.test-build/lib/filledGaps.js";

// Translated rectangular annulus in one frame. Its opening runs along Z.
// Include both ends so 3D clearance is measurable even at the first cut.
function block(width, rotate = false, offset = 0) {
  const triangles = [];
  const loop = (x,y,z) => [[-x,-y],[x,-y],[x,y],[-x,y]].map(([a,b]) =>
    [100 + (rotate ? -b : a) + offset, -50 + (rotate ? a : b), z]);
  const quad = (a,b,c,d) => triangles.push(...a,...b,...c,...a,...c,...d);
  const base=loop(3,3,20), top=loop(3,3,26);
  const inner=loop(width/2,2,20), upper=loop(width/2,2,26);
  for (let i=0;i<4;i++){
    const j=(i+1)%4;
    quad(base[i],base[j],top[j],top[i]);
    if (width) {
      quad(inner[j],inner[i],upper[i],upper[j]);
      quad(top[i],top[j],upper[j],upper[i]);
      quad(base[j],base[i],inner[i],inner[j]);
    }
  }
  if (!width) { quad(...top); quad(...base.reverse()); }
  return new BufferGeometry().setAttribute("position",new Float32BufferAttribute(triangles,3));
}
function search(before, after) {
  const work = filledGaps(cutFrame(before,after));
  let next;
  do { next=work.next(); } while (!next.done);
  return next.value;
}
test("a filled slot is located in original coordinates on both scan axes",()=>{
  for(const rotate of [false,true]) {
    const found = search(block(1,rotate),block(0));
    assert.ok(found.length>0 && found.length<=3);
    for(const spot of found) {
      assert.equal(spot.axis,Number(rotate));
      assert.equal(rotate ? spot.y : spot.x,rotate ? -50 : 100);
      assert.ok(spot.z>20 && spot.z<26);
      assert.equal(spot.right - spot.left,1);
    }
  }
});
test("a narrower opening is still open, and sealed exteriors are not gaps",()=>{
  assert.deepEqual(search(block(1),block(.25)),[]);
  assert.deepEqual(search(block(1),block(1)),[]);
  assert.deepEqual(search(block(0),block(0)),[]);
  assert.deepEqual(search(block(2.4),block(0)),[]);
  assert.deepEqual(search(block(1),block(.2,false,0.26)),[]);
});
test("no examples escape an interrupted, unresolvable or malformed scan",()=>{
  const work=filledGaps(cutFrame(block(1),block(0)));
  assert.equal(work.next().done,false);
  assert.equal(work.return().value,undefined);
  assert.throws(()=>search(block(1,false,1e7),block(0,false,1e7)));
  const reflected=block(1);
  reflected.scale(-1,1,1).translate(200,0,0);
  assert.deepEqual(search(reflected,block(0)),[]);
});
test("dense rows and sections fail without reporting an empty result",()=>{
  const many = count => {
    const vertices = block(1).getAttribute("position").array;
    const data = new Float32Array(count * vertices.length);
    for (let i=0;i<count;i++) data.set(vertices,i*vertices.length);
    return new BufferGeometry().setAttribute("position",new Float32BufferAttribute(data,3));
  };
  assert.throws(()=>search(many(65),block(0)), /Dense row/);
  assert.throws(()=>search(many(1251),block(0)), /Dense section/);
});
