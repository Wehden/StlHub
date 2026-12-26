const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const Module = require('node:module');
const build = path.resolve(__dirname, '../.test-build');
const resolve = Module._resolveFilename;
Module._resolveFilename = function(name, ...args) {
  return resolve.call(this, name.startsWith('@/') ? path.join(build, name.slice(2)) : name, ...args);
};
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stl-frame-'));
process.env.STORAGE_ROOT = root;
delete process.env.STL_TRELLIS_LEGACY_AXES;
const {db} = require('../.test-build/lib/db');
const {InvalidFrame,rawDigest, printFrame, toPrintFrame} = require('../.test-build/lib/trellisFrame');
const q = require('../.test-build/lib/queries');
const storage = require('../.test-build/lib/storage');
const mesh = require('../.test-build/lib/mesh');
const renderer = require('../.test-build/lib/openscad');
const edits = require('../.test-build/lib/meshOperations');
const {deleteProjectCompletely} = require('../.test-build/lib/projectDeletion');
const trellis = require('../.test-build/lib/trellisJob');
const download = require('../.test-build/app/api/files/[id]/stl/route');
const projects = require('../.test-build/app/api/projects/[id]/route');
const originalFetch = global.fetch;
global.fetch = async () => { throw Error('No network'); };
require('../.test-build/lib/design').modelAvailability = async () => [];
require('../.test-build/lib/enrich').enrichInBackground = () => {};
require('../.test-build/lib/previewRecovery').recoverMissingPreview = () => {};
const owner = 'frame@example.invalid';
const request = new Request('http://local', {headers: {
  'X-Laminarauth-Identity': owner, 'X-Laminarauth-Identity-Kind': 'email',
  'X-Laminarauth-Route': 'stlhub-main',
}});
const ctx = id => ({params: Promise.resolve({id})});
const raw = Buffer.from('fixture GLB');
const file = (id) => fs.readFileSync(storage.stlPath(id));
const remote = j => ({job_id:j.id, status:'done', report:null});
function stop() {
  clearInterval(global.__stlhubJobWatcher);
  global.__stlhubJobWatcher = undefined;
}
after(() => {
  stop();
  db.close();
  Module._resolveFilename = resolve;
  global.fetch = originalFetch;
  fs.rmSync(root,{force:true,recursive:true});
});

function triangle(top=55) {
  const b = Buffer.alloc(134);
  b.write('solid fixture');
  b.writeUInt32LE(1,80);
  [0,-0,1, 1,-5,3, -2,top,-8, 6,9,1].forEach((value,i) => b.writeFloatLE(value,84+4*i));
  b.writeUInt16LE(0x1234,132);
  return b;
}
test('right-handed rotation preserves all binary fields and signed zero exactly', () => {
  const source = triangle(), copy = Buffer.from(source);
  let turned = toPrintFrame(source,true);
  assert.deepEqual(Array.from({length:12},(_,i)=>turned.readFloatLE(84+4*i)),
    [0,-1,-0, 1,-3,-5, -2,8,55, 6,-1,9]);
  assert.deepEqual(turned.subarray(0,84),source.subarray(0,84));
  assert.equal(turned.readUInt16LE(132),0x1234);
  for(let i=0;i<3;i++) turned=toPrintFrame(turned);
  assert.deepEqual(turned,source);
  assert.deepEqual(source,copy);
  assert.throws(()=>toPrintFrame(triangle(10)),/size/);
  assert.throws(()=>toPrintFrame(triangle(50),true),/scale/);
  for(const b of [Buffer.alloc(0),Buffer.alloc(84),Buffer.from('solid test\nendsolid'),source.subarray(0,133),Buffer.concat([source,Buffer.alloc(1)])])
    assert.throws(()=>toPrintFrame(b));
  for(const pos of [84,96,128]) {
    const bad = triangle();
    bad.writeFloatLE(pos===96 ? Infinity : NaN,pos);
    assert.throws(()=>toPrintFrame(bad));
  }
});

