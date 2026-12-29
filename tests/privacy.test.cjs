const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');
const build = path.resolve(__dirname, '../.test-build');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...args) {
  return originalResolve.call(this, id.startsWith('@/') ? path.join(build, id.slice(2)) : id, ...args);
};
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-privacy-'));
process.env.STORAGE_ROOT = directory;
process.env.STL_HUB_KEY = '';
process.env.OPENAI_API_KEY = '';
process.env.OPENAI_KEY = '';
let networkCalls = 0;
global.fetch = async () => { networkCalls++; throw new Error('Network forbidden in privacy tests'); };
const Database = require('better-sqlite3');
const legacy = new Database(path.join(directory, 'app.db'));
legacy.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT, model TEXT, created_at INTEGER, updated_at INTEGER);
  INSERT INTO projects VALUES ('legacy-one', 'Legacy one', 'qwen', 1, 1), ('legacy-two', 'Legacy two', 'qwen', 2, 2)`);
legacy.close();
const { db } = require('../.test-build/lib/db');
const q = require('../.test-build/lib/queries');
const { releaseActivity } = require('../.test-build/lib/releaseControl');
require('../.test-build/lib/previewRecovery').recoverMissingPreview = () => {};
const storage = require('../.test-build/lib/storage');
const identity = require('../.test-build/lib/identity');
const design = require('../.test-build/lib/design');
design.modelAvailability = async () => [];
const trellis = require('../.test-build/lib/trellisJob');
let watcherCalls = 0;
trellis.ensureWatcher = () => { watcherCalls++; };
const karl = 'karl@wehden.com', other = 'other@example.com';
function headers(owner = karl) {
  return { 'X-Laminarauth-Identity': owner, 'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main' };
}
function request(owner = karl, method = 'GET', body, url = 'http://local/api/projects') {
  return new Request(url, { method, headers: headers(owner), body });
}
const context = id => ({ params: Promise.resolve({ id }) });
const route = suffix => require(`../.test-build/app/api/${suffix}/route`);
function privateResponse(response) {
  assert.equal(releaseActivity().admissions, 0);
  assert.equal(networkCalls, 0);
  assert.match(response.headers.get('Cache-Control'), /private, no-store/);
  assert.doesNotMatch(response.headers.get('Cache-Control'), /public|immutable/);
}
function seed(owner, name) {
  const project = q.createProject(owner, name, 'qwen', 'A private test part');
  const generation = q.addGeneration(project.id, `// ${name}`, true, true, null);
  const job = q.createJob(project.id, 'trellis');
  q.updateJob(job.id, { status: 'done', generation_id: generation.id });
  fs.writeFileSync(storage.stlPath(generation.id), `solid ${name}\nendsolid`);
  fs.writeFileSync(storage.previewPath(generation.id), JSON.stringify({ parts: [{ color: [1,0,0,1], stl: name }] }));
  fs.writeFileSync(storage.thumbnailPath(generation.id), `thumbnail:${name}`);
  fs.writeFileSync(storage.referencePath(job.id), `reference:${name}`);
  q.addMessage(project.id, 'user', `private message:${name}`);
  return { project, generation, job };
}
const a = seed(karl, 'Karl fixture'), b = seed(other, 'Other fixture');
after(() => { db.close(); Module._resolveFilename = originalResolve; fs.rmSync(directory, { recursive: true, force: true }); });

test('legacy ownership is assigned to Karl once and preserves new owners on repeated startup', () => {
  assert.deepEqual(db.prepare("SELECT owner_identity FROM projects WHERE id LIKE 'legacy-%' ORDER BY id").all(), [
    { owner_identity: karl }, { owner_identity: karl },
  ]);
  const again = spawnSync(process.execPath, ['-e', "require('./.test-build/lib/db').db.close()"], {
    cwd: path.resolve(__dirname, '..'), env: { ...process.env, STORAGE_ROOT: directory }, encoding: 'utf8',
  });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(q.getProject(b.project.id).owner_identity, other);
  assert.throws(() => db.prepare("INSERT INTO projects(id,name,model,created_at,updated_at) VALUES ('unowned','bad','qwen',1,1)").run(), /owner is required/);
  assert.throws(() => q.createProject('', 'missing owner'), /owner is required/);
  assert.throws(() => db.prepare('UPDATE projects SET owner_identity = ? WHERE id = ?').run(karl, b.project.id), /owner is immutable/);
});

