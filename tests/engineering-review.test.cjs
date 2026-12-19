const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), Module = require('node:module');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-review-tests-'));
process.env.STORAGE_ROOT = root;
const build = path.resolve(__dirname, '../.test-build'), resolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...args) { return resolve.call(this, id.startsWith('@/') ? path.join(build, id.slice(2)) : id, ...args); };
const { measureStl, parseReview, REVIEW_MODEL, REVIEW_PRICE_CAPS } = require('../.test-build/lib/engineeringReview');
const { db } = require('../.test-build/lib/db');
const q = require('../.test-build/lib/queries'), queue = require('../.test-build/lib/buildTasks');
const catalogue = require('../.test-build/lib/modelCatalogue');
const router = require('../.test-build/lib/openrouter');
const tasks = require('../.test-build/lib/engineeringReviewTask');
const owner = 'review@example.com';
const headers = { 'X-Laminarauth-Identity': owner, 'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main' };
const request = body => new Request('http://local', { method: 'POST', headers, body: JSON.stringify(body) });
const stop = () => { clearInterval(global.__stlhubBuildWorker); global.__stlhubBuildWorker = undefined; };
const ascii = Buffer.from('solid test\nfacet normal 0 0 1\nouter loop\nvertex -1 0 0\nvertex 2 0 0\nvertex 0 3 1\nendloop\nendfacet\nendsolid test');
const findings = { summary: 'Open triangular surface.', findings: [{ severity: 'concern', evidence: 'visual', detail: 'No enclosing surface visible.' }], unknowns: ['Strength has not been tested.'], nextChecks: ['Inspect topology.'] };
after(() => { stop(); db.close(); Module._resolveFilename = resolve; fs.rmSync(root, { recursive: true, force: true }); });

test('measures ASCII and binary STL and rejects corrupt or nonfinite geometry', () => {
  const facts = measureStl(ascii);
  assert.equal(facts.triangles, 1); assert.deepEqual(facts.dimensions, [3,3,1]);
  const binary = Buffer.alloc(134); binary.writeUInt32LE(1,80);
  [-1,0,0,2,0,0,0,3,1].forEach((v,i) => binary.writeFloatLE(v,96+i*4));
  assert.deepEqual(measureStl(binary).dimensions, facts.dimensions);
  assert.throws(() => measureStl(binary.subarray(0,100)));
  binary.writeFloatLE(Infinity,96); assert.throws(() => measureStl(binary));
  assert.throws(() => measureStl(Buffer.from('solid\nendsolid')));
});

test('validates report shape and prevents model supplied provenance from overriding measurements', () => {
  assert.deepEqual(parseReview(JSON.stringify({...findings, facts: {watertight:true}, model:'fake'})), findings);
  assert.throws(() => parseReview('{}'));
  assert.throws(() => parseReview(JSON.stringify({...findings, findings:[{severity:'pass',evidence:'measured',detail:'Certified'}]})));
  assert.throws(() => parseReview(JSON.stringify({...findings, summary:'x'.repeat(4001)})));
});

test('review queue checks ownership, binds selected version and snapshots brief; duplicates share a task', async () => {
  const p = q.createProject(owner,'Review','qwen','Original brief');
  const g = q.addGeneration(p.id,'',true,false,null);
  const other = q.createProject('someone@example.com','Other','qwen','Private');
  const foreign = q.addGeneration(other.id,'',true,false,null);
  assert.equal((await queue.enqueueBuildRequest(request({generationId:foreign.id}),p.id,'review')).status,404);
  assert.equal((await queue.enqueueBuildRequest(request({generationId:g.id}),other.id,'review')).status,404);
  const a = await queue.enqueueBuildRequest(request({generationId:g.id,brief:'spoof'}),p.id,'review'); stop();
  const first = (await a.json()).task;
  const b = await queue.enqueueBuildRequest(request({generationId:g.id}),p.id,'review'); stop();
  assert.equal((await b.json()).task.id, first.id);
  q.setProjectBrief(p.id,'Changed later');
  q.addGeneration(p.id,'',true,false,null);
  const saved = JSON.parse(db.prepare('SELECT body FROM build_tasks WHERE id = ?').get(first.id).body);
  assert.deepEqual(saved,{generationId:g.id,brief:'Original brief'});
  const original = tasks.executeReview;
  tasks.executeReview = async req => { assert.deepEqual(await req.json(),saved); return Response.json({reviewedGenerationId:g.id}); };
  await queue.runBuildTask(); tasks.executeReview = original;
  const done = queue.listBuildTasks(p.id)[0];
  assert.equal(done.status,'done'); assert.equal(JSON.parse(done.result).generation,undefined);
});

test('unavailable or overpriced review model fails without fallback or changing the model', async () => {
  const p = q.createProject(owner,'Review','qwen','A cube'), g = q.addGeneration(p.id,'original',true,false,null);
  const get = catalogue.getModelCatalogue;
  catalogue.getModelCatalogue = async () => ({models:[{id:REVIEW_MODEL,vision:true,parameters:['response_format'],prices:{...REVIEW_PRICE_CAPS,completion:REVIEW_PRICE_CAPS.completion+1}}]});
  const original = router.callOpenRouter; router.callOpenRouter = async () => { throw new Error('must not call provider'); };
  await assert.rejects(tasks.executeReview(request({generationId:g.id}),{params:Promise.resolve({id:p.id})}), /price cap/);
  assert.equal(q.getGeneration(g.id).engineering_review,null);
  assert.equal(q.getGeneration(g.id).scad_code,'original');
  catalogue.getModelCatalogue = get; router.callOpenRouter = original;
});

