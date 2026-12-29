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
let unexpectedCalls = 0;
delete process.env.LAMINARAUTH_DIRECTORY_URL;
delete process.env.LAMINARAUTH_DIRECTORY_TOKEN;
global.fetch = async () => { unexpectedCalls++; throw new Error('Network forbidden in admin tests'); };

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

function checked(response, status = 200) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control'), /private, no-store/);
  assert.equal(require('../.test-build/lib/releaseControl').releaseActivity().admissions, 0);
  assert.equal(unexpectedCalls, 0);
  return response;
}

function seed(owner, name, opts = {}) {
  const project = q.createProject(owner, name, 'qwen', 'A test part');
  const generation = q.addGeneration(project.id, `// ${name}`, opts.hasStl ?? true, true, opts.error ?? null);
  return { project, generation };
}

after(() => { db.close(); Module._resolveFilename = originalResolve; fs.rmSync(directory, { recursive: true, force: true }); });

test('admin routes refuse anonymous and non-admin callers', async t => {
  const mine = seed(karl, 'Karl fixture');
  fs.writeFileSync(storage.stlPath(mine.generation.id), 'retained');
  const before = db.prepare('SELECT total_changes() AS n').get();
  const protectedCalls = [
    t.mock.method(require('../.test-build/lib/approvalDirectory'), 'readApprovalDirectory'),
    ...['listAllUsers', 'listAllActivity', 'summarizeActivity', 'listProjectIdsForIdentity'].map(name => t.mock.method(q, name)),
  ];
  for (const [email, status] of [[undefined, 401], [other, 403]]) {
    checked(await route('admin/users').GET(request(email)), status);
    checked(await route('admin/activity').GET(request(email, 'GET', undefined, 'http://local/api/admin/activity')), status);
    const deletion = request(email, 'DELETE', JSON.stringify({ confirmIdentity: karl }),
      'http://local/api/admin/users/' + encodeURIComponent(karl));
    checked(await route('admin/users/[identity]').DELETE(deletion, context(karl)), status);
    assert.equal(deletion.bodyUsed, false);
    for (const spy of protectedCalls) assert.equal(spy.mock.callCount(), 0);
    assert.deepEqual(db.prepare('SELECT total_changes() AS n').get(), before);
    assert.deepEqual(q.getProject(mine.project.id), mine.project);
    assert.equal(fs.readFileSync(storage.stlPath(mine.generation.id), 'utf8'), 'retained');
  }
});

test('an admin sees aggregate counts across every user, not just their own projects', async () => {
  seed(karl, 'Karl A');
  seed(other, 'Other B', { error: 'compile failed: unknown function rotate_extrude' });

  const res = await route('admin/users').GET(request(admin));
  checked(res);
  const { users } = await res.json();
  const karlRow = users.find(u => u.owner_identity === karl);
  const otherRow = users.find(u => u.owner_identity === other);
  assert.equal(karlRow.project_count, q.listProjectIdsForIdentity(karl).length);
  assert.ok(karlRow.project_count >= 1);
  assert.equal(otherRow.project_count, q.listProjectIdsForIdentity(other).length);
  assert.equal(otherRow.error_count, db.prepare('SELECT count(*) AS n FROM generations g JOIN projects p ON g.project_id=p.id WHERE p.owner_identity=? AND g.error IS NOT NULL').get(other).n);
  assert.ok(otherRow.error_count >= 1);

  // The allowlist is case-insensitive and whitespace-tolerant.
  checked(await route('admin/users').GET(request('Karl@Wehden.com')));
});