test('trusted email boundary rejects missing, combined, machine and wrong-route identities', () => {
  assert.equal(identity.requestIdentity(request('Karl@wehden.com')), 'Karl@wehden.com');
  for (const patch of [
    { 'X-Laminarauth-Identity': '' }, { 'X-Laminarauth-Identity': 'not-an-email' },
    { 'X-Laminarauth-Identity': 'a..b@example.com' }, { 'X-Laminarauth-Identity': 'a@example..com' },
    { 'X-Laminarauth-Identity': 'a@-example.com' },
    { 'X-Laminarauth-Identity': `${karl}, ${other}` },
    { 'X-Laminarauth-Identity': 'person name@example.com' },
    { 'X-Laminarauth-Identity-Kind': 'service-token' },
    { 'X-Laminarauth-Identity-Kind': 'email, email' },
    { 'X-Laminarauth-Route': 'another-app' }, { 'X-Laminarauth-Route': 'stlhub-main, stlhub-main' },
  ]) assert.equal(identity.requestIdentity(new Request('http://local', { headers: { ...headers(), ...patch } })), null);
  const combined = new Headers(headers()); combined.append('X-Laminarauth-Identity', karl);
  assert.equal(identity.requestIdentity(new Request('http://local', { headers: combined })), null);
  for (const raw of [{}, { Authorization: 'Basic ZmFrZTpmYWtl', Cookie: 'CF_Authorization=fake', 'CF-Access-Authenticated-User-Email': karl }]) {
    assert.equal(identity.requestIdentity(new Request('http://local', { headers: raw })), null);
  }
});

test('lists and activity contain only the current owner and a new user has an empty gallery', async () => {
  for (const [owner, mine, theirs] of [[karl, a, b], [other, b, a]]) {
    const projects = await route('projects').GET(request(owner)); privateResponse(projects); assert.equal(projects.status, 200);
    const data = await projects.json();
    assert.ok(data.projects.some(p => p.id === mine.project.id));
    assert.ok(data.projects.every(p => p.owner_identity === owner));
    assert.ok(!JSON.stringify(data).includes(theirs.project.id));
    const activity = await route('activity').GET(request(owner)); privateResponse(activity); assert.equal(activity.status, 200);
    const events = (await activity.json()).events;
    assert.ok(events.length >= 3);
    assert.ok(events.some(event => event.project_id === mine.project.id));
    assert.ok(events.every(event => q.getProject(event.project_id).owner_identity === owner));
  }
  const empty = await route('projects').GET(request('new@example.com'));
  privateResponse(empty); assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).projects, []);
  const activity = await route('activity').GET(request('new@example.com'));
  privateResponse(activity); assert.equal(activity.status, 200);
  assert.deepEqual((await activity.json()).events, []);
});

test('new project owner comes only from the verified identity and PATCH cannot transfer it', async () => {
  const response = await route('projects').POST(request(other, 'POST', JSON.stringify({ name: 'New', owner_identity: karl, owner: karl })));
  assert.equal(response.status, 201); privateResponse(response);
  const { project } = await response.json();
  assert.equal(project.owner_identity, other);
  assert.deepEqual(q.getProject(project.id), project);
  const patch = await route('projects/[id]').PATCH(request(other, 'PATCH', JSON.stringify({ name: 'Mine', owner_identity: karl })), context(project.id));
  assert.equal(patch.status, 200); privateResponse(patch);
  assert.equal(q.getProject(project.id).owner_identity, other);
  assert.equal(q.getProject(project.id).name, 'Mine');
  assert.deepEqual((await patch.json()).project, q.getProject(project.id));
  const denied = await route('projects/[id]').PATCH(request(karl, 'PATCH', JSON.stringify({ name: 'Stolen' })), context(project.id));
  privateResponse(denied); assert.equal(denied.status, 404); assert.equal(q.getProject(project.id).name, 'Mine');
  const deleted = await route('projects/[id]').DELETE(request(other, 'DELETE'), context(project.id));
  privateResponse(deleted); assert.equal(deleted.status, 200); assert.equal(q.getProject(project.id), undefined);
});

