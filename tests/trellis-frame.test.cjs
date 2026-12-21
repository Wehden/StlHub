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
const {rawDigest, printFrame, toPrintFrame} = require('../.test-build/lib/trellisFrame');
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
  mesh.abandonRemoteJob=async()=>({ok:true});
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
  renderer.renderStlThumbnail=async id=>{assert.deepEqual(file(id),toPrintFrame(triangle()));return false;};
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
  await assert.rejects(trellis.completeRemoteJob(j,remote(j)),/503/);
  assert.equal(acks,0);
  assert.equal(q.getGeneration(j.id),undefined);
  assert.equal(fs.existsSync(storage.stlPath(j.id)),false);
  mesh.fetchOriginalMesh=async()=>null;
  await trellis.completeRemoteJob(j,remote(j));
  assert.equal(acks,1);
  assert.equal(q.getGeneration(j.id).original_sha256,null);
  assert.deepEqual(file(j.id),toPrintFrame(triangle()));
});

test('deletion before commit removes unlinked output and archive',async()=>{
  const {p,j}=await start();
  renderer.renderStlThumbnail=async id=>{
    await deleteProjectCompletely(p.id);
    fs.writeFileSync(storage.thumbnailPath(id),'late thumbnail');
    return true;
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
    report:{can_save:true,material_change:false,max_displacement_mm:1,operation,strength:'medium'},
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
  const child=await edits.saveMeshPreview(p.id,view.id,false);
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
  for(const invalid of [{source_stl:triangle(30).toString('base64')},{stl:'bad'},{report:{...output().report,operation:'orient'}}]){
    mesh.operateMesh=async()=>({...output(),...invalid});
    await assert.rejects(invoke());
  }
  assert.deepEqual(file(j.id),toPrintFrame(triangle()));
});
