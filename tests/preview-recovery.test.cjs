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
  const p = q.createProject("karl@wehden.com", 'recovery', 'qwen', 'new unrelated brief');
  q.addMessage(p.id, 'user', 'original cube');
  const missing = q.addGeneration(p.id, 'cube(1);', true, false, null);
  const existing = q.addGeneration(p.id, 'sphere(1);', true, true, null);
  const future = q.addMessage(p.id, 'user', 'later sphere');
  db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(missing.created_at + 100, future.id);
  const event = q.listActivity("karl@wehden.com").find(e => e.generation_id === missing.id);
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
  const p = q.createProject("karl@wehden.com", 'failed');
  const g = q.addGeneration(p.id, 'cube(1);', true, false, null);
  recoverMissingPreview(); finish(false); await flush(); recoverMissingPreview();
  assert.equal(q.getGeneration(g.id).has_thumbnail, 0);
  assert.deepEqual(calls, [['render', g.id]]);
});

test('blocked enrichment does not hold local recovery, while enrichment remains serial', async () => {
  calls.length = 0;
  const previousReview = enrich.reviewGeneration;
  let releaseReview;
  const p = q.createProject("karl@wehden.com", 'slow vision');
  q.addMessage(p.id, 'user', 'cube');
  const first = q.addGeneration(p.id, 'cube(1);', true, false, null);
  const second = q.addGeneration(p.id, 'cube(2);', true, false, null);
  db.prepare('UPDATE generations SET created_at = ? WHERE id = ?').run(second.created_at + 1, first.id);
  enrich.reviewGeneration = async (id, intent) => {
    calls.push(['review', id, intent]);
    if (id === first.id) await new Promise(resolve => { releaseReview = resolve; });
  };
  try {
    recoverMissingPreview(); finish(true); await flush();
    assert.equal(q.getGeneration(first.id).has_thumbnail, 1);
    assert.equal(calls.at(-1)[0], 'review');
    recoverMissingPreview();
    assert.deepEqual(calls.at(-1), ['render', second.id]);
    finish(true); await flush();
    assert.equal(q.getGeneration(second.id).has_thumbnail, 1);
    assert.deepEqual(calls.filter(c => c[0] === 'review').map(c => c[1]), [first.id]);
    releaseReview(); await flush();
    assert.deepEqual(calls.filter(c => c[0] !== 'render').map(c => [c[0], c[1]]), [
      ['review', first.id], ['caption', first.id], ['critique', first.id],
      ['review', second.id], ['caption', second.id], ['critique', second.id],
    ]);
  } finally {
    releaseReview?.(); await flush();
    enrich.reviewGeneration = previousReview;
  }
});

test('a failed enrichment task does not strand queued work and deleted generations are skipped', async () => {
  calls.length = 0;
  const previousReview = enrich.reviewGeneration;
  let rejectReview;
  const p = q.createProject("karl@wehden.com", 'enrichment failure');
  q.addMessage(p.id, 'user', 'cube');
  const first = q.addGeneration(p.id, 'cube(1);', true, false, null);
  const deleted = q.addGeneration(p.id, 'cube(2);', true, false, null);
  const last = q.addGeneration(p.id, 'cube(3);', true, false, null);
  for (const [g, offset] of [[first, 3], [deleted, 2], [last, 1]]) {
    db.prepare('UPDATE generations SET created_at = ? WHERE id = ?').run(last.created_at + offset, g.id);
  }
  enrich.reviewGeneration = async (id) => {
    calls.push(['review', id]);
    if (id === first.id) await new Promise((_, reject) => { rejectReview = reject; });
  };
  try {
    for (let i = 0; i < 3; i++) { recoverMissingPreview(); finish(true); await flush(); }
    assert.equal(q.getGeneration(last.id).has_thumbnail, 1);
    db.prepare('DELETE FROM generations WHERE id = ?').run(deleted.id);
    rejectReview(new Error('Vision unavailable')); await flush();
    assert.deepEqual(calls.filter(c => c[0] === 'review').map(c => c[1]), [first.id, last.id]);
    assert.deepEqual(calls.at(-1), ['critique', last.id]);
  } finally {
    rejectReview?.(new Error('Test cleanup')); await flush();
    enrich.reviewGeneration = previousReview;
  }
});

test('imported STL gets a thumbnail without any AI enrichment', async () => {
  calls.length = 0;
  const p = q.createProject('karl@wehden.com', 'imported');
  const g = q.addGeneration(p.id, '', true, false, null, undefined, 'imported', 'imported-stl');
  db.prepare('UPDATE generations SET created_at = ? WHERE id = ?').run(Date.now() + 10000, g.id);
  recoverMissingPreview(); finish(true); await flush();
  assert.equal(q.getGeneration(g.id).has_thumbnail, 1);
  assert.deepEqual(calls, [['render', g.id]]);
});
