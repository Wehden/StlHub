const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const build = path.resolve(__dirname, '../.test-build');
const resolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...args) {
  return resolve.call(this, id.startsWith('@/') ? path.join(build, id.slice(2)) : id, ...args);
};
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-routing-'));
process.env.STORAGE_ROOT = directory;
process.env.STL_HUB_KEY = 'test-only';
process.env.MESH_SERVICE_URL = 'http://mesh.invalid';
global.fetch = async () => { throw new Error('Network forbidden'); };
const q = require('../.test-build/lib/queries');
const { db } = require('../.test-build/lib/db');
const llm = require('../.test-build/lib/llm');
const imagegen = require('../.test-build/lib/imagegen');
const mesh = require('../.test-build/lib/mesh');
const trellis = require('../.test-build/lib/trellisJob');
const design = require('../.test-build/lib/design');
const vlm = require('../.test-build/lib/vlm');
let meshRoute = 'discussion';
llm.routeMeshChat = async () => meshRoute;
let verdict = 'organic', classifications = 0, drawings = 0, designs = 0, jobs = 0;
llm.classifyBriefShape = async () => { classifications++; if (verdict === 'outage') throw new Error('offline'); return { verdict }; };
imagegen.generateReferenceImage = async () => { drawings++; return { bytes: Buffer.from('image'), model: 'test/image' }; };
trellis.startTrellisJob = async () => { jobs++; return { id: 'job', status: 'queued' }; };
design.runDesign = async () => { designs++; return { attribution: {}, assistantText: '```openscad\ncube(10);\n```', scadCode: 'cube(10);' }; };
require('../.test-build/lib/openscad').renderScad = () => ({ stlOk: true, thumbnailOk: false, error: null });
const reading = { description: 'Sea donkey', primary_shapes: ['curved head'], features: ['fins'], approximate_proportions: 'no scale reference', printable_as_openscad: false };
vlm.describeReferenceImage = async () => ({ value: reading });
const route = name => ({ POST: require(`../.test-build/lib/${name}Task`)[`execute${name[0].toUpperCase()}${name.slice(1)}`] });
const owner = 'karl@wehden.com';
function req(body) {
  return new Request('http://local', { method: 'POST', headers: {
    'X-Laminarauth-Identity': owner, 'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main',
  }, body });
}
function project(brief = 'draw a soaring eagle with broad delta v wings about to land') {
  return q.createProject(owner, 'routing', 'qwen', brief);
}
const ctx = p => ({ params: Promise.resolve({ id: p.id }) });
after(() => { db.close(); Module._resolveFilename = resolve; fs.rmSync(directory, { recursive: true, force: true }); });

test('default and automatic organic builds use mesh, including ambiguity and classifier failure', async () => {
  for (const method of [undefined, 'auto']) {
    for (verdict of ['organic', 'unclear', 'outage']) {
      const before = designs;
      const p = project();
      const response = await route('generate').POST(req(JSON.stringify({ method })), ctx(p));
      assert.equal(response.status, 202);
      assert.equal((await response.json()).method, 'generated-image');
      assert.equal(designs, before);
    }
  }
});

test('automatic generation stays on the mesh pipeline; explicit SCAD is disabled', async () => {
  verdict = 'parametric';
  let response = await route('generate').POST(req(JSON.stringify({ method: 'auto' })), ctx(project('20 mm spacer with a 5 mm bore')));
  assert.equal(response.status, 202);
  assert.equal((await response.json()).method, 'generated-image');
  const before = classifications;
  response = await route('generate').POST(req(JSON.stringify({ method: 'generated-image' })), ctx(project()));
  assert.equal(response.status, 202, 'explicit mesh must never encounter a SCAD advisory');
  verdict = 'organic';
  const beforeDesigns = designs;
  response = await route('generate').POST(req(JSON.stringify({ method: 'parametric' })), ctx(project()));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /temporarily disabled/);
  assert.equal(classifications, before);
  assert.equal(designs, beforeDesigns);
});

test('mesh unavailability never falls back to SCAD', async () => {
  verdict = 'organic';
  const original = mesh.isMeshServiceConfigured;
  mesh.isMeshServiceConfigured = () => false;
  try {
    const before = designs;
    const response = await route('generate').POST(req('{}'), ctx(project()));
    assert.equal(response.status, 503);
    assert.equal(designs, before);
  } finally { mesh.isMeshServiceConfigured = original; }
});

