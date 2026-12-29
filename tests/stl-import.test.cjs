const {test,after}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),Module=require('node:module');
const build=path.resolve(__dirname,'../.test-build'),resolve=Module._resolveFilename;
Module._resolveFilename=function(id,...args){return resolve.call(this,id.startsWith('@/')?path.join(build,id.slice(2)):id,...args)};
const root=fs.mkdtempSync(path.join(os.tmpdir(),'stl-import-'));process.env.STORAGE_ROOT=root;
const {validateStl,readStlUpload,STL_IMPORT_LIMIT}=require('../.test-build/lib/stlImport');
const renderer=require('../.test-build/lib/openscad');
renderer.renderStlThumbnail=async()=>false;
const {POST}=require('../.test-build/app/api/projects/import/route');
const {db}=require('../.test-build/lib/db');
const q=require('../.test-build/lib/queries');
const {stlPath}=require('../.test-build/lib/storage');
const release=require('../.test-build/lib/releaseControl');
function checkImport(response, status) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control'), /private, no-store/);
  assert.equal(release.releaseActivity().admissions, 0);
}
function savedImports() {
  return {
    projects: db.prepare('SELECT * FROM projects ORDER BY id').all(),
    generations: db.prepare('SELECT * FROM generations ORDER BY id').all(),
    files: ['stl', 'thumbnails'].map(dir => fs.readdirSync(path.join(root, dir)).sort()
      .map(name => [name, fs.readFileSync(path.join(root, dir, name))])),
  };
}
const binary=Buffer.alloc(134);binary.write('solid binary header');binary.writeUInt32LE(1,80);binary.writeFloatLE(1,108);binary.writeFloatLE(1,124);
const ascii=Buffer.from('solid triangle\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid triangle');
const identity={'X-Laminarauth-Identity':'import@example.com','X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'};
function request(body=binary,headers=identity){return new Request('http://local/api/projects/import',{method:'POST',headers:{...headers,'X-STL-Filename':'existing.stl'},body});}
after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true})});
test('binary solid header and ASCII are accepted; malformed and non-finite inputs are rejected',()=>{
 assert.equal(validateStl(binary),1);assert.equal(validateStl(ascii),1);
 for(const bytes of [Buffer.alloc(0),binary.subarray(0,133),Buffer.from('not stl'),Buffer.concat([ascii,Buffer.from('\ngarbage')]),Buffer.from(ascii.toString().replace('vertex 1','vertex 1e999'))]) assert.throws(()=>validateStl(bytes));
 const nan=Buffer.from(binary);nan.writeFloatLE(NaN,96);assert.throws(()=>validateStl(nan));
});
test('import preserves bytes, creates private owned project, and labels provenance',async()=>{
 for(const bytes of [binary,ascii]){
  const response=await POST(request(bytes));checkImport(response, 201);
  const {project,generation}=await response.json();assert.equal(project.owner_identity,'import@example.com');
  assert.equal(generation.source,'imported');assert.equal(generation.method,'imported-stl');assert.equal(generation.scad_code,'');
  assert.deepEqual(fs.readFileSync(stlPath(generation.id)),bytes);
  assert.equal(q.getOwnedProject(project.id,'other@example.com'),undefined);
  assert.deepEqual(q.getOwnedProject(project.id, identity['X-Laminarauth-Identity']), project);
  assert.equal(q.getGeneration(generation.id).project_id, project.id);
 }
});
test('unauthenticated or invalid imports create no projects',async()=>{
 const count=()=>db.prepare('SELECT count(*) AS n FROM projects').get().n;
 const before=count(), snapshot=savedImports();
 checkImport(await POST(request(binary,{})), 401);
 checkImport(await POST(request(Buffer.from('invalid'))), 400);
 assert.equal(count(),before);
 assert.deepEqual(savedImports(), snapshot);
});
test('streaming limit works without Content-Length and cancels oversized bodies',async()=>{
 let cancelled=false;
 assert.equal(STL_IMPORT_LIMIT, 64 * 1024 * 1024);
 const stream=()=>new ReadableStream({start(controller){controller.enqueue(new Uint8Array(STL_IMPORT_LIMIT));controller.enqueue(new Uint8Array(1));},cancel(){cancelled=true;}});
 await assert.rejects(readStlUpload(new Request('http://local',{method:'POST',body:stream(),duplex:'half'})),/64 MiB/);assert.ok(cancelled);
 cancelled=false;
 const before=savedImports();
 const req=new Request('http://local/api/projects/import', {
   method:'POST', headers:{...identity,'X-STL-Filename':'large.stl'}, body:stream(), duplex:'half',
 });
 assert.equal(req.headers.has('content-length'), false);
 const response=await POST(req);
 checkImport(response, 400);
 assert.match((await response.json()).error, /64 MiB/);
 assert.ok(cancelled);
 assert.deepEqual(savedImports(), before);
});
test('release drain blocks import before reading or writing geometry',async()=>{
 const before=savedImports(), req=request();
 release.setReleaseDrain('import-test',true);
 try {
   const response=await POST(req);
   checkImport(response, 503);
   assert.equal(response.headers.get('retry-after'), '30');
   assert.equal(req.bodyUsed, false);
   assert.deepEqual(savedImports(), before);
 } finally {release.setReleaseDrain('import-test',false);}
});
test('database failure rolls back project and removes the newly written STL',async()=>{
 const before=fs.readdirSync(path.join(root,'stl')).sort();
 const projects=db.prepare('SELECT count(*) AS n FROM projects').get().n;
 db.exec("CREATE TRIGGER import_failure BEFORE INSERT ON generations BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END");
 try {await assert.rejects(POST(request()),/injected storage failure/);} finally {db.exec('DROP TRIGGER import_failure');}
 assert.equal(db.prepare('SELECT count(*) AS n FROM projects').get().n,projects);
 assert.deepEqual(fs.readdirSync(path.join(root,'stl')).sort(),before);
});
test('newline-heavy ASCII rejects within a bounded heap',()=>{
 const {spawnSync}=require('node:child_process');
 const script=`const {validateStl}=require(${JSON.stringify(path.join(build,'lib/stlImport.js'))}); const input=Buffer.concat([Buffer.from('solid x\\n'),Buffer.alloc(16*1024*1024,10),Buffer.from('endsolid x')]); try { validateStl(input); process.exit(2); } catch(e) { if (!/no triangles/.test(e.message)) throw e; }`;
 const result=spawnSync(process.execPath,['--max-old-space-size=96','-e',script],{encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stderr);
});
test('empty filename stems get an identifiable project name',async()=>{
 for(const filename of ['.stl','   .stl']){
  const req=request();req.headers.set('X-STL-Filename',encodeURIComponent(filename));
  const response=await POST(req);assert.equal(response.status,201);
  assert.equal((await response.json()).project.name,'Imported STL');
 }
});
test('malformed long ASCII numbers reject without blocking the server',()=>{
 const {spawnSync}=require('node:child_process');
 // Run outside the test process so a regression cannot hang the suite.
 const script=`const {validateStl}=require(${JSON.stringify(path.join(build,'lib/stlImport.js'))}); for(const token of ['9'.repeat(300000)+'x','1.'+'9'.repeat(300000)+'x','1e'+'9'.repeat(300000)+'x']) { const input=Buffer.from('solid x\\nfacet normal '+token+' 0 1\\nouter loop\\nvertex 0 0 0\\nvertex 1 0 0\\nvertex 0 1 0\\nendloop\\nendfacet\\nendsolid x'); try { validateStl(input); process.exit(2); } catch(e) { if (!/Invalid ASCII STL triangle/.test(e.message)) throw e; } }`;
 const result=spawnSync(process.execPath,['-e',script],{encoding:'utf8',timeout:2000});
 assert.equal(result.status,0,result.error?.message ?? result.stderr);
});
test('ASCII numeric grammar preserves decimals, signs and exponents',()=>{
 const bytes=Buffer.from('solid x\nfacet normal +0 -0 1.\nouter loop\nvertex .0 0e0 0\nvertex +1.0e+0 0 0\nvertex 0 .1E1 -0.0\nendloop\nendfacet\nendsolid x');
 assert.equal(validateStl(bytes),1);
});

test('import renders its own thumbnail without a health request',async()=>{
 let rendered;
 renderer.renderStlThumbnail=async id=>{rendered=id;assert.equal(q.getGeneration(id).source,'imported');return true;};
 try {
  const response=await POST(request());assert.equal(response.status,201);
  const {generation}=await response.json();assert.equal(rendered,generation.id);assert.equal(generation.has_thumbnail,1);
  assert.deepEqual(fs.readFileSync(stlPath(generation.id)),binary);
 } finally {renderer.renderStlThumbnail=async()=>false;}
});
test('thumbnail exception retains the saved import',async()=>{
 renderer.renderStlThumbnail=async()=>{throw new Error('renderer unavailable');};
 try {
  const response=await POST(request());assert.equal(response.status,201);
  const {generation}=await response.json();assert.equal(generation.has_thumbnail,0);
  assert.deepEqual(fs.readFileSync(stlPath(generation.id)),binary);
 } finally {renderer.renderStlThumbnail=async()=>false;}
});
test('deleting during rendering does not leave a stale PNG',async()=>{
 const {thumbnailPath}=require('../.test-build/lib/storage');let id;
 renderer.renderStlThumbnail=async value=>{
  id=value;q.deleteProject(q.getGeneration(id).project_id);
  fs.writeFileSync(thumbnailPath(id),'late png');return true;
 };
 try {
  assert.equal((await POST(request())).status,404);
  assert.equal(q.getGeneration(id),undefined);assert.equal(fs.existsSync(thumbnailPath(id)),false);
 } finally {renderer.renderStlThumbnail=async()=>false;}
});

test('project polling retries failed imports without health probes, respecting ownership, drain and backoff', async () => {
 const design=require('../.test-build/lib/design');
 design.modelAvailability=async()=>[];
 const {GET}=require('../.test-build/app/api/projects/[id]/route');
 const release=require('../.test-build/lib/releaseControl');
 const previous=renderer.renderStlThumbnail;
 const realNow=Date.now;
 let finish;
 const calls=[];
 renderer.renderStlThumbnail=async id=>{calls.push(id);return false;};
 const {project,generation}=await (await POST(request())).json();
 const poll=(headers=identity)=>GET(new Request('http://local/api/projects/'+project.id,{headers}),{params:Promise.resolve({id:project.id})});
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 try {
  assert.equal(calls.length,1);
  assert.equal((await poll({})).status,401);
  assert.equal((await poll({...identity,'X-Laminarauth-Identity':'other@example.com'})).status,404);
  assert.equal(calls.length,1);
  release.setReleaseDrain('poll-test',true);
  assert.equal((await poll()).status,200);await flush();assert.equal(calls.length,1);
  release.setReleaseDrain('poll-test',false);
  await poll();await flush();assert.equal(calls.length,2);
  await poll();await flush();assert.equal(calls.length,2);
  Date.now=()=>realNow()+11*60_000;
  renderer.renderStlThumbnail=id=>{calls.push(id);return new Promise(resolve=>{finish=resolve;});};
  await poll();await poll();assert.deepEqual(calls,[generation.id,generation.id,generation.id]);
  assert.equal(release.releaseActivity().admissions,1);
  finish(true);await flush();
  const result=await (await poll()).json();
  assert.equal(result.generations.find(g=>g.id===generation.id).has_thumbnail,1);
  assert.equal(release.releaseActivity().admissions,0);
  assert.deepEqual(fs.readFileSync(stlPath(generation.id)),binary);
 } finally {
  finish?.(true);await flush();Date.now=realNow;renderer.renderStlThumbnail=previous;
  release.setReleaseDrain('poll-test',false);
 }
});
