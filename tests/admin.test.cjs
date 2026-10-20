const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const build = path.resolve(__dirname, '../.test-build');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...args) {
  return originalResolve.call(this, id.startsWith('@/') ? path.join(build, id.slice(2)) : id, ...args);
};
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-admin-'));
process.env.STORAGE_ROOT = directory;
process.env.STL_HUB_KEY = '';
process.env.OPENAI_API_KEY = '';
process.env.OPENAI_KEY = '';
global.fetch = async () => { throw new Error('Network forbidden in admin tests'); };

const { db } = require('../.test-build/lib/db');
const q = require('../.test-build/lib/queries');
const storage = require('../.test-build/lib/storage');

const admin = 'admin@wehden.com', karl = 'karl@wehden.com', other = 'other@example.com';
// Whitespace and mixed case: the allowlist parser must tolerate both.
process.env.ADMIN_IDENTITIES = ` ${admin} ,Karl@Wehden.com`;

function headers(owner) {
  return owner
    ? { 'X-Laminarauth-Identity': owner, 'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main' }
    : {};
}
function request(owner, method = 'GET', body, url = 'http://local/api/admin/users') {
  return new Request(url, { method, headers: headers(owner), body });
}
const context = identity => ({ params: Promise.resolve({ identity }) });
const route = suffix => require(`../.test-build/app/api/${suffix}/route`);

function seed(owner, name, opts = {}) {
  const project = q.createProject(owner, name, 'qwen', 'A test part');
  const generation = q.addGeneration(project.id, `// ${name}`, opts.hasStl ?? true, true, opts.error ?? null);
  return { project, generation };
}

after(() => { db.close(); Module._resolveFilename = originalResolve; fs.rmSync(directory, { recursive: true, force: true }); });

test('admin routes refuse anonymous and non-admin callers', async () => {
  const mine = seed(karl, 'Karl fixture');

  for (const call of [
    () => route('admin/users').GET(request(undefined)),
    () => route('admin/activity').GET(request(undefined, 'GET', undefined, 'http://local/api/admin/activity')),
    () => route('admin/users/[identity]').DELETE(
      request(undefined, 'DELETE', undefined, `http://local/api/admin/users/${encodeURIComponent(karl)}`),
      context(karl)
    ),
  ]) assert.equal((await call()).status, 401);

  for (const call of [
    () => route('admin/users').GET(request(other)),
    () => route('admin/activity').GET(request(other, 'GET', undefined, 'http://local/api/admin/activity')),
    () => route('admin/users/[identity]').DELETE(
      request(other, 'DELETE', JSON.stringify({ confirmIdentity: karl }), `http://local/api/admin/users/${encodeURIComponent(karl)}`),
      context(karl)
    ),
  ]) assert.equal((await call()).status, 403);

  // A non-admin's 403 must not have touched anything it was denied access to.
  assert.ok(q.getProject(mine.project.id));
});

test('an admin sees aggregate counts across every user, not just their own projects', async () => {
  seed(karl, 'Karl A');
  seed(other, 'Other B', { error: 'compile failed: unknown function rotate_extrude' });

  const res = await route('admin/users').GET(request(admin));
  assert.equal(res.status, 200);
  const { users } = await res.json();
  const karlRow = users.find(u => u.owner_identity === karl);
  const otherRow = users.find(u => u.owner_identity === other);
  assert.ok(karlRow.project_count >= 1);
  assert.ok(otherRow.error_count >= 1);

  // The allowlist is case-insensitive and whitespace-tolerant.
  assert.equal((await route('admin/users').GET(request('Karl@Wehden.com'))).status, 200);
});

test('activity summary rolls up errors by message and the feed spans every owner', async () => {
  const res = await route('admin/activity').GET(
    request(admin, 'GET', undefined, 'http://local/api/admin/activity?days=90&limit=200')
  );
  assert.equal(res.status, 200);
  const { events, summary } = await res.json();
  assert.ok(events.some(e => e.owner_identity === karl));
  assert.ok(events.some(e => e.owner_identity === other));
  assert.ok(summary.errorCount >= 1);
  assert.ok(summary.topErrors.some(e => e.message.includes('rotate_extrude')));
});

