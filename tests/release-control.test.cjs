const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), Module = require('node:module');
const build = path.resolve(__dirname, '../.test-build');
const resolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...rest) { return resolve.call(this, id.startsWith('@/') ? path.join(build,id.slice(2)) : id,...rest); };
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-drain-'));
process.env.STORAGE_ROOT = directory;
for (const key of ['STL_HUB_KEY','OPENAI_KEY','OPENAI_API_KEY','OPENROUTER_API_KEY','OLLAMA_API_KEY','LAMINAR_KEY']) delete process.env[key];
process.env.RELEASE_CONTROL_TOKEN = 'a'.repeat(40);
let unexpectedCalls = 0;
global.fetch = async () => { unexpectedCalls++; throw Error('Unexpected network call'); };
const { db } = require('../.test-build/lib/db');
const release = require('../.test-build/lib/releaseControl');
const queue = require('../.test-build/lib/buildTasks');
const q = require('../.test-build/lib/queries');
const stop = () => { clearInterval(global.__stlhubBuildWorker); global.__stlhubBuildWorker=undefined; };
after(() => { stop(); db.close(); Module._resolveFilename=resolve; fs.rmSync(directory,{recursive:true,force:true}); });

function checked(response, status) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control'), /private, no-store/);
  assert.equal(unexpectedCalls, 0);
  return response;
}

test('health limits configuration visibility', async t => {
  const scad = require('../.test-build/lib/openscad');
  const watcher = t.mock.method(require('../.test-build/lib/trellisJob'), 'ensureWatcher', () => {});
  const recover = t.mock.method(require('../.test-build/lib/previewRecovery'), 'recoverMissingPreview', () => {});
  t.mock.method(scad, 'openscadVersion', async () => 'OpenSCAD fixture');
  let healthy = true;
  t.mock.method(scad, 'previewStatus', () => ({ ok: healthy, detail: 'fixture' }));
  const { GET } = require('../.test-build/app/api/health/route');
  process.env.STLHUB_AUTH_USER = 'operator';
  process.env.STLHUB_AUTH_PASSWORD = 'fixture';
  const basic = 'Basic ' + Buffer.from('operator:fixture').toString('base64');
  try {
    for (const ok of [true, false]) {
      healthy = ok;
      for (const authorization of [null, 'Basic incorrect', basic]) {
        const response = await GET(new Request('http://local/api/health', {
          headers: authorization ? { authorization } : {},
        }));
        assert.equal(response.status, ok ? 200 : 503);
        const body = await response.json();
        assert.equal(body.auth, 'enabled');
        assert.equal(body.status, ok ? 'ok' : 'degraded');
        assert.equal(body.checks.database.ok, true);
        assert.equal(body.checks.openscad.ok, true);
        assert.equal(body.checks.preview.ok, ok);
        if (authorization === basic) assert.ok(body.config.mesh && body.config.text);
        else assert.equal('config' in body, false);
      }
    }
    assert.equal(watcher.mock.callCount(), 6);
    assert.equal(recover.mock.callCount(), 3);
    assert.equal(unexpectedCalls, 0);
  } finally {
    delete process.env.STLHUB_AUTH_USER;
    delete process.env.STLHUB_AUTH_PASSWORD;
  }
});

// REQ-010. Run before seeding the persisted collection and retry fixtures below.
async function releaseFixture(t, method) {
  const route = require('../.test-build/app/api/internal/release/route');
  const collect = t.mock.method(require('../.test-build/lib/meshCollection'), 'collectTerminalMeshJobs');
  const mesh = t.mock.method(require('../.test-build/lib/mesh'), 'meshActivity', async () =>
    ({ active: 0, uncollected: 0, recovery_held: false }));
  const invoke = (body, headers = { authorization: 'Bearer ' + process.env.RELEASE_CONTROL_TOKEN }) => {
    const request = new Request('http://local/api/internal/release', { method, headers, body });
    return { request, response: route[method](request) };
  };
  const before = release.releaseActivity();
  for (const headers of [{}, { authorization: 'Bearer ' + 'b'.repeat(40) }, {
    'X-Laminarauth-Identity': 'operator@example.com',
    'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main',
  }]) {
    const { request, response } = invoke(method === 'POST' ? '{"releaseId":"other","draining":true}' : undefined, headers);
    checked(await response, 403);
    assert.equal(request.bodyUsed, false);
    assert.equal(collect.mock.callCount(), 0);
    assert.equal(mesh.mock.callCount(), 0);
    assert.deepEqual(release.releaseActivity(), before);
  }
  return { call: body => invoke(body).response, collect, mesh };
}

