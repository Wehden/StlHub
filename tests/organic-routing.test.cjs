const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const build = path.resolve(__dirname, '../.test-build');
const resolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...args) {
  return resolve.call(this, id.startsWith('@/') ? path.join(build, id.slice(2)) : id, ...args);
};
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-routing-'));
process.env.STORAGE_ROOT = directory;
process.env.STL_HUB_KEY = 'test-only';
process.env.MESH_SERVICE_URL = 'http://mesh.invalid';
global.fetch = async () => { throw new Error('Network forbidden'); };
const q = require('../.test-build/lib/queries');
const { db } = require('../.test-build/lib/db');
const llm = require('../.test-build/lib/llm');
const imagegen = require('../.test-build/lib/imagegen');
const mesh = require('../.test-build/lib/mesh');
const trellis = require('../.test-build/lib/trellisJob');
const design = require('../.test-build/lib/design');
const vlm = require('../.test-build/lib/vlm');
let verdict = 'organic', classifications = 0, drawings = 0, designs = 0, jobs = 0;
llm.classifyBriefShape = async () => { classifications++; if (verdict === 'outage') throw new Error('offline'); return { verdict }; };
imagegen.generateReferenceImage = async () => { drawings++; return { bytes: Buffer.from('image'), model: 'test/image' }; };
trellis.startTrellisJob = async () => { jobs++; return { id: 'job', status: 'queued' }; };
design.runDesign = async () => { designs++; return { attribution: {}, assistantText: '```openscad\ncube(10);\n```', scadCode: 'cube(10);' }; };
require('../.test-build/lib/openscad').renderScad = () => ({ stlOk: true, thumbnailOk: false, error: null });
const reading = { description: 'Sea donkey', primary_shapes: ['curved head'], features: ['fins'], approximate_proportions: 'no scale reference', printable_as_openscad: false };
vlm.describeReferenceImage = async () => ({ value: reading });
const route = name => require(`../.test-build/app/api/projects/[id]/${name}/route`);
const owner = 'karl@wehden.com';
function req(body) {
  return new Request('http://local', { method: 'POST', headers: {
    'X-Laminarauth-Identity': owner, 'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main',
  }, body });
}
function project(brief = 'draw a soaring eagle with broad delta v wings about to land') {
  return q.createProject(owner, 'routing', 'qwen', brief);
}
const ctx = p => ({ params: Promise.resolve({ id: p.id }) });
after(() => { db.close(); Module._resolveFilename = resolve; fs.rmSync(directory, { recursive: true, force: true }); });

test('default and automatic organic builds use mesh, including ambiguity and classifier failure', async () => {
  for (const method of [undefined, 'auto']) {
    for (verdict of ['organic', 'unclear', 'outage']) {
      const before = designs;
      const p = project();
      const response = await route('generate').POST(req(JSON.stringify({ method })), ctx(p));
      assert.equal(response.status, 202);
      assert.equal((await response.json()).method, 'generated-image');
      assert.equal(designs, before);
    }
  }
});

test('clear geometric requirements use SCAD in auto; explicit choices bypass classification', async () => {
  verdict = 'parametric';
  let response = await route('generate').POST(req(JSON.stringify({ method: 'auto' })), ctx(project('20 mm spacer with a 5 mm bore')));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).generation.source, 'openscad');
  const before = classifications;
  response = await route('generate').POST(req(JSON.stringify({ method: 'generated-image' })), ctx(project()));
  assert.equal(response.status, 202, 'explicit mesh must never encounter a SCAD advisory');
  verdict = 'organic';
  response = await route('generate').POST(req(JSON.stringify({ method: 'parametric' })), ctx(project()));
  assert.equal(response.status, 200);
  assert.equal(classifications, before);
});

test('mesh unavailability never falls back to SCAD', async () => {
  verdict = 'organic';
  const original = mesh.isMeshServiceConfigured;
  mesh.isMeshServiceConfigured = () => false;
  try {
    const before = designs;
    const response = await route('generate').POST(req('{}'), ctx(project()));
    assert.equal(response.status, 503);
    assert.equal(designs, before);
  } finally { mesh.isMeshServiceConfigured = original; }
});

test('organic uploads reconstruct; explicit SCAD remains an intentional separate choice', async () => {
  for (const mode of ['auto', 'trellis', 'openscad']) {
    const before = jobs;
    const form = new FormData();
    form.set('image', new File(['pixels'], 'donkey.png', { type: 'image/png' }));
    form.set('mode', mode);
    const response = await route('image').POST(req(form), ctx(project('Sea donkey')));
    assert.equal(response.status, mode === 'openscad' ? 200 : 202);
    assert.equal(jobs - before, mode === 'openscad' ? 0 : 1);
  }
});

test('smoothing a reconstructed mesh never replaces it with invented SCAD', async () => {
  const p = project('Sea donkey');
  const original = q.addGeneration(p.id, '', true, false, null, undefined, 'trellis', 'uploaded-image');
  const before = { designs, jobs, drawings };
  const response = await route('chat').POST(req(JSON.stringify({ message: 'can you smooth this out a bit? its very pixelated?' })), ctx(p));
  assert.equal(response.status, 422);
  assert.match((await response.json()).error, /cannot edit or smooth/);
  assert.deepEqual({ designs, jobs, drawings }, before);
  assert.equal(q.getLatestGeneration(p.id).id, original.id);
  assert.equal(q.getMessages(p.id).length, 0);
});

test('even legacy voxel success reports disclose surface loss; open results are not advertised as usable', () => {
  const base = { watertight: true, bodies_in: 6, bodies_out: 1, faces_in: 189559, faces_out: 65624, volume_drift_pct: null,
    rungs: [{ name: 'voxel remesh', result: 'applied' }], refused: null };
  assert.match(trellis.describeOutcome(base), /Fine detail may be lost/);
  const failed = trellis.describeOutcome({ ...base, watertight: false, rungs: [], refused: 'surface repair failed' });
  assert.match(failed, /repair the mesh before printing/);
  assert.doesNotMatch(failed, /mesh is usable/);
});
