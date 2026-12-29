const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const build = path.resolve(__dirname, '../.test-build'), resolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...args) {
  return resolve.call(this, id.startsWith('@/') ? path.join(build, id.slice(2)) : id, ...args);
};

const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'stlhub-admit-'));
process.env.STORAGE_ROOT = directory;
process.env.MAX_UPLOAD_BYTES = '64';
for (const key of ['STL_HUB_KEY', 'OPENAI_API_KEY', 'OPENAI_KEY', 'OPENROUTER_API_KEY', 'OLLAMA_API_KEY', 'LAMINAR_KEY']) delete process.env[key];
const original = { worker: globalThis.__stlhubBuildWorker, fetch: global.fetch };
globalThis.__stlhubBuildWorker = true; // Leave real admission and enqueue intact, inhibit only the worker timer.
let networkCalls = 0;
global.fetch = async () => { networkCalls++; throw Error('Unexpected network call'); };
const { db } = require('../.test-build/lib/db');
const q = require('../.test-build/lib/queries');
const release = require('../.test-build/lib/releaseControl');
after(() => {
  globalThis.__stlhubBuildWorker = original.worker;
  global.fetch = original.fetch;
  Module._resolveFilename = resolve;
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
  assert.equal(networkCalls, 0);
});

const owner = 'owner@example.com', other = 'other@example.com';
const project = (email = owner) => q.createProject(email, 'Admission fixture', 'qwen', null);
const headers = email => email ? {
  'X-Laminarauth-Identity': email, 'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main',
} : {};
const context = id => ({ params: Promise.resolve({ id }) });
const tasks = id => db.prepare('SELECT * FROM build_tasks WHERE project_id = ?').all(id);
function check(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'private, no-store, max-age=0');
  assert.equal(release.releaseActivity().admissions, 0);
  assert.equal(networkCalls, 0);
}

// REQ-007. Each call serializes a new request, including a fresh multipart boundary.
async function submit(kind, id, payload, status, email = owner) {
  const endpoint = kind === 'review' ? 'engineering-review' : kind;
  const route = require('../.test-build/app/api/projects/[id]/' + endpoint + '/route');
  const body = typeof payload === 'string' || payload instanceof FormData ? payload : JSON.stringify(payload);
  const request = new Request('http://local/api/projects/' + id + '/' + endpoint, {
    method: 'POST', headers: headers(email), body,
  });
  const reads = [];
  for (const method of ['json', 'formData']) {
    const read = request[method].bind(request);
    request[method] = () => {
      reads.push(release.releaseActivity().admissions);
      return read();
    };
  }
  const before = tasks(id);
  const response = await route.POST(request, context(id));
  check(response, status);
  const early = status === 503 || email !== owner;
  assert.deepEqual(reads, early ? [] : [1]);
  if (early) assert.equal(request.bodyUsed, false);
  if (status === 503) assert.equal(response.headers.get('retry-after'), '30');
  if (status !== 202 || before.length) assert.deepEqual(tasks(id), before);
  if (status !== 202) return;
  const result = await response.json();
  const rows = tasks(id);
  assert.equal(rows.length, 1);
  const { body: stored, ...metadata } = rows[0];
  assert.ok(stored);
  assert.equal(metadata.project_id, id);
  assert.equal(metadata.kind, kind);
  assert.equal(metadata.status, 'queued');
  assert.ok(metadata.id);
  assert.deepEqual(result, { task: metadata });
  return metadata.id;
}

async function exercise(kind, id, valid, changed) {
  assert.deepEqual(tasks(id), []);
  release.setReleaseDrain('admit', true);
  try {
    for (const [email, status] of [[owner, 503], [null, 401], ['invalid', 401], [other, 404]]) {
      await submit(kind, id, valid, status, email);
    }
  } finally { release.setReleaseDrain('admit', false); }
  const first = await submit(kind, id, valid, 202);
  assert.equal(await submit(kind, id, valid, 202), first);
  await submit(kind, id, changed, 409);
}

test('chat admission', async () => {
  const { id } = project();
  await submit('chat', id, { message: '   ' }, 400);
  await submit('chat', id, '{', 400);
  await exercise('chat', id, { message: 'Rotate' }, { message: 'Smooth' });
});