test('activity summary rolls up errors by message and the feed spans every owner', async () => {
  seed(karl, 'Activity fixture');
  seed(other, 'Failed fixture', { error: 'compile failed: unknown function rotate_extrude' });
  const res = await route('admin/activity').GET(
    request(admin, 'GET', undefined, 'http://local/api/admin/activity?days=90&limit=200')
  );
  checked(res);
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
  fs.writeFileSync(storage.stlPath(survivor.generation.id), 'retained');
  const remaining = q.listProjectIdsForIdentity(karl);
  const targets = q.listProjectIdsForIdentity(other);

  const mismatch = await route('admin/users/[identity]').DELETE(
    request(admin, 'DELETE', JSON.stringify({ confirmIdentity: 'wrong@example.com' }), `http://local/api/admin/users/${encodeURIComponent(other)}`),
    context(other)
  );
  checked(mismatch, 400);
  assert.deepEqual(q.listProjectIdsForIdentity(other), targets);
  assert.equal(fs.readFileSync(storage.stlPath(target.generation.id), 'utf8'), 'solid x\nendsolid');
  assert.ok(q.getProject(target.project.id), 'a mismatched confirmation must not delete anything');

  const ok = await route('admin/users/[identity]').DELETE(
    request(admin, 'DELETE', JSON.stringify({ confirmIdentity: other }), `http://local/api/admin/users/${encodeURIComponent(other)}`),
    context(other)
  );
  checked(ok);
  const body = await ok.json();
  assert.ok(body.deleted >= 1);
  assert.equal(body.deleted, targets.length);
  assert.deepEqual(q.listProjectIdsForIdentity(other), []);
  assert.deepEqual(q.listProjectIdsForIdentity(karl), remaining);
  assert.equal(fs.readFileSync(storage.stlPath(survivor.generation.id), 'utf8'), 'retained');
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
    const result = await checked(res).json();
    assert.equal(fs.readFileSync(storage.stlPath(a.generation.id),'utf8'), 'fixture');
    assert.equal(result.deleted, 1);
    assert.deepEqual(result.failed.map(f => f.id), [a.project.id]);
    assert.ok(q.getProject(a.project.id));
    assert.equal(q.getProject(b.project.id), undefined);
    const users = await checked(await route('admin/users').GET(request(admin))).json();
    assert.equal(users.users.find(u => u.owner_identity === 'partial@example.com').project_count, 1);
  } finally { fs.promises.rm = originalRm; }
  const retry = await route('admin/users/[identity]').DELETE(
    request(admin, 'DELETE', JSON.stringify({confirmIdentity:'partial@example.com'})), context('partial@example.com'));
  assert.deepEqual(await checked(retry).json(), {deleted: 1, failed: []});
  assert.equal(q.getProject(a.project.id), undefined);
  assert.equal(fs.existsSync(storage.stlPath(a.generation.id)), false);
});

test('admin access fails closed with no configured identities and Kubernetes uses the dedicated secret', async () => {
  const configured = process.env.ADMIN_IDENTITIES;
  delete process.env.ADMIN_IDENTITIES;
  try { checked(await route('admin/users').GET(request(admin)), 403); }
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
 global.fetch=async(url, init)=>{
   calls++;
   assert.equal(url, process.env.LAMINARAUTH_DIRECTORY_URL);
   assert.ok(init.headers.Authorization === 'Bearer ' + process.env.LAMINARAUTH_DIRECTORY_TOKEN);
   return Response.json({route_id:'stlhub-main',observed_at:new Date().toISOString(),users:[{email:'owen@example.com',approval_status:'approved'}]});};
 try{
  checked(await route('admin/users').GET(request(other)),403);assert.equal(calls,0);
  let body=await checked(await route('admin/users').GET(request(admin))).json();
  assert.equal(body.directory.status,'available');
  assert.equal(body.users.find(u=>u.owner_identity==='owen@example.com').last_activity_at,null);
  seed('owen@example.com','Delete this project');
  checked(await route('admin/users/[identity]').DELETE(request(admin,'DELETE',JSON.stringify({confirmIdentity:'owen@example.com'})),context('owen@example.com')));
  body=await checked(await route('admin/users').GET(request(admin))).json();
  assert.equal(body.users.find(u=>u.owner_identity==='owen@example.com').project_count,0);
  assert.equal(body.users.find(u=>u.owner_identity==='owen@example.com').approval_status,'approved');
  assert.equal(calls,2);
  seed('fallback@example.com','Offline fallback');
  global.fetch=async()=>{calls++;throw new Error('directory offline');};
  body=await checked(await route('admin/users').GET(request(admin))).json();
  assert.equal(calls,3);
  assert.ok(body.users.some(u=>u.owner_identity==='fallback@example.com'));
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
