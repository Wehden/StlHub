const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), Module = require('node:module');
const build = path.resolve(__dirname, '../.test-build');
const resolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...rest) { return resolve.call(this, id.startsWith('@/') ? path.join(build,id.slice(2)) : id,...rest); };
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-drain-'));
process.env.STORAGE_ROOT = directory;
const { db } = require('../.test-build/lib/db');
const release = require('../.test-build/lib/releaseControl');
const queue = require('../.test-build/lib/buildTasks');
const q = require('../.test-build/lib/queries');
const stop = () => { clearInterval(global.__stlhubBuildWorker); global.__stlhubBuildWorker=undefined; };
after(() => { stop(); db.close(); Module._resolveFilename=resolve; fs.rmSync(directory,{recursive:true,force:true}); });

test('drain cannot race an accepted mutation or admit a new one', async () => {
  let finish;
  const pending = release.withAdmission(() => new Promise(r => { finish=r; }));
  assert.equal(release.releaseActivity().admissions,1);
  release.setReleaseDrain('release-1',true);
  assert.equal(release.releaseActivity().admissions,1);
  let called=false;
  const refused=await release.withAdmission(async()=>{called=true;return new Response();});
  assert.equal(refused.status,503); assert.equal(called,false);
  assert.equal(refused.headers.get('retry-after'),'30');
  assert.throws(()=>release.setReleaseDrain('other-release',false));
  finish(new Response()); await pending;
  assert.equal(release.releaseActivity().admissions,0);
  release.setReleaseDrain('release-1',false);
  assert.equal((await release.withAdmission(async()=>new Response())).status,200);
});

test('failed mutation frees its admission but does not reopen a release drain',async()=>{
  await assert.rejects(release.withAdmission(async()=>{release.setReleaseDrain('release-2',true);throw Error('failed');}));
  assert.equal(release.releaseActivity().admissions,0);
  assert.ok(release.releaseActivity().drain);
  release.setReleaseDrain('release-2',false);
});

test('release token is required, exact, and cannot be replaced with user identity',()=>{
  process.env.RELEASE_CONTROL_TOKEN='a'.repeat(40);
  for(const headers of [{},{authorization:'Bearer wrong'},{'X-Laminarauth-Identity':'karl@wehden.com'}])
    assert.equal(release.authenticatedRelease(new Request('http://local',{headers})),false);
  assert.equal(release.authenticatedRelease(new Request('http://local',{headers:{authorization:'Bearer '+'a'.repeat(40)}})),true);
});

test('same saved-reference retry is idempotent even after the original retry finishes',async()=>{
  const owner='karl@wehden.com', p=q.createProject(owner,'retry','qwen','A cube');
  const req=()=>new Request('http://local',{method:'POST',headers:{'X-Laminarauth-Identity':owner,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'},body:JSON.stringify({method:'parametric'})});
  const first=await (await queue.enqueueBuildRequest(req(),p.id,'generate','retry:original')).json(); stop();
  db.prepare("UPDATE build_tasks SET status='done', body='' WHERE id=?").run(first.task.id);
  const second=await (await queue.enqueueBuildRequest(req(),p.id,'generate','retry:original')).json(); stop();
  assert.equal(first.task.id,second.task.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM build_tasks WHERE project_id=?').get(p.id).n,1);
});

test('saved-reference retry rejects another owner and an unconfirmed provider session',async()=>{
  const retry=require('../.test-build/app/api/jobs/[id]/retry/route');
  const owner='karl@wehden.com', p=q.createProject(owner,'retry authorization','qwen','A cube');
  const job=q.createJob(p.id,'trellis');
  q.updateJob(job.id,{status:'error',remote_job_id:'remote-fixture'});
  const req=email=>new Request('http://local/retry',{method:'POST',headers:{'X-Laminarauth-Identity':email,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'}});
  const context={params:Promise.resolve({id:job.id})};
  const originalFetch=global.fetch;
  try {
    global.fetch=async()=>{throw Error('must not contact provider');};
    const before=db.prepare('SELECT total_changes() AS n').get().n;
    assert.equal((await retry.POST(req('other@example.com'),context)).status,404);
    assert.equal(db.prepare('SELECT total_changes() AS n').get().n,before);
    global.fetch=async()=>Response.json({status:'running',retry_safe:false});
    assert.equal((await retry.POST(req(owner),context)).status,409);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM build_tasks WHERE project_id=?').get(p.id).n,0);
  } finally {global.fetch=originalFetch;}
});