test('organic uploads reconstruct; explicit SCAD is rejected', async () => {
  for (const mode of ['auto', 'trellis', 'openscad']) {
    const before = jobs, beforeDesigns = designs;
    const form = new FormData();
    form.set('image', new File(['pixels'], 'donkey.png', { type: 'image/png' }));
    form.set('mode', mode);
    const response = await route('image').POST(req(form), ctx(project('Sea donkey')));
    assert.equal(response.status, mode === 'openscad' ? 400 : 202);
    assert.equal(jobs - before, mode === 'openscad' ? 0 : 1);
    assert.equal(designs, beforeDesigns);
  }
});

test('smoothing a reconstructed mesh never replaces it with invented SCAD', async () => {
  const p = project('Sea donkey');
  const original = q.addGeneration(p.id, '', true, false, null, undefined, 'trellis', 'uploaded-image');
  const before = { designs, jobs, drawings };
  const response = await route('chat').POST(req(JSON.stringify({ message: 'can you smooth this out a bit? its very pixelated?' })), ctx(p));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).generation, null);
  assert.deepEqual({ designs, jobs, drawings }, { ...before, designs: before.designs + 1 });
  assert.equal(q.getLatestGeneration(p.id).id, original.id);
  assert.equal(q.getMessages(p.id).length, 2);
});

test('completed builds keep detailed measurements and quality findings in the model report', () => {
  const base = { watertight: true, bodies_in: 6, bodies_out: 1, faces_in: 189559, faces_out: 65624,
    volume_drift_pct: null, rungs: [{name: 'orient', result: 'applied'}], refused: null,
    quality: { warnings: ['Detailed wall warning'] } };
  assert.equal(trellis.describeOutcome(base), 'STL created.');
  assert.equal(trellis.describeOutcome(null), 'STL created.');
  const voxel = { name: 'voxel remesh', result: 'applied' };
  assert.equal(trellis.describeOutcome({...base, rungs: [voxel]}),
    'STL created. The voxel rebuild may have removed detail or closed gaps.');
  const incomplete = 'STL created. Automatic repair was incomplete. Check the model before printing.';
  assert.equal(trellis.describeOutcome({...base, watertight:false}), incomplete);
  assert.equal(trellis.describeOutcome({...base, refused:'specific repair failure'}), incomplete);
  assert.equal(trellis.describeOutcome({...base, rungs:[voxel], refused:'fragmented'}),
    incomplete + ' The voxel rebuild may have removed detail or closed gaps.');
});

test('mesh questions receive answers and saved context without generating geometry', async () => {
  const originalRun = design.runDesign;
  try {
    for (const message of ['what are its dimensions?', 'does it need supports?', 'would SCAD work better?']) {
      const p = project('Sea donkey');
      const generation = q.addGeneration(p.id, '', true, false, null, undefined, 'trellis', 'uploaded-image');
      design.runDesign = async (id, model, history, text, context) => {
        assert.equal(text, message);
        assert.equal(JSON.parse(context.meshInfo).brief, 'Sea donkey');
        assert.match(require('../.test-build/lib/designPrompt').systemPromptFor(context), /do not invent dimensions/);
        return { assistantText: 'Here is the information available for this mesh.', scadCode: null, attribution: {} };
      };
      const response = await route('chat').POST(req(JSON.stringify({ message })), ctx(p));
      const data = await response.json();
      assert.equal(response.status, 200);
      assert.equal(data.generation, null);
      assert.equal(data.assistantMessage.content, 'Here is the information available for this mesh.');
      assert.equal(q.getLatestGeneration(p.id).id, generation.id);
      assert.equal(q.getProject(p.id).brief, 'Sea donkey');
    }
  } finally { design.runDesign = originalRun; }
});

test('even a stale SCAD router result cannot create a parametric version', async () => {
  meshRoute = 'scad';
  try {
    const p = project('Sea donkey');
    q.addGeneration(p.id, '', true, false, null, undefined, 'trellis', 'uploaded-image');
    const response = await route('chat').POST(req(JSON.stringify({ message: 'Rebuild this in SCAD as a parametric approximation' })), ctx(p));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).generation, null);
  } finally { meshRoute = 'discussion'; }
});


test('router outage still allows mesh discussion without a procedural replacement', async () => {
  const original = llm.routeMeshChat;
  llm.routeMeshChat = async () => { throw new Error('offline'); };
  try {
    const p = project('Sea donkey');
    const generation = q.addGeneration(p.id, '', true, false, null, undefined, 'trellis', 'uploaded-image');
    const response = await route('chat').POST(req(JSON.stringify({ message: 'Does it need supports?' })), ctx(p));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).generation, null);
    assert.equal(q.getLatestGeneration(p.id).id, generation.id);
  } finally { llm.routeMeshChat = original; }
});