test('release readiness requires bearer', async t => {
  const { call, collect, mesh } = await releaseFixture(t, 'GET');
  assert.equal((await checked(await call(), 200).json()).ready, false);
  release.setReleaseDrain('ready', true);
  try {
    checked(await release.withAdmission(async () => new Response()), 503);
    await release.trackAcceptedWork(async () => {
      const busy = await checked(await call(), 200).json();
      assert.equal(busy.admissions, 1);
      assert.equal(busy.ready, false);
    });
    for (const state of [{active:1}, {uncollected:1}, {recovery_held:true}]) {
      mesh.mock.mockImplementationOnce(async () => ({ active: 0, uncollected: 0, recovery_held: false, ...state }));
      const busy = await checked(await call(), 200).json();
      assert.equal(busy.ready, false);
    }
    const ready = await checked(await call(), 200).json();
    assert.equal(ready.ready, true);
    assert.equal(ready.drain.release_id, 'ready');
    assert.deepEqual([ready.admissions, ready.tasks, ready.jobs], [0, 0, 0]);
    mesh.mock.mockImplementationOnce(async () => { throw Error('mesh unavailable'); });
    checked(await call(), 503);
    assert.equal(collect.mock.callCount(), 7);
    assert.equal(mesh.mock.callCount(), 7);
    assert.equal(release.releaseActivity().drain.release_id, 'ready');
    assert.equal(release.releaseActivity().admissions, 0);
  } finally { release.setReleaseDrain('ready', false); }
});

