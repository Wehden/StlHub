const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-save-'));
process.env.STORAGE_ROOT = root;
const { db } = require('../.test-build/lib/db');
const q = require('../.test-build/lib/queries');
const storage = require('../.test-build/lib/storage');
const { saveMeshPreview } = require('../.test-build/lib/meshOperations');
require('../.test-build/lib/openscad').renderStlThumbnail = async () => false;
const owner = 'editor@example.invalid';
after(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function seed() {
  const p = q.createProject(owner, 'Save test');
  const g = q.addGeneration(p.id, '', true, false, null, undefined, 'imported', 'imported-stl');
  fs.writeFileSync(storage.stlPath(g.id), 'parent');
  const id = randomUUID();
  const dir = storage.editDirectory(p.id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = path.join(dir, id + '.json');
  const edited = path.join(dir, id + '.stl');
  const preview = {
    id,
    parent: g.id,
    created: Date.now(),
    original: false,
    report: { operation: 'smooth', can_save: true, material_change: true },
  };
  fs.writeFileSync(edited, id);
  fs.writeFileSync(manifest, JSON.stringify(preview));
  return { project: p.id, parent: g.id, id, manifest, edited, preview };
}

async function workers(t, { project, id }, mode, count = 1, expected = 0) {
  const runs = Array.from({ length: count }, () => {
    const child = fork(path.join(__dirname, 'fixtures/mesh-save-worker.cjs'), [
      project,
      id,
      mode,
      owner,
    ]);
    t.after(() => {
      if (child.exitCode === null) child.kill();
    });
    const exit = once(child, 'exit');
    const ready = Promise.race([
      once(child, 'message'),
      exit.then(() => {
        throw Error('Startup failed');
      }),
    ]);
    let saved;
    child.on('message', (value) => {
      saved = value;
    });
    return { child, ready, done: exit.then(([code]) => ({ code, saved })) };
  });
  await Promise.all(runs.map((r) => r.ready));
  for (const r of runs) r.child.send('save');
  const results = await Promise.all(runs.map((r) => r.done));
  for (const r of results) assert.equal(r.code, expected);
  return results.map((r) => r.saved);
}

test(
  'two simultaneous SQLite writers publish one child and render once',
  { timeout: 15000 },
  async (t) => {
    const f = seed();
    const [a, b] = await workers(t, f, 'race', 2);
    assert.equal(a, b);
    assert.equal(q.getGenerations(f.project).length, 2);
    const row = q.getGeneration(a);
    assert.equal(row.parent_generation_id, f.parent);
    assert.equal(row.source, 'imported');
    assert.equal(JSON.parse(row.operation_report).operation, 'smooth');
    assert.equal(fs.readFileSync(storage.stlPath(a), 'utf8'), f.id);
    assert.equal(fs.readFileSync(path.join(root, 'renders'), 'utf8'), '1');
  },
);

test(
  'restart between STL publication and insertion reuses the exact child path',
  { timeout: 15000 },
  async (t) => {
    const f = seed();
    await workers(t, f, 'crash', 1, 71);
    const paths = fs
      .readdirSync(storage.STL_DIR)
      .filter((name) => fs.readFileSync(path.join(storage.STL_DIR, name), 'utf8') === f.id);
    assert.equal(paths.length, 1);
    assert.equal(q.getGenerations(f.project).length, 1);
    const [saved] = await workers(t, f, 'resume');
    assert.equal(saved + '.stl', paths[0]);
    assert.equal(q.getGeneration(saved).parent_generation_id, f.parent);
  },
);

test('committed receipt survives lost response and preview cleanup', { timeout: 15000 }, async (t) => {
  const f = seed();
  await workers(t, f, 'afterCommit', 1, 72);
  const saved = q.getGenerations(f.project).find((g) => g.id !== f.parent);
  fs.rmSync(storage.editDirectory(f.project), { recursive: true });
  assert.equal((await saveMeshPreview(f.project, f.id, true, owner)).id, saved.id);
  assert.equal(q.getGenerations(f.project).length, 2);
});

function reservation(f) {
  return db.prepare('SELECT * FROM mesh_saves WHERE project_id=? AND preview_id=?').get(f.project, f.id);
}

test(
  'expired, replaced or unapproved previews cannot resume an interrupted save',
  { timeout: 15000 },
  async (t) => {
    const f = seed();
    const save = (accepted = true, identity = owner) =>
      saveMeshPreview(f.project, f.id, accepted, identity);
    await assert.rejects(save(false), /acknowledge/);
    assert.equal(reservation(f), undefined);
    await workers(t, f, 'crash', 1, 71);
    const pending = reservation(f);
    assert.equal(pending.committed, 0);
    await assert.rejects(save(false), /acknowledge/);
    await assert.rejects(save(true, 'other@example.invalid'), /Project not found/);
    fs.writeFileSync(f.edited, 'changed');
    await assert.rejects(save(), /changed/);
    fs.writeFileSync(f.edited, f.id);
    fs.writeFileSync(f.manifest, JSON.stringify({ ...f.preview, created: 0 }));
    await assert.rejects(save(), /expired/);
    assert.equal(q.getGenerations(f.project).length, 1);
    assert.equal(reservation(f).committed, 0);
    await require('../.test-build/lib/projectDeletion').deleteProjectCompletely(f.project);
    assert.equal(reservation(f), undefined);
    assert.equal(fs.existsSync(storage.stlPath(pending.generation_id)), false);
    await assert.rejects(save(), /Project not found/);
  },
);

test('metadata failure rolls back the whole child and allows a same-ID retry', async () => {
  const f = seed();
  const save = () => saveMeshPreview(f.project, f.id, true, owner);
  db.exec(
    "CREATE TEMP TRIGGER fail_metadata BEFORE UPDATE OF operation_report ON generations BEGIN SELECT RAISE(ABORT, 'metadata failure'); END",
  );
  try {
    await assert.rejects(save(), /metadata failure/);
  } finally {
    db.exec('DROP TRIGGER fail_metadata');
  }
  const pending = reservation(f);
  assert.equal(pending.committed, 0);
  assert.equal(q.getGenerations(f.project).length, 1);
  assert.equal(fs.existsSync(storage.stlPath(pending.generation_id)), false);
  const saved = await save();
  assert.equal(saved.id, pending.generation_id);
  assert.equal(reservation(f).committed, 1);
  assert.equal(q.getGenerations(f.project).length, 2);
});

test('legacy savedId markers and durable replay enforce project, parent and consent', async () => {
  const f = seed(),
    other = seed();
  const save = (accepted = true, identity = owner) =>
    saveMeshPreview(f.project, f.id, accepted, identity);
  const marker = (savedId) => fs.writeFileSync(f.manifest, JSON.stringify({ ...f.preview, savedId }));
  marker(other.parent);
  await assert.rejects(save(), /unavailable|no longer/);
  assert.equal(reservation(f), undefined);
  const child = q.addGeneration(f.project, '', true, false, null);
  fs.writeFileSync(storage.stlPath(child.id), 'child');
  q.setMeshMetadata(child.id, { parent: f.parent, report: JSON.stringify(f.preview.report) });
  marker(child.id);
  await assert.rejects(save(false), /acknowledge/);
  assert.equal((await save()).id, child.id);
  assert.equal(reservation(f).committed, 1);
  fs.rmSync(f.manifest);
  await assert.rejects(save(false), /acknowledge/);
  await assert.rejects(save(true, 'other@example.invalid'), /Project not found/);
  assert.equal((await save()).id, child.id);
  db.prepare('UPDATE generations SET parent_generation_id=? WHERE id=?').run(other.parent, child.id);
  await assert.rejects(save(), /unavailable|no longer/);
  assert.equal(q.getGenerations(f.project).length, 2);
});

test('post-commit marker or thumbnail failure cannot force another child', async (t) => {
  const f = seed();
  // Block only the compatibility marker. The source and destination remain writable.
  fs.mkdirSync(f.manifest + '.tmp');
  const render = t.mock.method(
    require('../.test-build/lib/openscad'),
    'renderStlThumbnail',
    async () => {
      throw Error('renderer unavailable');
    },
  );
  const saved = await saveMeshPreview(f.project, f.id, true, owner);
  assert.equal(saved.has_thumbnail, 0);
  assert.equal(JSON.parse(fs.readFileSync(f.manifest)).savedId, undefined);
  assert.equal((await saveMeshPreview(f.project, f.id, true, owner)).id, saved.id);
  assert.equal(render.mock.callCount(), 1);
  assert.equal(q.getGenerations(f.project).length, 2);
});

test(
  'the next preview removes expired interrupted files but keeps committed children',
  { timeout: 15000 },
  async (t) => {
    const f = seed();
    await workers(t, f, 'crash', 1, 71);
    const pending = reservation(f);
    const mesh = require('../.test-build/lib/mesh');
    const edits = require('../.test-build/lib/meshOperations');
    t.mock.method(mesh, 'operateMesh', async () => ({
      report: f.preview.report,
      source_stl: Buffer.from('parent').toString('base64'),
      stl: Buffer.from('second').toString('base64'),
    }));
    const next = () => edits.previewMeshOperation(f.project, owner, f.parent, 'smooth', 'medium');
    const other = await next();
    const saved = await saveMeshPreview(f.project, other.id, true, owner);
    assert.equal(fs.existsSync(storage.stlPath(pending.generation_id)), true);
    const future = Date.now() + 31 * 60_000;
    t.mock.method(Date, 'now', () => future);
    await next();
    assert.equal(reservation(f), undefined);
    assert.equal(fs.existsSync(storage.stlPath(pending.generation_id)), false);
    assert.equal(fs.readFileSync(storage.stlPath(saved.id), 'utf8'), 'second');
    assert.equal((await saveMeshPreview(f.project, other.id, true, owner)).id, saved.id);
  },
);
