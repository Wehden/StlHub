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
    assert.equal((await retry.POST(req('other@example.com'),context)).status,404);
    assert.equal(db.prepare('SELECT total_changes() AS n').get().n,before);
    global.fetch=async()=>Response.json({job_id:'remote-fixture',status:'running',retry_safe:false});
    assert.equal((await retry.POST(req(owner),context)).status,409);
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
    global.fetch=async(url)=>{
      if(String(url).endsWith('/activity')) return Response.json({active:0,uncollected:0,recovery_held:false,withdrawal_version:1});
      if(String(url).endsWith('/ack')) { acknowledgements.push(String(url)); return Response.json({ok:true}); }
      return Response.json({job_id:String(url).split('/').pop(),status:'error',retry_safe:true});
    };
    const response=await route.GET(new Request('http://local',{headers:{authorization:'Bearer '+'a'.repeat(40)}}));
    assert.equal(response.status,200);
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
      return Response.json({job_id:String(url).split('/').pop(),status:'error',retry_safe:true});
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
      return Response.json({...remote,job_id:j.id});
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
    assert.equal((await retry.POST(req(),context)).status,409);
    db.prepare('UPDATE jobs SET mesh_retry_safe=1 WHERE id=?').run(j.id);
    global.fetch=async()=>new Response('',{status:503});
    assert.equal((await retry.POST(req(),context)).status,409);
    global.fetch=async()=>new Response('',{status:404});
    assert.equal((await retry.POST(req(),context)).status,202);stop();
    assert.ok(fs.existsSync(require('../.test-build/lib/storage').referencePath(j.id)));
  } finally {global.fetch=originalFetch;stop();}
});

test('idle watcher collects failed jobs without waiting for a deployment',async()=>{
  const p=q.createProject('karl@wehden.com','idle collection','qwen','owl'), j=q.createJob(p.id,'trellis');
  q.updateJob(j.id,{status:'error',remote_job_id:j.id});
  const originalFetch=global.fetch;
  try {
    global.fetch=async url=>Response.json({job_id:String(url).split('/').pop(),status:'error',retry_safe:true,ok:true});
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
        return Response.json({job_id:j.id,status:'done',report:null});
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
    assert.equal(response.status,202);
    assert.equal(q.getJob(job.id).status,'queued');
    assert.equal(submissions.length,2);assert.deepEqual(submissions[0],submissions[1]);
    assert.equal(db.prepare('SELECT mesh_submission_json FROM jobs WHERE id=?').get(job.id).mesh_submission_json,null);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE project_id=?').get(p.id).n,1);
  } finally {global.fetch=originalFetch;clearInterval(global.__stlhubJobWatcher);global.__stlhubJobWatcher=undefined;}
});

test('only a matching first-call export rejection is definitive, no stopped proof on replay', async () => {
  const trellis = require('../.test-build/lib/trellisJob');
  const p = q.createProject('owner@example.invalid', 'surface export', 'auto');
  const original = global.fetch;
  const submitted = [];
  let match = true;
  try {
    const polled = [];
    global.fetch = async (url, init) => {
      if (!init?.body) {
        polled.push(String(url).split('/').pop());
        return new Response('', {status:404});
      }
      const key = init.body.get('request_id');
      submitted.push(key);
      return Response.json({detail: {code:'export_unavailable_before_admission', request_id:match ? key : 'different'}}, {status:503});
    };
    const rejected = await trellis.startTrellisJob(p.id, Buffer.from('ref'), 'ref.png');
    assert.equal(rejected.status, 'error');
    assert.match(rejected.error, /could not confirm support/);
    match = false;
    const lost = await trellis.startTrellisJob(p.id, Buffer.from('ref'), 'ref.png');
    assert.equal(lost.stage, 'confirming reconstruction submission');
    q.failJob(lost.id, 'receipt unavailable');
    match = true;
    const replay = await trellis.retryPendingSubmission(q.getJob(lost.id));
    assert.equal(replay.stage, 'confirming reconstruction submission');
    assert.deepEqual(submitted, [rejected.id, lost.id, lost.id]);
    const collect = require('../.test-build/lib/meshCollection').collectTerminalMeshJobs;
    q.failJob(lost.id, 'replay still uncertain');
    await collect();
    await collect();
    assert.equal(polled.filter(id => id === rejected.id).length, 0);
    assert.equal(polled.filter(id => id === lost.id).length, 2);
    for (const job of [rejected, lost]) {
      const row = db.prepare('SELECT mesh_retry_safe, mesh_acked, mesh_submission_json FROM jobs WHERE id=?').get(job.id);
      assert.equal(row.mesh_retry_safe, 0);
      assert.equal(row.mesh_acked, 0);
      assert.ok(row.mesh_submission_json);
    }
    const retry = await trellis.retryPendingSubmission(rejected);
    assert.equal(submitted.at(-1), rejected.id);
    assert.equal(retry.stage, 'confirming reconstruction submission');
    q.failJob(rejected.id, 'explicit retry unconfirmed');
    await collect();
    assert.equal(polled.filter(id => id === rejected.id).length, 1);
  } finally {
    global.fetch = original;
    clearInterval(global.__stlhubJobWatcher);
    global.__stlhubJobWatcher = undefined;
  }
});

