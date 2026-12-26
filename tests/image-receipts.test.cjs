const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), Module = require('node:module');
const build = path.resolve(__dirname, '../.test-build');
const resolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...args) { return resolve.call(this, id.startsWith('@/') ? path.join(build, id.slice(2)) : id, ...args); };
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-receipts-'));
process.env.STORAGE_ROOT = directory;
global.fetch = async () => { throw new Error('Unexpected network call'); };
const { db } = require('../.test-build/lib/db');
const q = require('../.test-build/lib/queries');
const queue = require('../.test-build/lib/buildTasks');
const generate = require('../.test-build/lib/generateTask');
const owner = 'karl@wehden.com';
const context = id => ({ params: Promise.resolve({ id }) });
const headers = email => ({ 'X-Laminarauth-Identity': email, 'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main' });
const request = (body, email = owner) => new Request('http://local', { method: 'POST', headers: headers(email), body: JSON.stringify(body) });
const project = () => q.createProject(owner, 'Queue fixture', 'qwen', 'A cube');
const stop = () => { clearInterval(global.__stlhubBuildWorker); global.__stlhubBuildWorker = undefined; };
after(() => { stop(); db.close(); Module._resolveFilename = resolve; fs.rmSync(directory, { recursive: true, force: true }); });


function imageOrder(p, key, previous='none', change={}, email=owner) {
  const req=request({ method:'generated-image', message:'A birdhouse', model:'auto', ...change },email);
  req.headers.set('Idempotency-Key',key);
  req.headers.set('X-STL-Previous-Task',previous);
  return queue.enqueueBuildRequest(req,p.id,'generate').finally(stop);
}
async function lookup(p,key,email=owner) {
  const route=require('../.test-build/app/api/projects/[id]/tasks/route');
  const res=await route.GET(new Request('http://local/tasks?requestId='+key,{headers:headers(email)}),context(p.id));
  stop(); return res;
}

test('paid receipt survives simultaneous submission, worker completion, restart and history eviction',async()=>{
  const p=project(), key=crypto.randomUUID();
  const submit=()=>imageOrder(p,key);
  const [a,b]=await Promise.all([submit(),submit()]);
  const first=(await a.json()).task;
  assert.equal(first.id,(await b.json()).task.id);
  for(const field of ['body','retry_key','request_fingerprint']) assert.equal(first[field],undefined);
  assert.equal((await imageOrder(p,crypto.randomUUID())).status,409);
  assert.equal((await imageOrder(p,crypto.randomUUID(),first.id)).status,409);
  let calls=0;
  generate.executeGenerate=async()=>{calls++;return Response.json({referenceSet:{id:'matched'}})};
  await queue.runBuildTask();
  assert.equal(calls,1);
  assert.equal(db.prepare('SELECT body FROM build_tasks WHERE id=?').get(first.id).body,'');
  const done=(await (await submit()).json()).task;
  assert.equal(done.status,'done');
  assert.equal(done.id,first.id);
  for(const change of [{message:'A rack'},{message:'A birdhouse '},{model:'qwen'},{draftTaskId:'draft'}])
    assert.equal((await imageOrder(p,key,'none',change)).status,409);
  assert.equal((await imageOrder(p,key,first.id)).status,409);
  assert.equal((await imageOrder(p,crypto.randomUUID())).status,409);
  const next=(await (await imageOrder(p,crypto.randomUUID(),first.id)).json()).task;
  assert.notEqual(next.id,first.id);
  await queue.runBuildTask();
  assert.equal(calls,2);
  const more=db.prepare("INSERT INTO build_tasks(id,project_id,kind,status,body,created_at,updated_at) VALUES (?,?,'chat','done','',?,?)");
  for(let i=0;i<23;i++)more.run(crypto.randomUUID(),p.id,Date.now()+i,Date.now()+i);
  const read=await lookup(p,key);
  assert.match(read.headers.get('cache-control'),/no-store/);
  const data=await read.json();
  assert.equal(data.tasks.length,20);
  assert.equal(data.tasks.some(t=>t.id===first.id),false);
  assert.deepEqual(data.receipt,done);
  assert.doesNotMatch(JSON.stringify(data),/request_fingerprint|retry_key|A birdhouse/);
  const child=require('node:child_process').spawnSync(process.execPath,['-e',`
    const queue=require(${JSON.stringify(path.join(build,'lib/buildTasks'))});
    const req=new Request('http://local',{method:'POST',headers:${JSON.stringify({...headers(owner),'Idempotency-Key':key,'X-STL-Previous-Task':'none'})},
      body:JSON.stringify({method:'generated-image',model:'auto',message:'A birdhouse'})});
    queue.enqueueBuildRequest(req,${JSON.stringify(p.id)},'generate').then(async r=>{
      const task=(await r.json()).task;
      require('node:assert/strict').equal(task.id,${JSON.stringify(first.id)});
      clearInterval(global.__stlhubBuildWorker);
    });
  `],{encoding:'utf8',timeout:10000});
  assert.equal(child.status,0,child.stderr);
  assert.equal(db.prepare("SELECT count(*) n FROM build_tasks WHERE project_id=? AND kind='generate'").get(p.id).n,2);
});