test('invalid project edits leave ownership and data intact', async () => {
  const projects = () => db.prepare('SELECT * FROM projects ORDER BY id').all();
  const before = projects();
  for (const [method, data] of [
    ['POST', { model: 'unknown' }], ['PATCH', { name: '   ' }],
    ['PATCH', { name: 'invalid edit', model: 'unknown' }],
  ]) {
    const endpoint = method === 'POST' ? 'projects' : 'projects/[id]';
    const response = await route(endpoint)[method](request(karl, method, JSON.stringify(data)), context(a.project.id));
    assert.equal(response.status, 400); privateResponse(response);
    assert.deepEqual(projects(), before);
  }
});

test('failed mesh cleanup retains project', async t => {
  const { project, generation } = seed(other, 'Retained fixture');
  t.after(() => q.deleteProject(project.id));
  const job = q.createJob(project.id, 'trellis');
  q.updateJob(job.id, { remote_job_id: job.id });
  const abandon = t.mock.method(require('../.test-build/lib/mesh'), 'abandonRemoteJob', async () => {
    throw Error('abandonment unavailable');
  });
  const before = q.getProject(project.id);
  const response = await route('projects/[id]').DELETE(request(other, 'DELETE'), context(project.id));
  assert.equal(response.status, 503); privateResponse(response);
  assert.deepEqual(abandon.mock.calls.map(call => call.arguments), [[job.id]]);
  assert.deepEqual(q.getProject(project.id), before);
  assert.equal(q.getJob(job.id).project_id, project.id);
  assert.ok(fs.existsSync(storage.stlPath(generation.id)));
});

for (const [label, suffix, idKey] of [
  ['project', 'projects/[id]', 'project'], ['job', 'jobs/[id]', 'job'],
  ['reference', 'jobs/[id]/reference', 'job'], ['STL', 'files/[id]/stl', 'generation'],
  ['thumbnail', 'files/[id]/thumbnail', 'generation'],
  ['color preview', 'files/[id]/preview', 'generation'],
]) test(`${label} reads require the parent owner for both old and versioned URLs`, async () => {
  for (const [owner, mine, otherOwner] of [[karl, a, other], [other, b, karl]]) {
    for (const query of ['', '?private=1']) {
      const id = mine[idKey].id;
      const response = await route(suffix).GET(request(owner, 'GET', undefined, `http://local/api/${suffix}${query}`), context(id));
      assert.equal(response.status, 200); privateResponse(response);
      if (label === 'project') assert.equal((await response.json()).project.id, mine.project.id);
      if (label === 'job') {
        const { job, generation } = await response.json();
        assert.equal(job.id, id); assert.equal(job.status, 'done');
        assert.equal(job.project_id, mine.project.id);
        assert.equal(generation.id, mine.generation.id);
      }
      if (label === 'reference') {
        assert.equal(response.headers.get('Content-Type'), 'image/png');
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync(storage.referencePath(id)));
      }
      if (label === 'STL' || label === 'thumbnail') {
        assert.equal(response.headers.get('Content-Type'), label === 'STL' ? 'model/stl' : 'image/png');
        const file = label === 'STL' ? storage.stlPath(id) : storage.thumbnailPath(id);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync(file));
      }
      if (label === 'color preview') {
        assert.deepEqual((await response.json()).parts, [{ color: [1, 0, 0, 1], stl: mine.project.name }]);
      }
      const denied = await route(suffix).GET(request(otherOwner), context(id));
      assert.equal(denied.status, 404); privateResponse(denied);
      assert.ok(!(await denied.text()).includes(mine.project.name));
      const missing = await route(suffix).GET(new Request('http://local'), context(id));
      assert.equal(missing.status, 401); privateResponse(missing);
    }
  }
});