test('export mode stays out of chat for both legacy and surface exports', () => {
  const { describeOutcome } = require('../.test-build/lib/trellisJob');
  const report = { watertight: true, bodies_in: 1, bodies_out: 1, faces_in: 12, faces_out: 12,
    volume_drift_pct: null, rungs: [], refused: null };
  assert.doesNotMatch(describeOutcome(report), /surface-v1/);
  assert.equal(describeOutcome({...report, export_mode: 'surface-v1'}), describeOutcome(report));
});

for (const [pollStatus, retry] of [[404, false], [503, false], [503, true], [200, true]]) {
  test(`delayed GET ${pollStatus} cannot overwrite ${retry ? 'same-ID retry' : 'first refusal'}`, async () => {
    const trellis = require('../.test-build/lib/trellisJob');
    const { collectTerminalMeshJobs, NOT_ADMITTED_STAGE } = require('../.test-build/lib/meshCollection');
    const project = q.createProject('owner@example.invalid', 'delayed poll', 'auto');
    const originalFetch = global.fetch, originalTimer = global.setInterval, now = Date.now;
    const admission = Promise.withResolvers(), poll = Promise.withResolvers(), started = Promise.withResolvers();
    let runTick, id, gets = 0;
    try {
      const clock = now();
      Date.now = () => clock; // A retry can start in the same millisecond.
      global.setInterval = callback => { runTick = callback; return {}; };
      trellis.ensureWatcher();
      global.setInterval = originalTimer;
      global.fetch = async (url, init) => {
        if (init?.method === 'POST') {
          if (id) return Response.json({job_id:id});
          id = init.body.get('request_id');
          return admission.promise;
        }
        if (String(url).endsWith('/jobs/' + id) && ++gets === 1) {
          started.resolve();
          return poll.promise;
        }
        return new Response('', {status:404});
      };
      const result = trellis.startTrellisJob(project.id, Buffer.from('ref'), 'ref.png');
      const completed = runTick();
      await started.promise;
      admission.resolve(Response.json({detail:{code:'export_unavailable_before_admission', request_id:id}}, {status:503}));
      const rejected = await result;
      assert.equal(rejected.stage, NOT_ADMITTED_STAGE);
      if (retry) await trellis.retryPendingSubmission(rejected);
      const before = q.getJob(id);
      poll.resolve(Response.json({job_id:id, status:'running', progress:0.4}, {status:pollStatus}));
      await completed;
      assert.deepEqual(q.getJob(id), before);
      await collectTerminalMeshJobs();
      await collectTerminalMeshJobs();
      assert.equal(gets, 1);
    } finally {
      global.setInterval = originalTimer;
      global.fetch = originalFetch;
      Date.now = now;
      global.__stlhubJobWatcher = undefined;
      if (id) db.prepare('DELETE FROM jobs WHERE id=?').run(id);
    }
  });
}

