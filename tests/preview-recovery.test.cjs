const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  return resolve.call(this, request.startsWith('@/') ? path.resolve(__dirname, '../.test-build', request.slice(2)) : request, ...args);
};
const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-recovery-test-'));
process.env.STORAGE_ROOT = storage;
const { db } = require('../.test-build/lib/db');
const q = require('../.test-build/lib/queries');
const renderer = require('../.test-build/lib/openscad');
const enrich = require('../.test-build/lib/enrich');
const calls = [];
let finish;
renderer.renderStlThumbnail = id => { calls.push(['render', id]); return new Promise(resolve => { finish = resolve; }); };
enrich.reviewGeneration = async (id, intent) => { calls.push(['review', id, intent]); };
enrich.captionGeneration = async id => { calls.push(['caption', id]); };
enrich.critiqueGeneration = async id => { calls.push(['critique', id]); };
const { recoverMissingPreview } = require('../.test-build/lib/previewRecovery');
after(() => { db.close(); fs.rmSync(storage, { recursive: true, force: true }); });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('recovery is serial, preserves geometry and existing previews, and uses historical intent', async () => {
  const p = q.createProject('recovery', 'qwen', 'new unrelated brief');
  q.addMessage(p.id, 'user', 'original cube');
  const missing = q.addGeneration(p.id, 'cube(1);', true, false, null);
  const existing = q.addGeneration(p.id, 'sphere(1);', true, true, null);
  const future = q.addMessage(p.id, 'user', 'later sphere');
  db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(missing.created_at + 100, future.id);
  const event = q.listActivity().find(e => e.generation_id === missing.id);
  assert.equal(event.status, 'warn');
  assert.match(event.detail, /preview unavailable/);
  recoverMissingPreview(); recoverMissingPreview();
  assert.deepEqual(calls, [['render', missing.id]]);
  finish(true); await flush();
  assert.equal(q.getGeneration(missing.id).has_thumbnail, 1);
  assert.equal(q.getGeneration(missing.id).scad_code, 'cube(1);');
  assert.equal(q.getGeneration(existing.id).has_thumbnail, 1);
  assert.deepEqual(calls[1], ['review', missing.id, 'original cube']);
  assert.deepEqual(calls.map(c => c[0]), ['render', 'review', 'caption', 'critique']);
  recoverMissingPreview(); assert.equal(calls.length, 4);
});

test('failed previews are throttled and never enriched or claimed successful', async () => {
  calls.length = 0;
  const p = q.createProject('failed');
  const g = q.addGeneration(p.id, 'cube(1);', true, false, null);
  recoverMissingPreview(); finish(false); await flush(); recoverMissingPreview();
  assert.equal(q.getGeneration(g.id).has_thumbnail, 0);
  assert.deepEqual(calls, [['render', g.id]]);
});