test('missing artifact or preview source returns 404 and preview failure returns 503', async () => {
  const generation = q.addGeneration(a.project.id, '', true, true, null);
  for (const kind of ['stl', 'thumbnail', 'preview']) {
    const response = await route('files/[id]/' + kind).GET(request(), context(generation.id));
    assert.equal(response.status, 404); privateResponse(response);
  }
  const broken = q.addGeneration(a.project.id, '// fixture', true, false, null);
  fs.writeFileSync(storage.previewPath(broken.id), '{');
  const response = await route('files/[id]/preview').GET(request(), context(broken.id));
  assert.equal(response.status, 503); privateResponse(response);
  assert.deepEqual(await response.json(), { error: 'Color preview unavailable' });
  assert.equal(q.getGeneration(broken.id).project_id, a.project.id);
});

test('every private API refuses missing identity, including create/list/activity/session and mutations', async () => {
  const cases = [['projects','GET'], ['projects','POST'], ['activity','GET'], ['auth/session','GET'],
    ['projects/[id]','GET'], ['projects/[id]','PATCH'], ['projects/[id]','DELETE'],
    ['projects/[id]/chat','POST'], ['projects/[id]/generate','POST'], ['projects/[id]/image','POST'],
    ['projects/import','POST'], ['projects/[id]/engineering-review','POST'],
    ['projects/[id]/tasks','GET'], ['projects/[id]/references/[candidateId]','GET'],
    ['projects/[id]/mesh','GET'], ['projects/[id]/mesh','POST'], ['jobs/[id]/retry','POST'],
    ['jobs/[id]','GET'], ['jobs/[id]/reference','GET'], ['files/[id]/stl','GET'], ['files/[id]/thumbnail','GET'], ['files/[id]/preview','GET']];
  assert.equal(cases.length, 22);
  const before = db.prepare('SELECT total_changes() AS n').get();
  const watchers = watcherCalls;
  for (const [suffix, method] of cases) {
    for (const badHeaders of [{}, { ...headers(), 'X-Laminarauth-Identity-Kind': 'service-token' }]) {
      const req = new Request('http://local', { method, headers: badHeaders, body: method === 'GET' ? undefined : '{}' });
      const id = suffix.startsWith('jobs/') ? a.job.id : suffix.startsWith('files/') ? a.generation.id : a.project.id;
      const response = await route(suffix)[method](req, context(id));
      assert.equal(req.bodyUsed, false);
      assert.equal(response.status, 401, `${suffix} ${method}`); privateResponse(response);
    }
  }
  assert.deepEqual(db.prepare('SELECT total_changes() AS n').get(), before);
  assert.equal(watcherCalls, watchers);
  const ok = route('auth/session').GET(request());
  assert.equal(ok.status, 204); assert.equal(ok.body, null); privateResponse(ok);
});

test('cross-owner mutations refuse before reading payloads, provider calls, file changes or watcher setup', async () => {
  const before = db.prepare('SELECT total_changes() AS count').get().count;
  const files = Object.fromEntries(['stl', 'thumbnails', 'references', 'scad'].map(dir => [dir, fs.readdirSync(path.join(directory, dir))]));
  for (const [owner, target] of [[other, a], [karl, b]]) {
    for (const [suffix, method] of [['projects/[id]','PATCH'], ['projects/[id]','DELETE'],
      ['projects/[id]/chat','POST'], ['projects/[id]/generate','POST'], ['projects/[id]/image','POST'],
      ['projects/[id]/engineering-review','POST'], ['projects/[id]/mesh','POST']]) {
      const req = request(owner, method, '{}');
      let reads = 0;
      req.json = req.formData = () => { reads++; throw new Error('Denied body must not be read'); };
      const response = await route(suffix)[method](req, context(target.project.id));
      assert.equal(req.bodyUsed, false); assert.equal(reads, 0);
      assert.equal(response.status, 404); privateResponse(response);
    }
    const beforeWatcher = watcherCalls;
    assert.equal((await route('jobs/[id]').GET(request(owner), context(target.job.id))).status, 404);
    assert.equal(watcherCalls, beforeWatcher);
  }
  assert.equal(db.prepare('SELECT total_changes() AS count').get().count, before);
  for (const [dir, names] of Object.entries(files)) assert.deepEqual(fs.readdirSync(path.join(directory, dir)), names);
});