test('deleting a user requires confirmIdentity to match exactly, then removes only their data and files', async () => {
  const target = seed(other, 'To be deleted');
  fs.writeFileSync(storage.stlPath(target.generation.id), 'solid x\nendsolid');
  const survivor = seed(karl, 'Survives');

  const mismatch = await route('admin/users/[identity]').DELETE(
    request(admin, 'DELETE', JSON.stringify({ confirmIdentity: 'wrong@example.com' }), `http://local/api/admin/users/${encodeURIComponent(other)}`),
    context(other)
  );
  assert.equal(mismatch.status, 400);
  assert.ok(q.getProject(target.project.id), 'a mismatched confirmation must not delete anything');

  const ok = await route('admin/users/[identity]').DELETE(
    request(admin, 'DELETE', JSON.stringify({ confirmIdentity: other }), `http://local/api/admin/users/${encodeURIComponent(other)}`),
    context(other)
  );
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.ok(body.deleted >= 1);
  assert.deepEqual(body.failed, []);
  assert.equal(q.getProject(target.project.id), undefined);
  assert.equal(fs.existsSync(storage.stlPath(target.generation.id)), false);
  assert.ok(q.getProject(survivor.project.id), "another user's data must survive");
});

test('pre-generation failures appear in account counts, activity and failure rollup', () => {
  const p = q.createProject('failed@example.com', 'Provider failure');
  const now = Date.now();
  db.prepare("INSERT INTO build_tasks(id, project_id, kind, body, status, error, created_at, updated_at) VALUES (?, ?, 'generate', '{}', 'error', ?, ?, ?)")
    .run('provider-failure', p.id, 'Provider unavailable (HTTP 503)', now, now);
  const summary = q.summarizeActivity(86400000);
  assert.ok(summary.taskErrorCount >= 1);
  assert.ok(summary.activeUsers >= 1);
  assert.equal(summary.topErrors.find(e => e.message === 'Provider unavailable (HTTP 503)').count, 1);
  assert.equal(q.listAllUsers().find(u => u.owner_identity === 'failed@example.com').task_error_count, 1);
  assert.ok(q.listAllActivity().some(e => e.project_id === p.id && e.kind === 'task' && e.status === 'error'));
  assert.ok(!q.listActivity(karl).some(e => e.project_id === p.id));
  db.prepare('UPDATE build_tasks SET updated_at = ? WHERE id = ?').run(now - 2 * 86400000, 'provider-failure');
  assert.ok(!q.summarizeActivity(86400000).topErrors.some(e => e.message === 'Provider unavailable (HTTP 503)'));
});

test('last activity includes project, task and job updates after an old generation', () => {
  const { project, generation } = seed('recent@example.com', 'Recent');
  const now = Date.now();
  db.prepare('UPDATE generations SET created_at = ? WHERE id = ?').run(now - 86400000, generation.id);
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, project.id);
  const last = () => q.listAllUsers().find(u => u.owner_identity === 'recent@example.com').last_activity_at;
  assert.equal(last(), now);
  db.prepare("INSERT INTO build_tasks(id,project_id,kind,body,status,created_at,updated_at) VALUES (?,?,'generate','{}','done',?,?)").run('recent-task', project.id, now, now + 10);
  assert.equal(last(), now + 10);
  db.prepare("INSERT INTO jobs(id,project_id,kind,status,created_at,updated_at) VALUES (?,?,'trellis','done',?,?)").run('recent-job', project.id, now, now + 20);
  assert.equal(last(), now + 20);
});

test('cleanup failure retains the project for retry and reports partial account deletion', async () => {
  const a = seed('partial@example.com', 'Retained');
  const b = seed('partial@example.com', 'Deleted');
  fs.writeFileSync(storage.stlPath(a.generation.id), 'fixture');
  const originalRm = fs.promises.rm;
  fs.promises.rm = async (file, options) => {
    if (file === storage.stlPath(a.generation.id)) throw new Error('Injected file cleanup failure');
    return originalRm(file, options);
  };
  try {
    const res = await route('admin/users/[identity]').DELETE(
      request(admin, 'DELETE', JSON.stringify({confirmIdentity:'partial@example.com'})), context('partial@example.com'));
    const result = await res.json();
    assert.equal(result.deleted, 1);
    assert.deepEqual(result.failed.map(f => f.id), [a.project.id]);
    assert.ok(q.getProject(a.project.id));
    assert.equal(q.getProject(b.project.id), undefined);
    const users = await (await route('admin/users').GET(request(admin))).json();
    assert.equal(users.users.find(u => u.owner_identity === 'partial@example.com').project_count, 1);
  } finally { fs.promises.rm = originalRm; }
  const retry = await route('admin/users/[identity]').DELETE(
    request(admin, 'DELETE', JSON.stringify({confirmIdentity:'partial@example.com'})), context('partial@example.com'));
  assert.deepEqual((await retry.json()).failed, []);
  assert.equal(fs.existsSync(storage.stlPath(a.generation.id)), false);
});