test('content length limits reject large service payloads before decoding',async()=>{
  global.fetch = async () => new Response('small',{headers:{'content-length':String(500*1024*1024)}});
  await assert.rejects(mesh.fetchJobStl('test',true),/size limit/);
  await assert.rejects(mesh.fetchOriginalMesh('test',true),/size limit/);
  await assert.rejects(mesh.operateMesh(Buffer.from('a'),'a.stl','smooth','light'),/size limit/);
  global.fetch = async () => { throw Error('No network'); };
});

async function start(source='generated') {
  const p=q.createProject(owner,'Test');
  mesh.submitTrellisJob = async (_image, _name, _options,id) => ({job_id:id});
  mesh.fetchJobStl=async()=>triangle();
  mesh.fetchOriginalMesh=async()=>raw;
  mesh.acknowledgeRemoteJob=async()=>({ok:true});
  mesh.meshActivity=async()=>({active:0,uncollected:0,recovery_held:false,withdrawal_version:1});
  mesh.abandonRemoteJob=async()=>({ok:true,withdrawal_version:1});
  mesh.withdrawRemoteJob=async()=>{};
  renderer.renderStlThumbnail=async()=>false;
  const j=await trellis.startTrellisJob(p.id,Buffer.from('image'),'img.png',{referenceSource:source});
  stop();
  return {p,j};
}

for(const source of ['generated','upload']) test(source+' pins the convention through late collection and rollback', async()=>{
  const {p,j}=await start(source);
  assert.equal(j.requested_frame,printFrame);
  q.failJob(j.id,'Temporary timeout');
  process.env.STL_TRELLIS_LEGACY_AXES='1';
  let acks=0;
  mesh.acknowledgeRemoteJob=async()=>{
    assert.equal(q.getGeneration(j.id).stl_frame,printFrame);
    acks++;
  };
  renderer.renderStlThumbnail=async (_id,stage)=>{assert.deepEqual(fs.readFileSync(path.join(stage,"model.stl")),toPrintFrame(triangle()));return false;};
  try {
    const stale = {...j,requested_frame:null};
    await trellis.completeRemoteJob(stale,remote(j));
    await trellis.completeRemoteJob(stale,remote(j));
    assert.equal(acks,1);
    const g=q.getGeneration(j.id);
    assert.equal(g.raw_available,0);
    assert.equal(g.original_sha256,rawDigest(raw));
    assert.deepEqual(fs.readFileSync(storage.originalPath(j.id)),raw);
    const recovered=await (await projects.GET(request,ctx(p.id))).json();
    assert.equal(recovered.generations[0].raw_available,1);
    assert.equal(recovered.generations[0].original_sha256,undefined);
    assert.equal(recovered.generations.length,1);
    assert.deepEqual(Buffer.from(await (await download.GET(request,ctx(j.id))).arrayBuffer()),toPrintFrame(triangle()));
    await deleteProjectCompletely(p.id);
    assert.equal(fs.existsSync(storage.originalPath(j.id)),false);
    assert.equal(fs.existsSync(storage.stlPath(j.id)),false);
  } finally {delete process.env.STL_TRELLIS_LEGACY_AXES;}
});

test('unconverted jobs keep their frame and archive semantics',async()=>{
  process.env.STL_TRELLIS_LEGACY_AXES='1';
  const {j}=await start();
  delete process.env.STL_TRELLIS_LEGACY_AXES;
  await trellis.completeRemoteJob(j,remote(j));
  assert.equal(q.getGeneration(j.id).stl_frame,null);
  assert.equal(q.getGeneration(j.id).raw_available,1);
  assert.deepEqual(file(j.id),triangle());
});