test('missing jobs and missing saved references return private 404s', async () => {
  const job = q.createJob(a.project.id, 'trellis');
  const before = watcherCalls;
  for (const [suffix, id] of [['jobs/[id]', 'absent'], ['jobs/[id]/reference', 'absent'], ['jobs/[id]/reference', job.id]]) {
    const response = await route(suffix).GET(request(), context(id));
    assert.equal(response.status, 404); privateResponse(response);
  }
  assert.equal(watcherCalls, before);
});

test('a job cannot disclose a generation attached to another owner', async () => {
  q.updateJob(a.job.id, { generation_id: b.generation.id });
  const response = await route('jobs/[id]').GET(request(karl), context(a.job.id));
  assert.equal(response.status, 200); privateResponse(response);
  assert.equal((await response.json()).generation, undefined);
  q.updateJob(a.job.id, { generation_id: a.generation.id });
});

test('trusted restart recovery completes jobs across owners without browser identity; deleted jobs stay deleted', async () => {
  const jobs = [a, b].map(({ project }) => {
    const job = q.createJob(project.id, 'trellis');
    q.updateJob(job.id, { remote_job_id: job.id }); return job;
  });
  const doomed = seed(other, 'Deleted in flight');
  const late = q.createJob(doomed.project.id, 'trellis');
  q.updateJob(late.id, { remote_job_id: late.id });
  // A new process imports the production watcher after jobs were committed by this process.
  const resumed = spawnSync(process.execPath, ['-e', `
    let networkCalls = 0;
    global.fetch = async () => { networkCalls++; throw new Error('Network forbidden'); };
    const q = require('./.test-build/lib/queries');
    const mesh = require('./.test-build/lib/mesh');
    require('./.test-build/lib/openscad').renderStlThumbnail = () => false;
    require('./.test-build/lib/enrich').enrichInBackground = () => {};
    const acknowledgements = [];
    mesh.acknowledgeRemoteJob = async id => { acknowledgements.push(id); return { ok: true }; };
    mesh.fetchOriginalMesh = async () => null;
    mesh.getRemoteJob = async id => ({ job_id: id, status: 'done', report: null });
    mesh.fetchJobStl = async id => {
      if (id === process.env.LATE_JOB) q.deleteProject(process.env.LATE_PROJECT);
      return Buffer.from('solid synthetic\\nendsolid');
    };
    let tick;
    global.setInterval = callback => { tick = callback; return { unref() {} }; };
    require('./.test-build/lib/trellisJob').ensureWatcher();
    tick();
    (async () => {
      const ids = JSON.parse(process.env.RESUME_JOBS);
      for (let count = 0; count < 100 && ids.some(id => q.getJob(id).status !== 'done'); count++) {
        await new Promise(resolve => setImmediate(resolve));
      }
      await new Promise(resolve => setImmediate(resolve));
      if (ids.some(id => q.getJob(id).status !== 'done')) throw new Error('Recovery did not finish');
      if (networkCalls || acknowledgements.length !== ids.length || ids.some(id => !acknowledgements.includes(id))) {
        throw new Error('Unexpected recovery transport');
      }
      if (q.getJob(process.env.LATE_JOB)) throw new Error('Deleted job survived');
      require('./.test-build/lib/db').db.close();
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, STORAGE_ROOT: directory,
    LATE_JOB: late.id, LATE_PROJECT: doomed.project.id, RESUME_JOBS: JSON.stringify(jobs.map(job => job.id)) }, encoding: 'utf8' });
  assert.equal(resumed.status, 0, resumed.stderr);
  for (const job of jobs) {
    const done = q.getJob(job.id); assert.equal(done.status, 'done');
    assert.equal(q.getGeneration(done.generation_id).project_id, job.project_id);
    const owner = q.getProject(job.project_id).owner_identity;
    assert.ok(q.getOwnedGeneration(done.generation_id, owner));
    assert.equal(q.getOwnedGeneration(done.generation_id, owner === karl ? other : karl), undefined);
  }
  assert.equal(q.getJob(late.id), undefined);
  assert.equal(db.prepare('SELECT count(*) AS count FROM generations WHERE project_id = ?').get(doomed.project.id).count, 0);
});