test('paid receipt is project and owner scoped and never changes candidate admission',async()=>{
  const p=project(), other=project(), key=crypto.randomUUID();
  assert.equal((await imageOrder(p,'retry:'+key)).status,400);
  assert.equal((await lookup(p,'x')).status,400);
  assert.equal((await imageOrder(p,key,'none',{},'else@example.com')).status,404);
  assert.equal((await imageOrder(p,key)).status,202);
  assert.equal((await lookup(p,key,'else@example.com')).status,404);
  assert.equal((await (await lookup(other,key)).json()).receipt,null);
  assert.equal((await imageOrder(other,key)).status,202);
  const a=(await (await lookup(p,key)).json()).receipt, b=(await (await lookup(other,key)).json()).receipt;
  assert.notEqual(a.id,b.id);
  db.prepare("UPDATE build_tasks SET status='running',updated_at=1 WHERE id=?").run(a.id);
  queue.expireBuildTasks();
  const expired=(await (await imageOrder(p,key)).json()).task;
  assert.equal(expired.status,'error');
  assert.equal(expired.id,a.id);
  assert.equal((await imageOrder(p,crypto.randomUUID(),a.id,{candidateId:'not-a-candidate'})).status,404);
  q.deleteProject(p.id);
  q.deleteProject(other.id);
});

test('paid draft accepts exact replay even after approval consumes the draft',async()=>{
  const p=project(), key=crypto.randomUUID(), prev=crypto.randomUUID();
  db.prepare("INSERT INTO build_tasks(id,project_id,kind,status,body,result,created_at,updated_at) VALUES (?,?,'chat','done','',?,1,2)")
    .run(prev,p.id,JSON.stringify({ proposedBrief:'A birdhouse' }));
  const submit=()=>imageOrder(p,key,prev,{draftTaskId:prev});
  const first=(await (await submit()).json()).task;
  db.prepare("UPDATE build_tasks SET status='done',body='' WHERE id=?").run(first.id);
  assert.equal((await (await submit()).json()).task.id,first.id);
  assert.equal((await imageOrder(p,crypto.randomUUID(),first.id,{draftTaskId:prev})).status,409);
});

test('draft superseded by a saved version cannot be reissued even without a newer task',async()=>{
  const p=project(), key=crypto.randomUUID(), prev=crypto.randomUUID();
  db.prepare("INSERT INTO build_tasks(id,project_id,kind,status,body,result,created_at,updated_at) VALUES (?,?,'chat','done','',?,1,2)")
    .run(prev,p.id,JSON.stringify({ proposedBrief:'A birdhouse' }));
  q.addGeneration(p.id,'',true,false,null);
  const result=await imageOrder(p,key,prev,{draftTaskId:prev});
  assert.equal(result.status,409);
  assert.equal((await result.json()).superseded,true);
  assert.equal((await (await lookup(p,key)).json()).receipt,null);
});