test('bad identity, malformed mesh, transient and terminal missing original',async()=>{
  const {j}=await start();
  let acks=0;
  mesh.acknowledgeRemoteJob=async()=>{acks++};
  await assert.rejects(trellis.completeRemoteJob(j,{...remote(j),job_id:'other'}));
  mesh.fetchJobStl=async()=>Buffer.alloc(135);
  await trellis.completeRemoteJob(j,remote(j));
  assert.equal(q.getJob(j.id).stage,'Check the saved result');
  mesh.fetchJobStl=async()=>triangle();
  mesh.fetchOriginalMesh=async()=>{throw Error('503')};
  await assert.rejects(trellis.completeRemoteJob(j,remote(j),true),/503/);
  assert.equal(q.getJob(j.id).stage,'Check the saved result');
  assert.equal(acks,0);
  assert.equal(q.getGeneration(j.id),undefined);
  assert.equal(fs.existsSync(storage.stlPath(j.id)),false);
  mesh.fetchOriginalMesh=async()=>null;
  await trellis.completeRemoteJob(j,remote(j),true);
  assert.equal(acks,1);
  assert.equal(q.getGeneration(j.id).original_sha256,null);
  assert.deepEqual(file(j.id),toPrintFrame(triangle()));
});

test('deletion before commit removes unlinked output and archive',async()=>{
  const {p,j}=await start();
  renderer.renderStlThumbnail=async (_id,stage)=>{
    fs.writeFileSync(path.join(stage,"preview.png"),'thumbnail');
    await deleteProjectCompletely(p.id);
    assert.equal(fs.existsSync(stage),false);
    return false;
  };
  await trellis.completeRemoteJob(j,remote(j));
  for(const pathFor of [storage.stlPath,storage.originalPath,storage.thumbnailPath])
    assert.equal(fs.existsSync(pathFor(j.id)),false);
});

for(const operation of ['repair','smooth']) test(operation+' from original rotates both results once, then saves unchanged',async()=>{
  const {p,j}=await start();
  await trellis.completeRemoteJob(j,remote(j));
  const edited=triangle(54), changed=toPrintFrame(edited);
  let calls=0;
  const invoke=(op=operation)=>edits.previewMeshOperation(p.id,owner,j.id,op,'medium',true);
  const output=()=>({
    stl:edited.toString('base64'),source_stl:triangle().toString('base64'),
    report:{watertight:true,quality:{singular_vertices:0,degenerate_faces:0},can_save:true,material_change:false,max_displacement_mm:1,operation,strength:'medium'},
  });
  mesh.operateMesh=async (bytes,name)=>{
    calls++;
    assert.deepEqual(bytes,raw);
    assert.equal(name,'original.glb');
    return output();
  };
  await assert.rejects(invoke('orient'));
  await assert.rejects(invoke('solidify'));
  await assert.rejects(edits.previewMeshOperation(p.id,'other',j.id,operation,'medium',true));
  fs.writeFileSync(storage.originalPath(j.id),'corrupt');
  await assert.rejects(invoke(),/changed/);
  fs.writeFileSync(storage.originalPath(j.id),raw);
  assert.equal(calls,0);
  const view=await invoke();
  assert.deepEqual(edits.previewBytes(p.id,view.id,true),toPrintFrame(triangle()));
  assert.deepEqual(edits.previewBytes(p.id,view.id),changed);
  const child=await edits.saveMeshPreview(p.id,view.id,false,owner);
  assert.equal(child.raw_available,0);
  assert.deepEqual(file(child.id),changed);
  mesh.operateMesh=async(bytes,name)=>{
    assert.deepEqual(bytes,changed);
    assert.equal(name,'version.stl');
    return {...output(),stl:changed.toString('base64')};
  };
  const next=await edits.previewMeshOperation(p.id,owner,child.id,operation,'medium');
  assert.deepEqual(edits.previewBytes(p.id,next.id),changed);
  await assert.rejects(edits.previewMeshOperation(p.id,owner,child.id,operation,'medium',true));
  if(operation==='smooth'){
    for (const maximum of [0, -1, null, NaN]) {
      mesh.operateMesh=async()=>({...output(),report:{...output().report,max_displacement_mm:maximum}});
      await assert.rejects(invoke(),/Smoothing/);
    }
  }
  for(const invalid of [{stl:output().stl+'!'},{stl:triangle(6).toString('base64')},{source_stl:triangle(30).toString('base64')},{stl:'bad'},{report:{...output().report,operation:'orient'}}]){
    mesh.operateMesh=async()=>({...output(),...invalid});
    await assert.rejects(invoke());
  }
  assert.deepEqual(file(j.id),toPrintFrame(triangle()));
});