test('only the owning release can resume', async t => {
  const { call, collect, mesh } = await releaseFixture(t, 'POST');
  const post = (releaseId, draining) => call(JSON.stringify({ releaseId, draining }));
  checked(await call('{'), 400);
  checked(await post(42, true), 400);
  checked(await post('owner', 'true'), 400);
  assert.equal(release.releaseActivity().drain, null);
  assert.equal(collect.mock.callCount(), 0);
  assert.equal(mesh.mock.callCount(), 0);
  try {
    const drained = await checked(await post('owner', true), 200).json();
    assert.equal(drained.drain.release_id, 'owner');
    assert.equal(drained.ready, true);
    for (const draining of [true, false]) {
      checked(await post('competitor', draining), 409);
      assert.equal(release.releaseActivity().drain.release_id, 'owner');
    }
    const result = await checked(await post('owner', false), 200).json();
    assert.equal(result.resumed, true);
    assert.equal(result.drain, null);
    assert.equal(release.releaseActivity().drain, null);
    assert.equal(release.releaseActivity().admissions, 0);
    assert.equal(collect.mock.callCount(), 1);
    assert.equal(mesh.mock.callCount(), 1);
  } finally { release.setReleaseDrain('owner', false); }
});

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
  const req=()=>new Request('http://local',{method:'POST',headers:{'X-Laminarauth-Identity':owner,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'},body:JSON.stringify({method:'auto'})});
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
    checked(await retry.POST(req('other@example.com'),context), 404);
    assert.equal(db.prepare('SELECT total_changes() AS n').get().n,before);
    global.fetch=async()=>Response.json({status:'running',retry_safe:false});
    checked(await retry.POST(req(owner),context), 409);
    assert.equal(release.releaseActivity().admissions, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM build_tasks WHERE project_id=?').get(p.id).n,0);
  } finally {global.fetch=originalFetch;}
});

test('release collection acknowledges recorded safe errors and persists retry proof first', async()=>{
  const route=require('../.test-build/app/api/internal/release/route');
  const p=q.createProject('karl@wehden.com','failed collection','qwen','owl');
  const j=q.createJob(p.id,'trellis');
  q.updateJob(j.id,{status:'error',remote_job_id:j.id});
  const originalFetch=global.fetch, acknowledgements=[];
  try {
    global.fetch=async(url,init)=>{
      if(String(url).endsWith('/activity')) return Response.json({active:0,uncollected:0,recovery_held:false});
      if(String(url).endsWith('/ack')) {
        assert.equal(init.method, 'POST');
        if (String(url).includes(j.id)) {
          assert.equal(db.prepare('SELECT mesh_retry_safe FROM jobs WHERE id=?').get(j.id).mesh_retry_safe, 1);
        }
        acknowledgements.push(String(url));
        return Response.json({ok:true});
      }
      return Response.json({status:'error',retry_safe:true});
    };
    const response=await route.GET(new Request('http://local',{headers:{authorization:'Bearer '+'a'.repeat(40)}}));
    checked(response, 200);
    assert.ok(acknowledgements.some(url=>url.includes(j.id)));
    assert.equal(db.prepare('SELECT mesh_acked FROM jobs WHERE id=?').get(j.id).mesh_acked,1);
  } finally {global.fetch=originalFetch;}
});

test('failed acknowledgements retry after reload and preserve proof before cleanup',async()=>{
  const p=q.createProject('karl@wehden.com','ack retry','qwen','owl'), j=q.createJob(p.id,'trellis');
  q.updateJob(j.id,{status:'error',remote_job_id:j.id});
  let attempts=0;
  const originalFetch=global.fetch;
  try {
    global.fetch=async(url)=>{
      if(String(url).endsWith('/ack')) {
        assert.equal(db.prepare('SELECT mesh_retry_safe FROM jobs WHERE id=?').get(j.id).mesh_retry_safe,1);
        if(++attempts===1) throw Error('lost acknowledgement');
        return Response.json({ok:true});
      }
      return Response.json({status:'error',retry_safe:true});
    };
    const modulePath=require.resolve('../.test-build/lib/meshCollection');
    await assert.rejects(require(modulePath).collectTerminalMeshJobs());
    assert.equal(db.prepare('SELECT mesh_acked FROM jobs WHERE id=?').get(j.id).mesh_acked,0);
    delete require.cache[modulePath];
    await require(modulePath).collectTerminalMeshJobs();
    assert.equal(attempts,2);
    assert.equal(db.prepare('SELECT mesh_acked FROM jobs WHERE id=?').get(j.id).mesh_acked,1);
  } finally {global.fetch=originalFetch;}
});

test('collection waits for remote termination and reconciliation',async()=>{
  const p=q.createProject('karl@wehden.com','held error','qwen','owl'), j=q.createJob(p.id,'trellis');
  q.updateJob(j.id,{status:'error',remote_job_id:j.id});
  let remote={status:'running',retry_safe:false}, acks=0;
  const originalFetch=global.fetch;
  try {
    global.fetch=async(url)=>{
      if(String(url).endsWith('/ack')) {acks++;return Response.json({ok:true});}
      return Response.json(remote);
    };
    const collect=require('../.test-build/lib/meshCollection').collectTerminalMeshJobs;
    await collect();
    remote={status:'error',retry_safe:false}; await collect();
    assert.equal(acks,0);
    assert.equal(db.prepare('SELECT mesh_retry_safe FROM jobs WHERE id=?').get(j.id).mesh_retry_safe,0);
    remote.retry_safe=true; await collect();
    assert.equal(acks,1);
    assert.equal(db.prepare('SELECT mesh_acked FROM jobs WHERE id=?').get(j.id).mesh_acked,1);
  } finally {global.fetch=originalFetch;}
});

test('saved reference remains retryable after reaping only with durable proof',async()=>{
  const retry=require('../.test-build/app/api/jobs/[id]/retry/route');
  const owner='karl@wehden.com', p=q.createProject(owner,'reaped retry','qwen','owl'), j=q.createJob(p.id,'trellis');
  q.updateJob(j.id,{status:'error',remote_job_id:j.id});
  fs.writeFileSync(require('../.test-build/lib/storage').referencePath(j.id),Buffer.from('saved image'));
  const req=()=>new Request('http://local/retry',{method:'POST',headers:{'X-Laminarauth-Identity':owner,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'}});
  const context={params:Promise.resolve({id:j.id})}, originalFetch=global.fetch;
  try {
    global.fetch=async()=>new Response('',{status:404});
    checked(await retry.POST(req(),context), 409);
    db.prepare('UPDATE jobs SET mesh_retry_safe=1 WHERE id=?').run(j.id);
    global.fetch=async()=>new Response('',{status:503});
    checked(await retry.POST(req(),context), 409);
    global.fetch=async()=>new Response('',{status:404});
    checked(await retry.POST(req(),context), 202);stop();
    assert.ok(fs.existsSync(require('../.test-build/lib/storage').referencePath(j.id)));
  } finally {global.fetch=originalFetch;stop();}
});

test('idle watcher collects failed jobs without waiting for a deployment',async()=>{
  const p=q.createProject('karl@wehden.com','idle collection','qwen','owl'), j=q.createJob(p.id,'trellis');
  q.updateJob(j.id,{status:'error',remote_job_id:j.id});
  const originalFetch=global.fetch;
  try {
    global.fetch=async()=>Response.json({status:'error',retry_safe:true,ok:true});
    require('../.test-build/lib/trellisJob').ensureWatcher();
    const deadline=Date.now()+7000;
    while(!db.prepare('SELECT mesh_acked FROM jobs WHERE id=?').get(j.id).mesh_acked && Date.now()<deadline)
      await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(db.prepare('SELECT mesh_acked FROM jobs WHERE id=?').get(j.id).mesh_acked,1);
  } finally {
    clearInterval(global.__stlhubJobWatcher);global.__stlhubJobWatcher=undefined;
    global.fetch=originalFetch;
  }
});

for (const [reason, downloadStatus] of [['Lost contact with the mesh service', 503], ['Gave up after running', 404]]) {
  test(`collects late remote success after ${reason}`,async()=>{
    const owner='karl@wehden.com', p=q.createProject(owner,'late completion','qwen','owl'), j=q.createJob(p.id,'trellis');
    q.updateJob(j.id,{remote_job_id:j.id,started_at:1});q.failJob(j.id,reason);
    const originalFetch=global.fetch;
    const openscad=require('../.test-build/lib/openscad'), enrich=require('../.test-build/lib/enrich');
    const render=openscad.renderStlThumbnail, enrichOriginal=enrich.enrichInBackground;
    openscad.renderStlThumbnail=async()=>true;enrich.enrichInBackground=()=>{};
    let failDownload=true, acks=0;
    const stl=Buffer.from('late completed STL fixture');
    try {
      global.fetch=async(url)=>{
        const location=String(url);
        if(location.endsWith('/ack')) {
          assert.equal(q.getJob(j.id).status,'done');
          assert.deepEqual(fs.readFileSync(require('../.test-build/lib/storage').stlPath(j.id)),stl);
          acks++;return Response.json({ok:true});
        }
        if(location.endsWith('/stl')) {
          if(failDownload) return new Response('',{status:downloadStatus});
          return new Response(stl);
        }
        if(location.endsWith('/original')) return new Response('',{status:404});
        return Response.json({status:'done',report:null});
      };
      const collect=require('../.test-build/lib/meshCollection').collectTerminalMeshJobs;
      await assert.rejects(collect());
      assert.equal(q.getJob(j.id).status,'error');assert.equal(acks,0);
      failDownload=false;await collect();await collect();
      assert.equal(q.getJob(j.id).status,'done');
      assert.equal(q.getJob(j.id).generation_id,j.id);
      assert.equal(q.getJob(j.id).error,null);
      assert.equal(acks,1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generations WHERE project_id=?').get(p.id).n,1);
    } finally {global.fetch=originalFetch;openscad.renderStlThumbnail=render;enrich.enrichInBackground=enrichOriginal;}
  });
}

test('never-confirmed submission retries the same ID, reference, and options',async()=>{
  const retry=require('../.test-build/app/api/jobs/[id]/retry/route');
  const trellis=require('../.test-build/lib/trellisJob');
  const owner='karl@wehden.com', p=q.createProject(owner,'lost submission','qwen','owl');
  const originalFetch=global.fetch, submissions=[];
  let reject=true;
  try {
    global.fetch=async(url,init)=>{
      if(String(url).endsWith('/jobs') && init?.method==='POST') {
        const form=init.body;
        submissions.push({id:form.get('request_id'),image:await form.get('image').text(),seed:form.get('seed'),resolution:form.get('resolution')});
        if(reject) throw Error('provider unreachable before acceptance');
        return Response.json({job_id:form.get('request_id')});
      }
      return new Response('',{status:404});
    };
    const job=await trellis.startTrellisJob(p.id,Buffer.from('original reference'),'ref.png',{trellis:{seed:42,resolution:'512'}});
    clearInterval(global.__stlhubJobWatcher);global.__stlhubJobWatcher=undefined;
    q.failJob(job.id,'Submission not found after polling grace');
    await require('../.test-build/lib/meshCollection').collectTerminalMeshJobs();
    assert.equal(db.prepare('SELECT mesh_retry_safe FROM jobs WHERE id=?').get(job.id).mesh_retry_safe,0);
    assert.equal(db.prepare('SELECT mesh_acked FROM jobs WHERE id=?').get(job.id).mesh_acked,0);
    reject=false;
    const response=await retry.POST(new Request('http://local/retry',{method:'POST',headers:{'X-Laminarauth-Identity':owner,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'}}),{params:Promise.resolve({id:job.id})});
    checked(response, 202);
    assert.equal(q.getJob(job.id).status,'queued');
    assert.equal(submissions.length,2);assert.deepEqual(submissions[0],submissions[1]);
    assert.equal(db.prepare('SELECT mesh_submission_json FROM jobs WHERE id=?').get(job.id).mesh_submission_json,null);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE project_id=?').get(p.id).n,1);
  } finally {global.fetch=originalFetch;clearInterval(global.__stlhubJobWatcher);global.__stlhubJobWatcher=undefined;}
});
