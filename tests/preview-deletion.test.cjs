const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const promises = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// Exercise the real renderer lifecycle and DELETE route with a deterministic
// stand-in for OpenSCAD. The test pauses after the cache is fully written.
test('deleting a project during preview rendering prevents cache publication and leaves the queue usable', { timeout: 15000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-preview-deletion-'));
  const previousRoot = process.env.STORAGE_ROOT;
  const previousBin = process.env.OPENSCAD_BIN;
  const resolve = Module._resolveFilename;
  const build = path.resolve(__dirname, '../.test-build');
  Module._resolveFilename = function(id, ...args) {
    return resolve.call(this, id.startsWith('@/') ? path.join(build, id.slice(2)) : id, ...args);
  };
  process.env.STORAGE_ROOT = directory;
  process.env.OPENSCAD_BIN = path.join(directory, 'openscad-test');
  fs.writeFileSync(process.env.OPENSCAD_BIN, `#!/usr/bin/env node
const fs = require('node:fs');
const out = process.argv[process.argv.indexOf('-o') + 1];
if (out.endsWith('.csg')) fs.writeFileSync(out, 'color([1,0,0,1]) { cube(size=[1,1,1]); }');
else { const data = Buffer.alloc(134); data.writeUInt32LE(1,80); fs.writeFileSync(out,data); }
`, { mode: 0o755 });
  const { db } = require('../.test-build/lib/db');
  const q = require('../.test-build/lib/queries');
  const storage = require('../.test-build/lib/storage');
  const { getColorPreview } = require('../.test-build/lib/preview');
  const { DELETE } = require('../.test-build/app/api/projects/[id]/route');
  const owner = 'preview-owner@example.com';
  const project = q.createProject(owner, 'Delete while rendering');
  const generation = q.addGeneration(project.id, 'cube(1);', true, false, null);
  const survivor = q.createProject(owner, 'Next preview');
  const nextGeneration = q.addGeneration(survivor.id, 'cube(1);', true, false, null);
  let reached;
  const ready = new Promise(resolve => { reached = resolve; });
  let release;
  const resume = new Promise(resolve => { release = resolve; });
  t.after(() => {
    release();
    t.mock.restoreAll();
    db.close();
    Module._resolveFilename = resolve;
    if (previousRoot === undefined) delete process.env.STORAGE_ROOT;
    else process.env.STORAGE_ROOT = previousRoot;
    if (previousBin === undefined) delete process.env.OPENSCAD_BIN;
    else process.env.OPENSCAD_BIN = previousBin;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const writeFile = promises.writeFile;
  let paused = false;
  t.mock.method(promises, 'writeFile', async (...args) => {
    await writeFile(...args);
    if (!paused && path.basename(args[0]) === 'preview.json') {
      paused = true;
      reached();
      await resume;
    }
  });
  const rendering = getColorPreview(generation.id);
  const outcome = rendering.then(value => ({ value }), error => ({ error }));
  await ready;
  const queued = getColorPreview(nextGeneration.id);
  const removals = [];
  const remove = fs.rm;
  t.mock.method(fs, 'rm', (file, options, callback) => {
    removals.push(new Promise(resolve => {
      remove(file, options, error => { callback(error); resolve(); });
    }));
  });
  const response = await DELETE(new Request('http://local/api/projects/' + project.id, {
    method: 'DELETE',
    headers: { 'X-Laminarauth-Identity': owner, 'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main' },
  }), { params: Promise.resolve({ id: project.id }) });
  assert.equal(response.status, 200);
  assert.equal(q.getGeneration(generation.id), undefined);
  await Promise.all(removals);
  release();
  const result = await outcome;
  const next = await queued;
  assert.equal(fs.existsSync(storage.previewPath(generation.id)), false, 'deleted generation must not regain a cache file');
  assert.match(result.error?.message ?? '', /deleted/);
  assert.equal(next.parts.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(storage.previewPath(nextGeneration.id), 'utf8')), next);
  assert.deepEqual(fs.readdirSync(storage.SCAD_DIR).filter(name => name.startsWith('.preview-')), []);
});