test('a held result survives restart, drain and transient retry without resubmission', async()=>{
  const {p,j}=await start();
  const retry=require('../.test-build/app/api/jobs/[id]/retry/route');
  const control=require('../.test-build/app/api/internal/release/route');
  const {setReleaseDrain}=require('../.test-build/lib/releaseControl');
  const {COLLECTION_HELD}=require('../.test-build/lib/types');
  const previous = {...mesh};
  let downloads=0, acks=0, submits=0, polls=0;
  process.env.RELEASE_CONTROL_TOKEN='x'.repeat(40);
  const probe=new Request('http://local',{headers:{authorization:'Bearer '+process.env.RELEASE_CONTROL_TOKEN}});
  const status=async()=> (await control.GET(probe)).json();
  try {
    mesh.submitTrellisJob=async()=>{submits++;throw Error('No new build')};
    mesh.meshActivity=async()=>({active:0,uncollected:0,recovery_held:false,withdrawal_version:1});
    mesh.getRemoteJob=async id=>{polls++;assert.equal(id,j.id);return remote(j)};
    mesh.acknowledgeRemoteJob=async id=>{acks++;assert.equal(id,j.id)};
    mesh.fetchJobStl=async()=>{downloads++;throw new InvalidFrame('oversize')};
    await trellis.completeRemoteJob(j,remote(j));
    assert.equal(q.getJob(j.id).stage,COLLECTION_HELD);
    setReleaseDrain('recheck',true);
    const check = require('node:child_process').spawnSync(process.execPath,['-e',`
      const assert=require('node:assert/strict');
      const lib=${JSON.stringify(path.join(build,'lib')+'/')};
      const q=require(lib+'queries');
      const mesh=require(lib+'mesh');
      mesh.getRemoteJob=()=>{throw Error('unexpected poll')};
      const j=q.getJob(${JSON.stringify(j.id)});
      assert.equal(j.stage,require(lib+'types').COLLECTION_HELD);
      assert.equal(j.mesh_acked,0);
      require(lib+'meshCollection').collectTerminalMeshJobs().catch(e=>{console.error(e);process.exitCode=1});
    `],{encoding:'utf8',timeout:10000});
    assert.equal(check.status,0,check.stderr);
    for(let i=0;i<3;i++) {
      const s=await status();
      assert.equal(s.held,1);
      assert.equal(s.ready,false);
    }
    assert.equal((await retry.POST(request,ctx(j.id))).status,503);
    setReleaseDrain('recheck',false);
    await trellis.completeRemoteJob(j,remote(j));
    assert.deepEqual([downloads,polls,acks,submits],[1,0,0,0]);
    const other = new Request(request);
    other.headers.set('X-Laminarauth-Identity','other@example.invalid');
    assert.equal((await retry.POST(other,ctx(j.id))).status,404);
    mesh.fetchJobStl=async()=>{downloads++;throw Error('503')};
    assert.equal((await retry.POST(request,ctx(j.id))).status,409);
    assert.equal((await status()).held,1);
    assert.deepEqual([downloads,polls,acks,submits],[2,1,0,0]);
    mesh.fetchJobStl=async()=>{downloads++;return triangle()};
    mesh.fetchOriginalMesh=async()=>{throw new InvalidFrame('oversize')};
    assert.equal((await retry.POST(request,ctx(j.id))).status,200);
    assert.deepEqual(file(j.id),toPrintFrame(triangle()));
    assert.equal(q.getGeneration(j.id).original_sha256,null);
    assert.match(JSON.stringify(q.getMessages(p.id)),/too large to keep/);
    setReleaseDrain('recheck',true);
    const clear=await status();
    assert.equal(clear.held,0);
    assert.equal(clear.ready,true);
    assert.deepEqual([downloads,polls,acks,submits],[3,2,1,0]);
  } finally {
    setReleaseDrain('recheck',false);
    Object.assign(mesh,previous);
    delete process.env.RELEASE_CONTROL_TOKEN;
  }
});

