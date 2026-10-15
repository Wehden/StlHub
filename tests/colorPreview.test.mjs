import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
// Transpile the pure helper so tests also run on the supported Node 20 runtime.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-preview-test-'));
const output = path.join(directory, 'colorPreview.cjs');
fs.writeFileSync(output, ts.transpileModule(
  fs.readFileSync(new URL('../src/lib/colorPreview.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText);
const { splitColorPreview, PREVIEW_COLOR } = (await import(pathToFileURL(output).href)).default;
fs.rmSync(directory, { recursive: true });

test('keeps transforms and groups repeated colors', () => {
  const parts = splitColorPreview(`group() {
    multmatrix([[1,0,0,12],[0,1,0,0],[0,0,1,0],[0,0,0,1]]) {
      color([1,0,0,1]) { cube(size=[2,2,2],center=false); }
    }
    color([0,0,1,0.5]) { sphere(r=1); }
    color([1,0,0,1]) { cylinder(h=2,r1=1,r2=1); }
  }`);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[0].color, [1,0,0,1]);
  assert.match(parts[0].scad, /multmatrix\(\[\[1,0,0,12\]/);
  assert.match(parts[0].scad, /cylinder/);
  assert.deepEqual(parts[1].color, [0,0,1,0.5]);
});

test('preserves boolean cutters and outer color precedence', () => {
  const parts = splitColorPreview('color([1,0,0,1]) { difference() { cube(size=[3,3,3]); color([0,1,0,1]) { sphere(r=1); } } }');
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0].color, [1,0,0,1]);
  assert.match(parts[0].scad, /difference/);
  assert.match(parts[0].scad, /sphere/);
});

test('uncolored solids retain Tomorrow preview color', () => {
  assert.deepEqual(splitColorPreview('cube(size=[1,1,1]);')[0].color, PREVIEW_COLOR);
});

test('refuses unsafe boolean separation instead of changing geometry', () => {
  assert.throws(() => splitColorPreview('difference() { color([1,0,0,1]) { cube(size=[1,1,1]); } sphere(r=1); }'), /enclosing color/);
});

test('handles punctuation inside strings and rejects incomplete CSG', () => {
  const source = 'color([1,1,1,1]) { text(text="a;{b}\\\"c",size=10); }';
  assert.equal(splitColorPreview(source)[0].scad, source.replaceAll(' { ', '{').replaceAll(' }', '}'));
  assert.throws(() => splitColorPreview('group() { cube();'), /Incomplete/);
});