for (const kind of ['accepted', 'lost', 'refused']) {
  test('late POST ' + kind + ' cannot reopen a completed deterministic job', async () => {
    const app = require('../.test-build/lib/trellisJob');
    const storage = require('../.test-build/lib/storage');
    const renderer = require('../.test-build/lib/openscad'), enrich = require('../.test-build/lib/enrich');
    const render = renderer.renderStlThumbnail, background = enrich.enrichInBackground;
    const p = q.createProject('owner@example.invalid', 'Delayed admission');
    const response = Promise.withResolvers(), original = global.fetch;
    let id, downloads=0, acknowledgements=0;
    const bytes = Buffer.alloc(134);
    bytes.writeUInt32LE(1,80);
    bytes.writeFloatLE(60,112);
    try {
      renderer.renderStlThumbnail = async () => false;
      enrich.enrichInBackground = () => {};
      global.fetch = async (url, init) => {
        if (String(url).endsWith('/jobs')) {
          id = init.body.get('request_id');
          return response.promise;
        }
        if (String(url).endsWith('/stl')) { downloads++; return new Response(bytes); }
        if (String(url).endsWith('/original')) return new Response('',{status:404});
        if (String(url).endsWith('/ack')) { acknowledgements++; return Response.json({ok:true}); }
        throw Error('unexpected request');
      };
      const admission = app.startTrellisJob(p.id,Buffer.from('ref'),'ref.png');
      const job = q.getJob(id);
      const remote = {job_id:id,status:'done',report:null};
      await app.completeRemoteJob(job,remote);
      const saved = q.getJob(id);
      assert.equal(saved.status,'done');
      const download = fs.readFileSync(storage.stlPath(id));
      if (kind === 'lost') response.reject(Error('Lost POST response'));
      else if (kind === 'refused') response.resolve(Response.json({
        detail:{request_id:id,code:'export_unavailable_before_admission'},
      },{status:503}));
      else response.resolve(Response.json({job_id:id}));
      assert.deepEqual(await admission,saved);
      assert.deepEqual(q.getJob(id),saved);
      assert.deepEqual(fs.readFileSync(storage.stlPath(id)),download);
      assert.equal(acknowledgements,1);
      assert.equal(downloads,1);
    } finally {
      renderer.renderStlThumbnail = render;
      enrich.enrichInBackground = background;
      global.fetch = original;
      clearInterval(global.__stlhubJobWatcher); global.__stlhubJobWatcher=undefined;
      q.deleteProject(p.id);
    }
  });
}

test('only matching mesh receipts can confirm admission, completion or stopped execution', async () => {
  const app = require('../.test-build/lib/trellisJob');
  const retry = require('../.test-build/app/api/jobs/[id]/retry/route');
  const mesh = require('../.test-build/lib/mesh');
  const collect = require('../.test-build/lib/meshCollection').collectTerminalMeshJobs;
  const owner='test@example.invalid', p=q.createProject(owner,'wrong response');
  const original = global.fetch;
  let posts=0;
  try {
    global.fetch = async (_url,init) => {
      if(init?.method==='POST') posts++;
      return Response.json({job_id:'other', status:'error', retry_safe:true});
    };
    const job=await app.startTrellisJob(p.id,Buffer.from('ref'),'ref.png');
    assert.equal(job.stage,'confirming reconstruction submission');
    assert.equal(job.remote_job_id,job.id);
    const retained=q.getJob(job.id).mesh_submission_json;
    assert.ok(retained);
    q.failJob(job.id,'unconfirmed');
    await assert.rejects(collect(),/confirm/);
    assert.equal(q.getJob(job.id).mesh_retry_safe,0);
    assert.equal(q.getJob(job.id).mesh_acked,0);
    const req = new Request('http://local/retry',{method:'POST',headers:{
      'X-Laminarauth-Identity':owner,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'
    }});
    const answer=await retry.POST(req,{params:Promise.resolve({id:job.id})});
    assert.equal(answer.status,409);
    assert.equal(posts,1);
    await app.retryPendingSubmission(q.getJob(job.id));
    assert.equal(posts,2);
    assert.equal(q.getJob(job.id).mesh_submission_json,retained);
    for (const status of ['queued','done','running','error']) {
      global.fetch = async () => Response.json({job_id:'other',status});
      await assert.rejects(mesh.getRemoteJob(job.id),/confirm/);
      global.fetch = async () => Response.json({status});
      await assert.rejects(mesh.getRemoteJob(job.id),/confirm/);
    }
  } finally {
    global.fetch=original;
    clearInterval(global.__stlhubJobWatcher);global.__stlhubJobWatcher=undefined;
    q.deleteProject(p.id);
  }
});