test('admin access fails closed with no configured identities and Kubernetes uses the dedicated secret', async () => {
  const configured = process.env.ADMIN_IDENTITIES;
  delete process.env.ADMIN_IDENTITIES;
  try { assert.equal((await route('admin/users').GET(request(admin))).status,403); }
  finally { process.env.ADMIN_IDENTITIES = configured; }
  const manifest = fs.readFileSync(path.resolve(__dirname,'../k8s/app.yaml'),'utf8');
  assert.match(manifest,/name: ADMIN_IDENTITIES\s+valueFrom:\s+secretKeyRef:\s+name: stlhub-admin\s+key: identities\s+optional: true/);
});

test('job failures appear in common failures without recounting their request result', () => {
  const p = q.createProject('job-failure@example.com', 'Mesh failure');
  const now = Date.now();
  db.prepare("INSERT INTO jobs(id,project_id,kind,status,error,created_at,updated_at) VALUES (?,?,'trellis','error',?,?,?)")
    .run('mesh-error', p.id, 'Mesh worker unavailable', now, now);
  db.prepare("INSERT INTO build_tasks(id,project_id,kind,body,status,error,result,created_at,updated_at) VALUES (?,?,'generate','{}','error',?,?,?,?)")
    .run('mesh-request-error', p.id, 'Mesh worker unavailable', JSON.stringify({job:{id:'mesh-error',status:'error'}}), now, now);
  const summary = q.summarizeActivity(86400000);
  assert.equal(summary.topErrors.find(e=>e.message==='Mesh worker unavailable').count,1);
  const account = q.listAllUsers().find(u=>u.owner_identity==='job-failure@example.com');
  assert.equal(account.task_error_count,1);
  assert.equal(account.job_error_count,1);
});

test('admin roster includes approved users before usage and after deleting their last project', async()=>{
 const oldFetch=global.fetch;
 process.env.LAMINARAUTH_DIRECTORY_URL='http://directory/v1/approved-users';
 process.env.LAMINARAUTH_DIRECTORY_TOKEN='test-token';
 let calls=0;
 global.fetch=async()=>{calls++;return Response.json({route_id:'stlhub-main',observed_at:new Date().toISOString(),users:[{email:'owen@example.com',approval_status:'approved'}]});};
 try{
  assert.equal((await route('admin/users').GET(request(other))).status,403);assert.equal(calls,0);
  let body=await (await route('admin/users').GET(request(admin))).json();
  assert.equal(body.directory.status,'available');
  assert.equal(body.users.find(u=>u.owner_identity==='owen@example.com').last_activity_at,null);
  seed('owen@example.com','Delete this project');
  await route('admin/users/[identity]').DELETE(request(admin,'DELETE',JSON.stringify({confirmIdentity:'owen@example.com'})),context('owen@example.com'));
  body=await (await route('admin/users').GET(request(admin))).json();
  assert.equal(body.users.find(u=>u.owner_identity==='owen@example.com').project_count,0);
  assert.equal(body.users.find(u=>u.owner_identity==='owen@example.com').approval_status,'approved');
  global.fetch=async()=>{throw new Error('directory offline');};
  body=await (await route('admin/users').GET(request(admin))).json();
  assert.equal(body.directory.status,'unavailable');assert.ok(body.users.every(u=>u.approval_status==='unknown'));
 }finally{global.fetch=oldFetch;delete process.env.LAMINARAUTH_DIRECTORY_URL;delete process.env.LAMINARAUTH_DIRECTORY_TOKEN;}
});

test('common failures retain latest raw diagnostic and timestamp when paths differ',()=>{
 const a=seed('errors@example.com','Grouped A',{error:'ERROR: Parser error: syntax error in file /data/a.scad, line 17',hasStl:false});
 const b=seed('errors@example.com','Grouped B',{error:'ERROR: Parser error: syntax error in file /data/b.scad, line 18',hasStl:false});
 const now=Date.now();
 db.prepare('UPDATE generations SET created_at=? WHERE id=?').run(now-1000,a.generation.id);
 db.prepare('UPDATE generations SET created_at=? WHERE id=?').run(now,b.generation.id);
 const error=q.summarizeActivity(86400000).topErrors.find(e=>e.message==='OpenSCAD syntax error');
 assert.equal(error.count,2);assert.equal(error.last_at,now);assert.match(error.example,/b.scad, line 18/);
});
