const {test,after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), Module = require('node:module');
const { createHash } = require('node:crypto');
const build = path.resolve(__dirname, '../.test-build');
const resolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...rest) { return resolve.call(this, id.startsWith('@/') ? path.join(build,id.slice(2)) : id,...rest); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-example-'));
process.env.STORAGE_ROOT = dir;
delete process.env.STL_LOCAL_LAYER_PILOT;
const {db} = require('../.test-build/lib/db');
const release = require('../.test-build/lib/releaseControl');
const q = require('../.test-build/lib/queries');
const {stlPath} = require('../.test-build/lib/storage');
const {readLayerPaths,layerConfig,layerProfile} = require('../.test-build/lib/layerPaths');
const {POST} = require('../.test-build/app/api/files/[id]/layers/route');
const original = global.fetch;
after(()=>{global.fetch=original;db.close();Module._resolveFilename=resolve;fs.rmSync(dir,{recursive:true,force:true});});

const input=Buffer.alloc(134);
input.writeUInt32LE(1,80);
const digest=createHash('sha256').update(input).digest('hex');
const sample=Buffer.from('010001c800900190019001230002c800900190019001','hex');
function result(change={},body=sample){
  const header=Buffer.from(JSON.stringify({profile:layerProfile,config:layerConfig,sha256:digest,
    sampled:20,ambiguous:0,issues:[{layer:3,x:12,y:14}],...change}));
  const size=Buffer.alloc(4); size.writeUInt32LE(header.length);
  return Buffer.concat([size,header,body]);
}

test('example paths preserve empty physical layers and distinguish roles',()=>{
  const {view,offsets,highest,summary}=readLayerPaths(result(),digest);
  assert.equal(highest,35);
  assert.equal(offsets[1],0); assert.equal(offsets[2],11);
  assert.equal(offsets[3],offsets[4]); assert.equal(offsets[35],11); assert.equal(offsets[36],22);
  assert.equal(view.getUint8(offsets[35]+2),2);
  assert.equal(summary.issues[0].layer,3);
});
test('reject stale, malformed or out-of-budget example data',()=>{
  for(const bad of [{profile:'other'},{config:''},{sha256:'0'.repeat(64)},{sampled:21},{ambiguous:21},
     {issues:[{layer:0,x:1,y:3}]},{issues:[{layer:1,x:-1,y:3}]}])
    assert.throws(()=>readLayerPaths(result(bad),digest));
  for(const data of [Buffer.alloc(0),sample.subarray(0,15),Buffer.concat([sample,sample]),
    Buffer.alloc(11),Buffer.alloc(11,255),Buffer.concat(Array(50001).fill(sample.subarray(0,11)))])
    assert.throws(()=>readLayerPaths(result({},data),digest));
});

test('pilot requires opt-in, trusted ownership, exact version and admission, never saves edits', async()=>{
  const owner='fixture@example.invalid';
  const project=q.createProject(owner,'test');
  const gen=q.addGeneration(project.id,'',true,false,null,undefined,'imported','imported-stl');
  fs.writeFileSync(stlPath(gen.id),input);
  const request=(who=owner,hash=digest)=>POST(new Request('http://local',{method:'POST',headers:{
    'X-Laminarauth-Identity':who,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main',
    'X-STL-SHA256':hash}}),{params:Promise.resolve({id:gen.id})});
  let calls=0, mutate=false, stale=false;
  global.fetch=async(url,init)=>{
    calls++;
    assert.equal(url,'http://127.0.0.1:3461/slice');
    assert.deepEqual(Buffer.from(init.body),input);
    assert.equal(init.headers.Authorization,'Bearer '+'x'.repeat(32));
    assert.equal(release.releaseActivity().admissions,1);
    assert.equal((await request()).status,429);
    if(mutate)fs.writeFileSync(stlPath(gen.id),Buffer.alloc(134,2));
    const data=result(stale?{sha256:'a'.repeat(64)}:{});
    return new Response(data,{headers:{'content-length':String(data.length)}});
  };
  assert.equal((await request()).status,404);
  process.env.STL_LOCAL_LAYER_PILOT='1';
  assert.equal((await request()).status,404);
  process.env.STL_LAYER_TOKEN='x'.repeat(32);
  assert.equal((await request('')).status,401);
  assert.equal((await request('other@example.invalid')).status,404);
  assert.equal((await request(owner,'bad')).status,400);
  assert.equal((await request(owner,'0'.repeat(64))).status,409);
  release.setReleaseDrain('pilot',true);
  assert.equal((await request()).status,503);
  release.setReleaseDrain('pilot',false);
  assert.equal(calls,0);
  const ok=await request();
  assert.equal(ok.status,200); assert.match(ok.headers.get('cache-control'),/private, no-store/);
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()),result());
  stale=true; assert.equal((await request()).status,503);
  stale=false; mutate=true; assert.equal((await request()).status,409);
  assert.equal(release.releaseActivity().admissions,0);
  assert.equal(q.getGenerations(project.id).length,1);
});

test('a missing final path stays selectable but a hint cannot invent a new height',()=>{
  const {checkedGrid}=require('../.test-build/lib/layerPaths');
  const near={layer:5,x:128,y:128};
  const read=(issues,sampled=5)=>readLayerPaths(result({issues,sampled},sample.subarray(0,11)),digest);
  assert.equal(checkedGrid(read([near]),10,10,1),5);
  assert.throws(()=>read([near,near]));
  assert.throws(()=>checkedGrid(read([near],20),10,10,1));
  assert.throws(()=>checkedGrid(read([near],20),10,10,20));
  assert.equal(checkedGrid(read([{...near,layer:3}],20),10,10,20),100);
  assert.throws(()=>checkedGrid(read([{...near,layer:6}]),10,10,1));
  assert.throws(()=>checkedGrid(read([{...near,x:134}]),10,10,1));
  assert.throws(()=>checkedGrid(readLayerPaths(result(),digest),10,10,1));
});