test('review saves only on selected version, includes four views, preserves bytes, and retains prior review on failure', async () => {
  const renderer = path.join(root,'renderer');
  fs.writeFileSync(renderer,'#!/bin/sh\nprintf png > "$2"\n',{mode:0o755});
  process.env.OPENSCAD_BIN = renderer;
  const p = q.createProject(owner,'Review','qwen','A cube'), g = q.addGeneration(p.id,'original',true,false,null);
  const newer = q.addGeneration(p.id,'newer',true,false,null);
  const filename = path.join(root,'stl',g.id+'.stl'); fs.writeFileSync(filename,ascii);
  const get = catalogue.getModelCatalogue, call = router.callOpenRouter;
  catalogue.getModelCatalogue = async () => ({models:[{id:REVIEW_MODEL,vision:true,parameters:['response_format'],maxOutput:65536,prices:REVIEW_PRICE_CAPS}]});
  router.callOpenRouter = async (messages,model,caps,format,limit) => {
    assert.equal(model.id, REVIEW_MODEL); assert.deepEqual(caps, REVIEW_PRICE_CAPS);
    assert.equal(limit,32768); assert.equal(format.type,'json_schema');
    assert.equal(messages[1].content.filter(p=>p.type==='image_url').length,4);
    assert.equal(JSON.parse(messages[1].content[0].text).brief,'Snapshot brief');
    return {text:JSON.stringify(findings),responseModelId:REVIEW_MODEL,diagnostics:{promptTokens:100,completionTokens:20}};
  };
  const run = () => tasks.executeReview(request({generationId:g.id,brief:'Snapshot brief'}),{params:Promise.resolve({id:p.id})});
  assert.equal((await run()).status,200);
  const saved=q.getGeneration(g.id).engineering_review;
  assert.equal(JSON.parse(saved).generationId,g.id);
  assert.equal(q.getGeneration(newer.id).engineering_review,null);
  assert.deepEqual(fs.readFileSync(filename),ascii);
  router.callOpenRouter = async () => ({text:'{}'});
  await assert.rejects(run());
  assert.equal(q.getGeneration(g.id).engineering_review,saved);
  assert.deepEqual(fs.readFileSync(filename),ascii);
  router.callOpenRouter = async () => {
    fs.writeFileSync(filename,Buffer.from(ascii.toString().replace('vertex 2','vertex 4')));
    return {text:JSON.stringify(findings),responseModelId:REVIEW_MODEL,diagnostics:{}};
  };
  await assert.rejects(run(),/changed during review/);
  assert.equal(q.getGeneration(g.id).engineering_review,saved);
  router.callOpenRouter = async () => {
    db.prepare('DELETE FROM generations WHERE id = ?').run(g.id);
    return {text:JSON.stringify(findings),responseModelId:REVIEW_MODEL,diagnostics:{}};
  };
  assert.equal((await run()).status,404);
  assert.equal(q.getGeneration(g.id),undefined);
  catalogue.getModelCatalogue=get; router.callOpenRouter=call;
  delete process.env.OPENSCAD_BIN;
});


test('Carbon policy matches current catalogue pricing and never falls back to Argon', async () => {
  assert.equal(REVIEW_MODEL, 'google/gemini-4-carbon');
  assert.deepEqual(REVIEW_PRICE_CAPS, {prompt:4,completion:20,image:0.000004,request:0});
  const p=q.createProject(owner,'Unavailable review','qwen','Cube'), g=q.addGeneration(p.id,'source',true,false,null);
  const get=catalogue.getModelCatalogue, call=router.callOpenRouter;
  let called=false;
  try {
    catalogue.getModelCatalogue=async()=>({models:[{id:'google/gemini-4-argon',vision:true,parameters:['response_format'],prices:REVIEW_PRICE_CAPS}]});
    router.callOpenRouter=async()=>{called=true;throw new Error('Unexpected call');};
    await assert.rejects(tasks.executeReview(request({generationId:g.id}),{params:Promise.resolve({id:p.id})}), /Gemini 4 Carbon.*unavailable/);
    assert.equal(called,false);
    assert.equal(q.getGeneration(g.id).engineering_review,null);
  } finally {catalogue.getModelCatalogue=get;router.callOpenRouter=call;}
});


test('saved Argon review keeps its identity under the Carbon review action', () => {
  const React=require('react');
  const {renderToStaticMarkup}=require('react-dom/server');
  const Component=require('../.test-build/components/EngineeringReview').default;
  const report={...findings,reviewedAt:1,model:'google/gemini-4-argon',generationId:'legacy',brief:'Old brief',views:[],diagnostics:{},facts:{triangles:1,dimensions:[1,2,3],units:'mm',sha256:'old-hash'}};
  const text=renderToStaticMarkup(React.createElement(Component,{projectId:'project',generation:{id:'legacy',has_stl:1,engineering_review:JSON.stringify(report)},busy:false,onQueued:()=>{}})).replace(/<[^>]*>/g,'');
  assert.match(text,/Engineering review · Gemini 4 Carbon/);
  assert.match(text,/Saved review · google\/gemini-4-argon/);
});