test('generation carries prior requirements, conversation and version feedback to image generation', async () => {
  const p=project('A Gothic trap');
  q.addMessage(p.id,'user','The doorway must be 75 mm wide.');
  q.addMessage(p.id,'assistant','An unapproved design proposal.');
  const g=q.addGeneration(p.id,'cube(75);',true,false,null);
  const oldDesign=design.runDesign,oldImage=imagegen.generateReferenceImage;
  const captured=[];
  design.runDesign=async(id,model,history,prompt,context)=>{captured.push({history,context});return {assistantText:'Done',scadCode:null,attribution:{}};};
  imagegen.generateReferenceImage=async(prompt,model,context,history)=>{captured.push({history,context});return {bytes:Buffer.from('image'),model:'test/image'};};
  try {
    await route('generate').POST(req(JSON.stringify({method:'auto'})),ctx(p));
    for(const item of captured) {
      assert.ok(item.history.some(m=>m.content.includes('75 mm')));
      assert.equal(item.context.projectBrief,'A Gothic trap');
      assert.equal(item.context.previousScad,'cube(75);');
    }
    assert.equal(captured.length,3);
    assert.equal(q.getLatestGeneration(p.id).id,g.id);
  } finally {design.runDesign=oldDesign;imagegen.generateReferenceImage=oldImage;}
});

test('precise-looking uploaded images do not silently switch to SCAD',async()=>{
  const before=designs;
  reading.printable_as_openscad=true;
  const form=new FormData();form.set('image',new File(['pixels'],'drawing.png',{type:'image/png'}));form.set('mode','auto');
  try {
    const response=await route('image').POST(req(form),ctx(project('A Gothic trap')));
    assert.equal(response.status,202);
    assert.equal((await response.json()).path,'trellis');
    assert.equal(designs,before);
  } finally {reading.printable_as_openscad=false;}
});


test('chat retry prepares a draft without paying and retains earlier requirements', async () => {
  const p = project('A Gothic trap');
  q.addMessage(p.id, 'user', 'The doorway must be 75 mm wide.');
  const before = designs;
  meshRoute = 'generate-mesh';
  try {
    const response = await route('chat').POST(req(JSON.stringify({ message: 'Try again please' })), ctx(p));
    assert.equal(response.status, 200);
    assert.match((await response.json()).proposedBrief, /Try again please/);
    assert.equal(designs, before);
    assert.ok(q.getMessages(p.id).some(m => m.content.includes('75 mm')));
  } finally { meshRoute = 'discussion'; }
});

test('discussion on a failed first build cannot create an implicit SCAD version', async () => {
  const p = project('A Gothic trap');
  const response = await route('chat').POST(req(JSON.stringify({ message: 'Why did that fail?' })), ctx(p));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).generation, null);
  assert.equal(q.getLatestGeneration(p.id), undefined);
});

test('generation context restores only this project’s uploaded reference pixels', () => {
  const { referencePath } = require('../.test-build/lib/storage');
  const { generationContext } = require('../.test-build/lib/generationContext');
  const p = project('Sea donkey'), other = project('Private reference');
  const ownJob = q.createJob(p.id, 'trellis', {referenceSource:'upload'});
  const otherJob = q.createJob(other.id, 'trellis', {referenceSource:'upload'});
  const pixels = Buffer.from([255,216,255,1]);
  fs.mkdirSync(path.dirname(referencePath(ownJob.id)), {recursive:true});
  fs.writeFileSync(referencePath(ownJob.id), pixels);
  fs.writeFileSync(referencePath(otherJob.id), Buffer.from('other image'));
  const {context} = generationContext(p.id);
  assert.equal(context.referenceImage.mediaType, 'image/jpeg');
  assert.equal(context.referenceImage.base64, pixels.toString('base64'));
});