test('generate admission', async () => {
  const { id } = project();
  await submit('generate', id, {}, 400);
  for (const payload of [{ method: 'other' }, { model: 'invalid' }, { method: 'parametric' }]) {
    await submit('generate', id, { message: 'A cube', ...payload }, 400);
  }
  const selected = project();
  for (const [name, parent, status] of [
    ['ready', selected.id, 'ready'], ['pending', id, 'pending'], ['foreign', project(other).id, 'ready'],
  ]) {
    db.prepare('INSERT INTO reference_sets(id,project_id,brief,created_at,status) VALUES (?,?,?,0,?)')
      .run(name, parent, 'Reference', status === 'ready' ? 'ready' : 'generating');
    db.prepare('INSERT INTO reference_candidates(id,set_id,model,status,image) VALUES (?,?,?,?,?)')
      .run(name, name, 'fixture', status, status === 'ready' ? Buffer.from('image') : null);
  }
  for (const candidateId of ['absent', 'pending', 'foreign']) await submit('generate', id, { candidateId }, 404);
  await exercise('generate', id, { message: 'Cube' }, { message: 'Cone' });
  await submit('generate', selected.id, { candidateId: 'ready' }, 202);
  assert.equal(JSON.parse(tasks(selected.id)[0].body).candidateId, 'ready');
});

test('image admission', async () => {
  const { id } = project();
  function upload(size, mode = 'auto') {
    const form = new FormData();
    form.set('image', new File([new Uint8Array(size)], 'fixture.png', { type: 'image/png' }));
    form.set('mode', mode);
    return form;
  }
  for (const payload of [new FormData(), upload(0), 'invalid form', upload(64, 'openscad')]) {
    await submit('image', id, payload, 400);
  }
  await submit('image', id, upload(65), 413);
  await exercise('image', id, upload(64), upload(63));
  assert.equal(Buffer.from(JSON.parse(tasks(id)[0].body).image, 'base64').length, 64);
});

test('review admission', async () => {
  const { id } = project();
  const version = (parent, stl = true) => ({ generationId: q.addGeneration(parent, '', stl, false, null).id });
  await submit('review', id, '{', 400);
  for (const payload of [{}, { generationId: 'missing' }, version(project(other).id), version(id, false)]) {
    await submit('review', id, payload, 404);
  }
  const first = version(id);
  await exercise('review', id, first, version(id));
  assert.equal(JSON.parse(tasks(id)[0].body).generationId, first.generationId);
});

// REQ-008. Compare the response to the public projection of the persisted row.
test('poll returns only task metadata', async () => {
  const { GET } = require('../.test-build/app/api/projects/[id]/tasks/route');
  const { id } = project();
  const poll = email => GET(new Request('http://local/api/projects/' + id + '/tasks', {
    headers: headers(email),
  }), context(id));
  await submit('chat', id, { message: 'Private instructions' }, 202);
  const before = tasks(id);
  check(await poll(other), 404);
  const response = await poll(owner);
  check(response, 200);
  const [row] = before;
  const { project_id, kind, status, error, result, created_at, updated_at } = row;
  assert.deepEqual(await response.json(), {
    tasks: [{ id: row.id, project_id, kind, status, error, result, created_at, updated_at }],
  });
  assert.deepEqual(tasks(id), before);
});

test('safe retry reuses task', async t => {
  const { POST } = require('../.test-build/app/api/jobs/[id]/retry/route');
  const { referencePath } = require('../.test-build/lib/storage');
  const { id } = project();
  const job = q.createJob(id, 'trellis');
  q.updateJob(job.id, { status: 'error', remote_job_id: job.id });
  const saved = Buffer.from('saved reference');
  fs.writeFileSync(referencePath(job.id), saved);
  const retry = (email, jobId = job.id) => POST(new Request('http://local/api/jobs/' + jobId + '/retry', {
    method: 'POST', headers: headers(email),
  }), context(jobId));
  let safe = false;
  const lookup = t.mock.method(require('../.test-build/lib/mesh'), 'getRemoteJob', async () =>
    ({ status: 'error', retry_safe: safe }));
  check(await retry(owner, 'missing'), 404);
  check(await retry(other), 404);
  assert.equal(lookup.mock.callCount(), 0);
  check(await retry(owner), 409);
  assert.deepEqual(tasks(id), []);
  safe = true;
  let firstId;
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await retry(owner);
    check(response, 202);
    const { task } = await response.json();
    assert.equal('body' in task, false);
    if (!attempt) firstId = task.id;
    assert.equal(task.id, firstId);
    const rows = tasks(id);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.id, task.id);
    assert.equal(row.retry_key, 'retry:' + job.id);
    assert.equal(row.kind, 'image');
    assert.equal(row.status, 'queued');
    assert.deepEqual(Buffer.from(JSON.parse(row.body).image, 'base64'), saved);
    assert.deepEqual(fs.readFileSync(referencePath(job.id)), saved);
    assert.equal(lookup.mock.callCount(), 2);
  }
  assert.deepEqual(lookup.mock.calls.map(call => call.arguments), [[job.id], [job.id]]);
});