test('overlapping collectors publish one matching set of files',async()=>{
  const {j}=await start();
  const first = Promise.withResolvers(), release = Promise.withResolvers();
  let acks=0;
  mesh.acknowledgeRemoteJob=async()=>{acks++};
  renderer.renderStlThumbnail=async (_id,stage)=>{
    fs.writeFileSync(path.join(stage,"preview.png"),'first');
    first.resolve();
    await release.promise;
    return true;
  };
  const slow=trellis.completeRemoteJob(j,remote(j));
  await first.promise;
  const second=Buffer.from('second GLB');
  mesh.fetchJobStl=async()=>triangle(53);
  mesh.fetchOriginalMesh=async()=>second;
  renderer.renderStlThumbnail=async (_id,stage)=>{
    fs.writeFileSync(path.join(stage,"preview.png"),'second');
    return true;
  };
  try { await trellis.completeRemoteJob(j,remote(j)); }
  finally { release.resolve(); }
  await slow;
  assert.equal(acks,1);
  assert.deepEqual(file(j.id),toPrintFrame(triangle(53)));
  assert.deepEqual(fs.readFileSync(storage.originalPath(j.id)),second);
  assert.equal(q.getGeneration(j.id).original_sha256,rawDigest(second));
  assert.equal(fs.readFileSync(storage.thumbnailPath(j.id),'utf8'),'second');
  assert.equal(fs.existsSync(storage.collectionDirectory(j.id)),false);
});

test('a collector finishing during project cleanup leaves no published files',async t=>{
  const {j,p}=await start();
  const old=q.addGeneration(p.id,'',true,false,null);
  fs.writeFileSync(storage.stlPath(old.id),'prior STL');
  const started=Promise.withResolvers(), resume=Promise.withResolvers();
  renderer.renderStlThumbnail=async (_id,stage)=>{
    fs.writeFileSync(path.join(stage,'preview.png'),'preview');
    started.resolve();
    await resume.promise;
    return true;
  };
  const collecting=trellis.completeRemoteJob(j,remote(j));
  await started.promise;
  let interrupted=false;
  t.mock.method(mesh,'abandonRemoteJob',async id=>{
    assert.equal(id,j.remote_job_id);
    interrupted=true;
    resume.resolve();
    await collecting;
    assert.equal(q.getJob(j.id).generation_id,j.id);
    assert.deepEqual(file(j.id),toPrintFrame(triangle()));
    return {ok:true};
  });
  await deleteProjectCompletely(p.id);
  assert.ok(interrupted);
  assert.equal(q.getJob(j.id),undefined);
  assert.equal(q.getProject(p.id),undefined);
  for(const pathFor of [storage.stlPath,storage.originalPath,storage.thumbnailPath,storage.referencePath,storage.collectionDirectory])
    for(const id of [old.id,j.id]) assert.equal(fs.existsSync(pathFor(id)),false,pathFor(id));
});

