const {test,after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), Module = require('node:module');
const { createHash } = require('node:crypto');
const build = path.resolve(__dirname, '../.test-build');
const resolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...rest) { return resolve.call(this, id.startsWith('@/') ? path.join(build,id.slice(2)) : id,...rest); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-check-'));
process.env.STORAGE_ROOT = dir;
delete process.env.STL_LOCAL_LAYER_PILOT;
const {db} = require('../.test-build/lib/db');
const release = require('../.test-build/lib/releaseControl');
const q = require('../.test-build/lib/queries');
const {stlPath} = require('../.test-build/lib/storage');
const {readStlCheck} = require('../.test-build/lib/stlCheck');
const {POST} = require('../.test-build/app/api/files/[id]/check/route');
const original = global.fetch;
after(()=>{global.fetch=original;db.close();Module._resolveFilename=resolve;fs.rmSync(dir,{recursive:true,force:true});});

const owner = 'owner@example.invalid';
const digest = input => createHash('sha256').update(input).digest('hex');
const binary = Buffer.alloc(84 + 50 * 12);
binary.write('solid binary', 0);
binary.writeUInt32LE(12, 80);
const ascii = Buffer.from('solid A\nfacet normal 0 0 1 outer loop vertex 0 0 0 vertex 0 1 0 vertex 1 0 0 endloop endfacet\nendsolid A\n');
const screen = {samples:256, hits:256, screening_distance_mm:0.4, below_screening_distance:0, p05_mm:7, median_mm:8};
const quality = {
  status:'basic_topology_passed', surface_components:1, singular_vertices:0, degenerate_faces:0,
  boundary_edges:0, nonmanifold_edges:0, warnings:[], unchecked:['supports'], thin_region_screen:screen,
};
const model = {
  schema:1, flat:false, sha256:digest(binary), faces:12, watertight:true, winding_consistent:true, positive_volume:true, quality,
};
const sheet = {...model, flat:true, faces:1, sha256:digest(ascii), watertight:false, positive_volume:null,
  quality:{...quality,status:'needs_review',boundary_edges:3,singular_vertices:null,thin_region_screen:null,warnings:['Open']}};
function response(value, headers={}) {
  const json=JSON.stringify(value);
  return new Response(json,{headers:{'Content-Length':String(Buffer.byteLength(json)),...headers}});
}
function seed(input=binary) {
  const p=q.createProject(owner,'test');
  const gen=q.addGeneration(p.id,'',true,false,null,undefined,'imported','imported-stl');
  const file=stlPath(gen.id);
  fs.writeFileSync(file,input);
  const submit=(who=owner,hash=digest(input))=>POST(new Request('http://local',{method:'POST',headers:{
    'X-Laminarauth-Identity':who,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main',
    'X-STL-SHA256':hash}}),{params:Promise.resolve({id:gen.id})});
  return {p,gen,file,submit};
}

test('a conclusive result requires matching bytes, topology and complete wall measurements',()=>{
  assert.deepEqual(readStlCheck(model,digest(binary),12),model);
  for (const extra of [{rungs:{}},{rungs:[],refused:null},{operation:"repair",can_save:true}])
    assert.deepEqual(readStlCheck({...model,...extra},digest(binary),12),model);
  assert.deepEqual(readStlCheck(sheet,digest(ascii),1),sheet);
  for (const bad of [{schema:0},{sha256:'a'.repeat(64)},{faces:10},{watertight:false},{winding_consistent:false},
    {positive_volume:null},{positive_volume:false},{quality:null}])
    assert.throws(()=>readStlCheck({...model,...bad},digest(binary),12));
  for (const bad of [{surface_components:0},{surface_components:2},{degenerate_faces:1},{singular_vertices:undefined},
    {singular_vertices:1},{singular_vertices:null},{singular_vertices:false},{boundary_edges:1},
    {nonmanifold_edges:-1},{thin_region_screen:null},{warnings:'no'},{unchecked:[]},
    ...[{hits:257},{hits:100},{samples:0},{p05_mm:9},{p05_mm:NaN},{median_mm:null},
      {below_screening_distance:1},{below_screening_distance:257},{screening_distance_mm:0.5}]
      .map(change=>({thin_region_screen:{...screen,...change}}))])
    assert.throws(()=>readStlCheck({...model,quality:{...quality,...bad}},digest(binary),12));
  const partial={...model,quality:{...quality,status:'needs_review',singular_vertices:null,thin_region_screen:{...screen,hits:240}}};
  assert.deepEqual(readStlCheck(partial,digest(binary),12),partial);
});

test('explicit inspection is private, bounded and read-only for either STL encoding',async()=>{
  for(const [bytes,result] of [[binary,model],[ascii,sheet]]) {
    const {p,gen,file,submit}=seed(bytes);
    const before=q.getOwnedProject(p.id,owner);
    let calls=0;
    global.fetch=async (url,init)=>{
      calls++;
      assert.equal(release.releaseActivity().admissions,1);
      assert.equal((await submit()).status,429);
      assert.match(url,/\/operations$/);
      assert.equal(init.redirect,'error');
      assert.deepEqual([...init.body.keys()],['mesh','operation']);
      assert.equal(init.body.get('operation'),'inspect');
      assert.equal(init.body.get('mesh').name,'version.stl');
      assert.deepEqual(Buffer.from(await init.body.get('mesh').arrayBuffer()),bytes);
      return response(result);
    };
    assert.equal((await submit('')).status,401);
    assert.equal((await submit('other@example.invalid')).status,404);
    assert.equal((await submit(owner,'x')).status,400);
    assert.equal((await submit(owner,'0'.repeat(64))).status,409);
    release.setReleaseDrain('test',true);
    try {assert.equal((await submit()).status,503);}
    finally {release.setReleaseDrain('test',false);}
    assert.equal(calls,0);
    const checked=await submit();
    assert.equal(checked.status,200);
    assert.match(checked.headers.get('cache-control'),/private, no-store/);
    assert.deepEqual(await checked.json(),{generation:gen.id,result});
    assert.equal(calls,1);
    assert.deepEqual(fs.readFileSync(file),bytes);
    assert.deepEqual(q.getOwnedProject(p.id,owner),before);
    assert.deepEqual(q.getGenerations(p.id),[gen]);
    assert.equal(release.releaseActivity().admissions,0);
  }
});

test('a stale, failed or malformed inspection cannot publish a clean result',async()=>{
  const {p,file,submit}=seed();
  for (const reply of [
    ()=>new Response('',{status:400}), ()=>{throw new Error('timeout');},
    ()=>response({...model,sha256:'1'.repeat(64)}),()=>response({...model,faces:1}),
    ()=>response(model,{'Content-Length':'99999'}),()=>response(model,{'Content-Encoding':'gzip'}),
    ()=>response(model,{'Content-Length':'5'}),()=>response({...model,quality:{}}),
  ]){
    global.fetch=async()=>reply();
    assert.equal((await submit()).status,503);
    assert.equal(release.releaseActivity().admissions,0);
  }
  global.fetch=async()=>new Response('',{status:429});
  assert.equal((await submit()).status,429);
  global.fetch=async()=>{fs.writeFileSync(file,Buffer.alloc(binary.length,2));return response(model);};
  assert.equal((await submit()).status,409);
  fs.writeFileSync(file,binary);
  global.fetch=async()=>{q.deleteProject(p.id);return response(model);};
  assert.equal((await submit()).status,409);
  assert.equal(release.releaseActivity().admissions,0);
});

test('viewer uses the full ASCII import grammar without changing the downloaded bytes',()=>{
  const {viewerStl} = require('../.test-build/lib/stlAscii');
  const {validateStl} = require('../.test-build/lib/stlImport');
  const raw=Buffer.from('  SOLID vertex endsolid\r\nFACET NORMAL 0 0 1 OUTER LOOP VERTEX 0 0 0 VERTEX 1.47e1 0 0 VERTEX 0 2.5 0 ENDLOOP ENDFACET\nENDSOLID  ');
  const bytes=Uint8Array.from(raw).buffer;
  const output=viewerStl(bytes);
  assert.equal(validateStl(raw),1);
  assert.equal(validateStl(Buffer.from(output)),1);
  assert.deepEqual(Buffer.from(bytes),raw);
  const parsed=new DataView(output);
  assert.equal(parsed.getFloat32(108,true),Math.fround(14.7));
  assert.equal(parsed.getFloat32(124,true),2.5);
  const input=Uint8Array.from(binary).buffer;
  assert.equal(viewerStl(input),input);
  assert.throws(()=>viewerStl(Uint8Array.from(raw.subarray(0,101)).buffer));
});

test("only a checked single shell with widespread thin samples suggests thickening",()=>{
  const {suggestThickening}=require('../.test-build/lib/stlCheck');
  const measured={...screen,below_screening_distance:192,p05_mm:.12,median_mm:.14};
  const closed={...model,quality:{...quality,status:'needs_review',thin_region_screen:measured}};
  assert.equal(suggestThickening(readStlCheck(closed,closed.sha256,12)),true);
  const validate=values=>readStlCheck({...closed,quality:{...closed.quality,thin_region_screen:{...measured,...values}}},closed.sha256,12);
  assert.throws(()=>validate({median_mm:.4}));
  assert.throws(()=>validate({median_mm:4,p05_mm:2}));
  assert.throws(()=>validate({below_screening_distance:127,median_mm:.15}));
  assert.equal(suggestThickening(validate({below_screening_distance:128,median_mm:.28})),false);
  for(const check of [undefined,model,sheet,{...closed,flat:true},{...closed,positive_volume:false},
    {...closed,watertight:false},{...closed,winding_consistent:false},{...closed,schema:undefined}])
    assert.equal(suggestThickening(check),false);
  for(const patch of [{degenerate_faces:1},{singular_vertices:null},{singular_vertices:1},
    {surface_components:2},{boundary_edges:3},{nonmanifold_edges:1},{thin_region_screen:null}])
    assert.equal(suggestThickening({...closed,quality:{...closed.quality,...patch}}),false);
  for(const patch of [{below_screening_distance:191},{hits:255},{samples:32},{screening_distance_mm:.5}])
    assert.equal(suggestThickening({...closed,quality:{...closed.quality,thin_region_screen:{...measured,...patch}}}),false);
});

test('allow only bounded, distinct locations on the checked facets',()=>{
  const pair=[{face:0,faces:4},{face:11,faces:8}];
  const read=(samples,total=2)=>readStlCheck({...model,quality:{...quality,status:'needs_review',
    surface_components:total,surface_examples:samples}},model.sha256,12).quality.surface_examples;
  assert.equal(read(undefined),undefined);
  assert.deepEqual(read([{...pair[0],extra: true},pair[1]]),pair);
  assert.deepEqual(read([pair[0]],4),[pair[0]]);
  for(const samples of [null,{},[],[null],[pair[0],pair[0]],[{face:0,faces:12}],...[
    {face:12},{face:1.5},{face:-1},{faces:0},{faces:9},{faces:7},{faces:'8'}
  ].map(patch=>[pair[0],{...pair[1],...patch}])])assert.throws(()=>read(samples));
  assert.throws(()=>read(pair,3));
  assert.throws(()=>read([{face:1,faces:12}],1));
  assert.throws(()=>read([0,1,2,3].map(face=>({face,faces:3})),4));
});

test('an example marks the interior of a segment through its own source face',()=>{
  const {surfaceLocation} = require('../.test-build/lib/surfaceLocation');
  const coords=new Float32Array([
    0,0,0, 4,0,0, 0,2,0,     // Z is constant
    4,-2,2, 4,6,2, 4,-2,4,  // X is constant
    0,8,2, 0,8,6, 2,8,2,    // Y is constant
    1,1,2, 1,1+1e-8,2, 4,1,2,
    1,2,3, 4,5,6, 7,8,9,
    1,2,3, 4,5,6, 7,8,Infinity,
  ]);
  assert.deepEqual(surfaceLocation(coords,0),{axis:0,u:1,v:2,position:2,marker:[0.5,0],length:1});
  assert.deepEqual(surfaceLocation(coords,1),{axis:1,u:0,v:2,position:2,marker:[4,2.5],length:1});
  assert.deepEqual(surfaceLocation(coords,2),{axis:2,u:0,v:1,position:4,marker:[0.5,8],length:1});
  for(const i of [-1,0.1,3,4,5,6,Infinity])assert.equal(surfaceLocation(coords,i),null);
});