test('chat receives only selected reconstruction measurements without provider text', async () => {
  const originalRun = design.runDesign;
  const p = project('Birdhouse');
  const add = below => {
    const gen = q.addGeneration(p.id,'',true,false,null,undefined,'trellis','generated-image');
    const job = q.createJob(p.id,'trellis');
    q.updateJob(job.id,{generation_id:gen.id,report_json:JSON.stringify({
      watertight:true,quality:{surface_components:6,thin_region_screen:{samples:256,hits:256,below_screening_distance:below,screening_distance_mm:0.4}},
      refused:'provider diagnostics',rungs:[{name:'voxel remesh',result:'refused'}],
    })});
    return gen.id;
  };
  const selected = add(230);
  add(3);
  design.runDesign = async (id, model, history, text, context) => {
    const check = JSON.parse(context.meshInfo).reconstructionChecks;
    assert.equal(check.surfaceCount,6);
    assert.deepEqual(check.wallSamples,{count:256,hits:256,below:230,thresholdMm:0.4});
    assert.equal(check.rebuilt,false);
    assert.doesNotMatch(context.meshInfo,/provider diagnostics/);
    return {assistantText:'Inspect the layers.',attribution:{}};
  };
  try {
    const response = await route('chat').POST(req(JSON.stringify({message:'Why are there dots?',generationId:selected})),ctx(p));
    assert.equal(response.status,200);
  } finally { design.runDesign = originalRun; }
});

test('chat receives the selected version Argon report, not a newer version report', async () => {
  const originalRun = design.runDesign;
  const p = project('Gothic squirrel trap');
  const selected = q.addGeneration(p.id,'',true,false,null,undefined,'trellis','generated-image');
  const newer = q.addGeneration(p.id,'',true,false,null,undefined,'trellis','generated-image');
  db.prepare('UPDATE generations SET engineering_review=?, operation_report=? WHERE id=?').run('{"summary":"Door fused shut"}','{"operation":"orient"}',selected.id);
  db.prepare('UPDATE generations SET engineering_review=? WHERE id=?').run('{"summary":"Different mesh"}',newer.id);
  design.runDesign = async (id, model, history, text, context) => {
    const info = JSON.parse(context.meshInfo);
    assert.equal(info.generationId,selected.id);
    assert.equal(JSON.parse(info.engineeringReview).summary,'Door fused shut');
    assert.equal(JSON.parse(info.savedOperation).operation,'orient');
    return {assistantText:'The selected version has a fused door.',scadCode:null,attribution:{}};
  };
  try {
    const response = await route('chat').POST(req(JSON.stringify({message:'Address the Argon findings',generationId:selected.id})),ctx(p));
    assert.equal(response.status,200);
    assert.equal((await response.json()).generation,null);
  } finally { design.runDesign = originalRun; }
});

test('existing successful and failed SCAD versions cannot regenerate SCAD through chat', async () => {
  for (const hasStl of [true, false]) {
    const p = project('A spacer');
    const original = q.addGeneration(p.id, 'cube(10);', hasStl, false, hasStl ? null : 'compile error');
    const response = await route('chat').POST(req(JSON.stringify({message:'Make it wider'})),ctx(p));
    assert.equal(response.status,200);
    assert.equal((await response.json()).generation,null);
    assert.equal(q.getLatestGeneration(p.id).id,original.id);
  }
});

test('failed legacy versions offer image rebuilds without initiating payment', async () => {
  const p = project('A spacer with a 6 mm bore');
  const failed = q.addGeneration(p.id,'cube(',false,false,'compile error');
  const before = {designs, jobs, drawings};
  meshRoute = 'generate-mesh';
  try {
    for (const generationId of [undefined, failed.id]) {
      const response = await route('chat').POST(req(JSON.stringify({message:'Rebuild using image-to-3D',generationId})),ctx(p));
      assert.equal(response.status,200);
      assert.match((await response.json()).proposedBrief,/Rebuild using image-to-3D/);
    }
    assert.equal(designs,before.designs);
    assert.equal(jobs,before.jobs);
    assert.equal(drawings,before.drawings);
    assert.equal(q.getLatestGeneration(p.id).id,failed.id);
  } finally {meshRoute='discussion';}
});

test('failed legacy versions cannot run mesh operations without an STL', async () => {
  const operations = require('../.test-build/lib/meshOperations');
  const original = operations.previewMeshOperation;
  let previews = 0;
  operations.previewMeshOperation = async () => { previews++; throw new Error('Must not run'); };
  const p = project('A spacer');
  q.addGeneration(p.id,'cube(',false,false,'compile error');
  try {
    for (meshRoute of ['repair','smooth-medium']) {
      const response = await route('chat').POST(req(JSON.stringify({message:'Update this model'})),ctx(p));
      assert.equal(response.status,200);
      assert.equal((await response.json()).generation,null);
    }
    assert.equal(previews,0);
  } finally {meshRoute='discussion';operations.previewMeshOperation=original;}
});