for(const action of ['delete','collect']) test(action+' removes only its own interrupted staging after a hard exit',async()=>{
  const {j,p}=await start();
  const parent=storage.collectionDirectory(j.id);
  const other=storage.collectionDirectory(j.id+'-other');
  fs.mkdirSync(other,{recursive:true});
  const crashed=require('node:child_process').spawnSync(process.execPath,['-e',`
    const lib=${JSON.stringify(path.join(build,'lib')+'/')};
    const q=require(lib+'queries'), mesh=require(lib+'mesh'),fs=require('node:fs'),path=require('node:path');
    const j=q.getJob(${JSON.stringify(j.id)});
    mesh.fetchJobStl=async()=>Buffer.from(${JSON.stringify(triangle().toString('base64'))},'base64');
    mesh.fetchOriginalMesh=async()=>Buffer.from('uncommitted');
    require(lib+'openscad').renderStlThumbnail=async (_id,stage)=>{
      fs.writeFileSync(path.join(stage,'preview.png'),'incomplete');
      process.exit(41);
    };
    require(lib+'trellisJob').completeRemoteJob(j,{job_id:j.id,status:'done',report:null});
  `],{encoding:'utf8',timeout:10000});
  assert.equal(crashed.status,41,crashed.stderr);
  const stage=path.join(parent,fs.readdirSync(parent)[0]);
  assert.deepEqual(fs.readdirSync(stage).sort(),['model.stl','original.glb','preview.png']);
  assert.equal(q.getGeneration(j.id),undefined);
  if(action==='delete') await deleteProjectCompletely(p.id);
  else {
    await trellis.completeRemoteJob(j,remote(j));
    assert.deepEqual(file(j.id),toPrintFrame(triangle()));
    assert.deepEqual(fs.readFileSync(storage.originalPath(j.id)),raw);
  }
  assert.equal(fs.existsSync(parent),false);
  assert.ok(fs.existsSync(other));
});

test('a new reconstruction during abandonment preserves every saved file for retry',async t=>{
  const {j,p}=await start();
  const old=q.addGeneration(p.id,'',true,true,null);
  const paths=[storage.scadPath,storage.stlPath,storage.thumbnailPath,storage.previewPath,storage.originalPath]
    .map(file=>file(old.id));
  for(const file of paths) fs.mkdirSync(path.dirname(file),{recursive:true});
  for(const file of paths) fs.writeFileSync(file,'original '+file);
  let next;
  t.mock.method(mesh,'abandonRemoteJob',async id=>{
    if(id===j.id && !next){
      next=await trellis.startTrellisJob(p.id,Buffer.from('second'),'img.png');
      stop();
    }
    return {ok:true};
  });
  await assert.rejects(deleteProjectCompletely(p.id),/reconstruction started/i);
  assert.ok(q.getProject(p.id));
  assert.ok(q.getGeneration(old.id));
  for(const file of paths) assert.equal(fs.readFileSync(file,'utf8'),'original '+file);
  assert.equal(fs.readFileSync(storage.referencePath(j.id),'utf8'),'image');
  assert.equal(fs.readFileSync(storage.referencePath(next.id),'utf8'),'second');
  await deleteProjectCompletely(p.id);
  assert.equal(q.getProject(p.id),undefined);
  for(const file of [...paths,storage.referencePath(j.id),storage.referencePath(next.id)])
    assert.equal(fs.existsSync(file),false);
});

test('retry of the same job during abandonment also leaves the saved project intact',async t=>{
  const {j,p}=await start();
  const old=q.addGeneration(p.id,'',true,false,null);
  fs.writeFileSync(storage.stlPath(old.id),'prior STL');
  db.prepare("UPDATE jobs SET status='error',mesh_submission_json=? WHERE id=?")
    .run(JSON.stringify({filename:'img.png',options:{}}),j.id);
  let replay;
  t.mock.method(mesh,'abandonRemoteJob',async id=>{
    if(!replay){
      replay=await trellis.retryPendingSubmission(q.getJob(id));
      stop();
      assert.equal(replay.remote_job_id,j.remote_job_id);
      assert.ok(replay.created_at>j.created_at);
    }
    return {ok:true};
  });
  await assert.rejects(deleteProjectCompletely(p.id),/reconstruction started/i);
  assert.equal(q.getJob(j.id).created_at,replay.created_at);
  assert.equal(fs.readFileSync(storage.stlPath(old.id),'utf8'),'prior STL');
  assert.equal(fs.readFileSync(storage.referencePath(j.id),'utf8'),'image');
  await deleteProjectCompletely(p.id);
  assert.equal(q.getProject(p.id),undefined);
});
