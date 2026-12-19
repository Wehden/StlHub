const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');
const root = path.resolve(__dirname, '../.test-build');
function authenticatedRequest(url, init = {}) {
  return new Request(url, { ...init, headers: {
    'X-Laminarauth-Identity': 'karl@wehden.com',
    'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main', ...init.headers,
  } });
}

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...args) {
  return originalResolve.call(this, id.startsWith('@/') ? path.join(root, id.slice(2)) : id, ...args);
};
const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-model-tests-'));
process.env.STORAGE_ROOT = storage;
process.env.STL_HUB_KEY = 'mock-key-never-sent';
process.env.OPENROUTER_MODEL = 'preferred/vision';
process.env.OPENAI_API_KEY = '';
process.env.OPENAI_KEY = '';
const caps = { prompt: 3, completion: 15, image: 0.01, request: 0 };
const policy = { id: 'configured-v1', preferredModelIds: ['preferred/vision', 'backup/vision'], maxPrice: caps };
process.env.DESIGN_MODEL_POLICY = JSON.stringify(policy);
const raw = (id = 'preferred/vision', patch = {}) => ({
  id, name: id, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  supported_parameters: ['max_tokens'], top_provider: { max_completion_tokens: 4096 },
  pricing: { prompt: '0.000003', completion: '0.000015', image: '0.01', request: '0' }, ...patch,
});
let responseStatus = 200;
let catalogueBody = { data: [raw(), raw('backup/vision'), raw('fresh/vision')] };
let completionBody = { model: 'preferred/vision', choices: [{ message: { content: '```openscad\ncube(10);\n```' } }] };
const requests = [];
// Every fetch, including unexpected endpoints, is intercepted. No network or inference.
global.fetch = async (url, options = {}) => {
  requests.push({ url, options });
  if (url.endsWith('/models/user')) return Response.json(catalogueBody);
  if (!url.endsWith('/chat/completions')) throw new Error(`Unexpected endpoint: ${url}`);
  return Response.json(completionBody, { status: responseStatus });
};
const Database = require('better-sqlite3');
const old = new Database(path.join(storage, 'app.db'));
old.exec("CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT, model TEXT, created_at INTEGER, updated_at INTEGER)");
for (const model of ['qwen', 'openai', 'openrouter', 'claude']) old.prepare('INSERT INTO projects VALUES (?, ?, ?, 1, 1)').run(model, model, model);
old.close();
const catalog = require('../.test-build/lib/modelCatalogue');
const { db } = require('../.test-build/lib/db');
const queries = require('../.test-build/lib/queries');
const design = require('../.test-build/lib/design');
const choices = require('../.test-build/lib/modelChoices');
const snap = data => ({ models: catalog.parseCatalogue({ data }), fetchedAt: 100, stale: false, error: null });
after(() => { db.close(); fs.rmSync(storage, { recursive: true, force: true }); });

test('filters actual input/output modalities; refuses unknown prices and unsupported output control', () => {
  const data = [raw(), raw('text/only', { architecture: { input_modalities: ['text'], output_modalities: ['text'] } }),
    raw('image/generator', { architecture: { input_modalities: ['text'], output_modalities: ['image'] } }),
    raw('unknown/price', { pricing: { prompt: '-1' } }), raw('missing/parameters', { supported_parameters: [] })];
  const snapshot = snap(data);
  assert.equal(snapshot.models.length, 4);
  assert.equal(snapshot.models.find(m => m.id === 'text/only').vision, false);
  assert.equal(snapshot.models.find(m => m.id === 'unknown/price').prices, null);
  assert.equal(catalog.selectPreferred(snapshot, policy).model.id, 'preferred/vision');
  for (const id of ['text/only', 'image/generator', 'unknown/price', 'missing/parameters']) {
    assert.throws(() => catalog.selectPreferred(snapshot, { ...policy, preferredModelIds: [id] }), /No preferred/);
  }
  assert.throws(() => catalog.parseCatalogue({ error: 'bad' }), /Invalid/);
});

test('configured order is deterministic; unranked fresh models never take over', () => {
  const snapshot = snap([raw('fresh/vision'), raw('backup/vision'), raw()]);
  assert.equal(catalog.selectPreferred(snapshot, policy).model.id, 'preferred/vision');
  assert.equal(catalog.selectPreferred(snapshot, { ...policy, preferredModelIds: ['backup/vision', 'preferred/vision'] }).model.id, 'backup/vision');
  assert.throws(() => catalog.selectPreferred(snap([raw('fresh/vision')]), policy), /No preferred/);
});

test('preflight fallback stays inside price and vision constraints and explains skipped choices', () => {
  const selected = catalog.selectPreferred(snap([raw('backup/vision')]), policy);
  assert.equal(selected.model.id, 'backup/vision');
  assert.match(selected.reason, /Skipped.*preferred\/vision/);
  assert.throws(() => catalog.selectPreferred(snap([raw('backup/vision', { pricing: { prompt: '0.1', completion: '0', image: '0', request: '0' } })]), policy), /No preferred/);
});

test('default policy uses deployment baseline; malformed configuration fails closed', () => {
  const selected = catalog.selectionPolicy(snap([raw(), raw('fresh/vision')]), 'preferred/vision', '');
  assert.deepEqual(selected.preferredModelIds, ['preferred/vision']);
  assert.deepEqual(selected.maxPrice, caps);
  assert.throws(() => catalog.selectionPolicy(snap([]), 'missing/model', ''), /Configure/);
  for (const invalid of ['not-json', '{}', JSON.stringify({ ...policy, maxPrice: { ...caps, prompt: -1 } })]) {
    assert.throws(() => catalog.selectionPolicy(snap([raw()]), 'preferred/vision', invalid), /DESIGN_MODEL_POLICY/);
  }
});

test('catalogue cache coalesces requests, isolates credentials/hosts, uses bounded last-known-good', async () => {
  let clock = 1000, calls = 0, status = 200;
  const read = catalog.createCatalogueCache(async () => {
    calls++; return Response.json(status === 200 ? { data: [raw()] } : {}, { status });
  }, () => clock);
  const a = { key: 'account-a', baseUrl: 'https://mock.invalid/api/v1', model: 'preferred/vision' };
  const results = await Promise.all([read(a), read(a), read(a)]);
  assert.equal(calls, 1); assert.equal(results[0].stale, false);
  await read({ ...a, key: 'account-b' }); await read({ ...a, baseUrl: 'https://other.invalid/api/v1' });
  assert.equal(calls, 3);
  clock += 6 * 60_000; status = 500;
  const stale = await read(a);
  assert.equal(stale.stale, true); assert.equal(stale.models[0].id, 'preferred/vision');
  await read(a); assert.equal(calls, 4);
  clock += 31 * 60_000;
  assert.equal((await read(a)).models.length, 0);
});

test('catalogue revocation discards cached eligibility; missing keys and malformed data fail closed', async () => {
  let clock = 100, status = 200, body = { data: [raw()] };
  const read = catalog.createCatalogueCache(async () => Response.json(body, { status }), () => clock);
  const config = { key: 'mock', baseUrl: 'https://mock.invalid', model: '' };
  await read(config); clock += 6 * 60_000; status = 403;
  assert.equal((await read(config)).models.length, 0);
  status = 200; body = {}; clock += 60_000;
  assert.equal((await read(config)).models.length, 0);
  assert.equal((await read({ ...config, key: '' })).fetchedAt, null);
});

test('legacy choices migrate once; auto and exact selections survive repeated DB startup', () => {
  assert.equal(queries.getProject('qwen').model, 'qwen');
  assert.equal(queries.getProject('openai').model, 'openai');
  assert.equal(queries.getProject('claude').model, 'openrouter');
  const project = queries.createProject('karl@wehden.com', 'auto project', 'auto');
  assert.equal(project.model_policy, 'auto');
  queries.setProjectModel(project.id, 'openrouter:backup/vision');
  const exact = queries.getProject(project.id);
  assert.equal(exact.model_id, 'backup/vision'); assert.equal(exact.model_provider, 'openrouter'); assert.equal(exact.model_policy, 'exact');
  const auto = queries.createProject('karl@wehden.com', 'auto', 'auto');
  const run = spawnSync(process.execPath, ['-e', `require('./.test-build/lib/db').db.close()`], { cwd: path.resolve(__dirname, '..'), env: process.env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(queries.getProject(auto.id).model, 'auto');
  assert.equal(queries.getProject(project.id).model, 'openrouter:backup/vision');
  assert.equal(choices.isModelChoice('openrouter:../../unsafe'), false);
});

test('exact selection does not substitute unavailable models; capabilities follow the selected model', async () => {
  await assert.rejects(design.resolveModel('openrouter:missing/vision', snap([raw()])), /not in/);
  await assert.rejects(design.resolveModel('auto', { models: [], fetchedAt: null, stale: false, error: 'Catalogue unavailable' }), /Catalogue unavailable/);
  const text = await design.resolveModel('openrouter', snap([raw('preferred/vision', { architecture: { input_modalities: ['text'], output_modalities: ['text'] } })]));
  assert.equal(design.canSeeImages(text), false);
  await assert.rejects(design.generateDesign(text, [], 'draw', { referenceImage: { base64: 'abc', mediaType: 'image/png' } }), /cannot read images/);
});

test('request uses exact model, supported parameters, endpoint price caps and reports actual returned model', async () => {
  const selected = await design.resolveModel('auto', snap([raw()]));
  completionBody.model = 'preferred/vision-revision';
  const result = await design.generateDesign(selected, [], 'cube', { referenceImage: { base64: 'abc', mediaType: 'image/png' } });
  const sent = JSON.parse(requests.at(-1).options.body);
  assert.equal(sent.model, 'preferred/vision'); assert.equal(sent.max_tokens, 4096);
  assert.equal('temperature' in sent, false); assert.equal('models' in sent, false);
  assert.equal(sent.provider.require_parameters, true); assert.deepEqual(sent.provider.max_price, caps);
  assert.equal(sent.messages.at(-1).content.some(p => p.type === 'image_url'), true);
  assert.equal(result.attribution.modelId, 'preferred/vision');
  assert.equal(result.attribution.responseModelId, 'preferred/vision-revision');
});

test('upstream rejection and 200 error bodies never trigger another paid model; failures retain resolution', async () => {
  const project = queries.createProject('karl@wehden.com', 'failure', 'auto');
  for (const status of [404, 429, 503, 200]) {
    responseStatus = status; completionBody = { error: { code: 'rate_limit', message: 'Rate limited. Bearer upstream-secret-must-not-leak' } };
    const before = requests.filter(r => r.options.method === 'POST').length;
    await assert.rejects(design.runDesign(project.id, 'auto', [], 'cube', {}), /OpenRouter/);
    assert.equal(requests.filter(r => r.options.method === 'POST').length - before, 1);
  }
  const runs = db.prepare('SELECT * FROM design_runs WHERE project_id = ?').all(project.id);
  assert.equal(runs.length, 4);
  assert.ok(runs.every(run => run.status === 'failed' && JSON.parse(run.attribution).modelId === 'preferred/vision'));
  assert.ok(runs.every(run => !run.error.includes('secret') && run.error.includes('rate_limit') && run.error.includes('Rate limited')));
  responseStatus = 200;
  completionBody = { model: 'preferred/vision', choices: [{ message: { content: '```openscad\ncube(10);\n```' } }] };
});

require("../.test-build/lib/llm").routeMeshChat = async () => "scad";

// Mock geometry and separate vision review: route regressions perform no GPU, CLI or inference work.
require('../.test-build/lib/openscad').renderScad = () => ({ stlOk: true, thumbnailOk: false, error: null });
require('../.test-build/lib/enrich').reviewWithinBudget = async () => ({ pending: false });
require('../.test-build/lib/vlm').describeReferenceImage = async () => ({ value: {
  description: 'cube', primary_shapes: ['cube'], features: [], approximate_proportions: 'equal', printable_as_openscad: true,
} });

test('create/PATCH/GET APIs preserve selection and expose sanitized compatible options', async () => {
  const projects = require('../.test-build/app/api/projects/route');
  const projectRoute = require('../.test-build/app/api/projects/[id]/route');
  const created = await projects.POST(authenticatedRequest('http://local', { method: 'POST', body: JSON.stringify({ name: 'api', model: 'auto' }) }));
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const params = { params: Promise.resolve({ id: project.id }) };
  const patched = await projectRoute.PATCH(authenticatedRequest('http://local', { method: 'PATCH', body: JSON.stringify({ model: 'openrouter:backup/vision' }) }), params);
  assert.equal((await patched.json()).project.model_id, 'backup/vision');
  const read = await (await projectRoute.GET(authenticatedRequest('http://local'), params)).json();
  assert.ok(read.models.some(m => m.value === 'auto' && m.label === 'Select best available'));
  assert.ok(read.models.some(m => m.value === 'openrouter:fresh/vision'));
  assert.equal(JSON.stringify(read).includes('mock-key-never-sent'), false);
  const bad = await projects.POST(authenticatedRequest('http://local', { method: 'POST', body: JSON.stringify({ model: 'bad' }) }));
  assert.equal(bad.status, 400);
});

test('chat retains model attribution but cannot publish returned SCAD', async () => {
  const project = queries.createProject('karl@wehden.com','chat','auto','cube');
  const response = await require('../.test-build/lib/chatTask').executeChat(
    authenticatedRequest('http://local',{method:'POST',body:JSON.stringify({message:'cube'})}),
    {params:Promise.resolve({id:project.id})});
  const data = await response.json();
  assert.equal(response.status,200);
  assert.equal(data.modelUsed,'preferred/vision');
  assert.equal(JSON.parse(data.assistantMessage.model_attribution).policyId,policy.id);
  assert.equal(data.generation,null);
  assert.equal(queries.getLatestGeneration(project.id),undefined);
  assert.equal(db.prepare('SELECT status FROM design_runs WHERE project_id = ?').get(project.id).status,'completed');
});

test('text-only answers retain attribution even without a generated version', async () => {
  const project = queries.createProject('karl@wehden.com', 'explanation', 'auto', 'cube');
  completionBody = { model: 'preferred/vision', choices: [{ message: { content: 'The wall is 2 mm thick.' } }] };
  const route = { POST: require("../.test-build/lib/chatTask").executeChat };
  const response = await route.POST(authenticatedRequest('http://local', { method: 'POST', body: JSON.stringify({ message: 'What is the wall thickness?' }) }), { params: Promise.resolve({ id: project.id }) });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.generation, null);
  assert.equal(JSON.parse(data.assistantMessage.model_attribution).modelId, 'preferred/vision');
});

test('stale resolution carries its age warning; unavailable exact models do not become Auto', async () => {
  const snapshot = { ...snap([raw()]), stale: true };
  const selected = await design.resolveModel('auto', snapshot);
  assert.equal(selected.attribution.catalogueStale, true);
  assert.equal(selected.attribution.catalogueFetchedAt, 100);
  assert.match(selected.attribution.reason, /Cached eligibility/);
  await assert.rejects(design.resolveModel('openrouter:unknown/vision', snapshot), /not in/);
});

test('invalid mixed PATCH and generation requests do not partly mutate project settings', async () => {
  const project = queries.createProject('karl@wehden.com', 'unchanged', 'auto', 'original brief');
  const context = { params: Promise.resolve({ id: project.id }) };
  const route = require('../.test-build/app/api/projects/[id]/route');
  const response = await route.PATCH(authenticatedRequest('http://local', { method: 'PATCH', body: JSON.stringify({ name: 'changed', model: 'invalid' }) }), context);
  assert.equal(response.status, 400);
  assert.equal(queries.getProject(project.id).name, 'unchanged');
  const generate = { POST: require("../.test-build/lib/generateTask").executeGenerate };
  const attempt = await generate.POST(authenticatedRequest('http://local', { method: 'POST', body: JSON.stringify({ message: 'changed brief', model: 'invalid' }) }), context);
  assert.equal(attempt.status, 400);
  assert.equal(queries.getProject(project.id).brief, 'original brief');
});

test('selector visibly explains Auto and preserves an unavailable stored exact choice', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { ModelSelector } = require('../.test-build/components/ModelSelector');
  const models = [{ value: 'auto', label: 'Select best available', available: true, unavailableReason: null,
    description: 'preferred/vision — configured preference, not a benchmark ranking.' }];
  const html = renderToStaticMarkup(React.createElement(ModelSelector, { models, value: 'auto', onChange: () => {} }));
  assert.match(html, /aria-label="Chat model"/);
  assert.match(html, /Select best available/);
  assert.match(html, /preferred\/vision/);
  assert.match(html, /not a benchmark ranking/);
  const missing = renderToStaticMarkup(React.createElement(ModelSelector, { models, value: 'openrouter:missing/vision', onChange: () => {} }));
  assert.match(missing, /openrouter:missing\/vision.*unavailable/);
});

test('provenance shows the stored returned model and reason independently of current Auto policy', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { ModelProvenance } = require('../.test-build/components/ModelSelector');
  const html = renderToStaticMarkup(React.createElement(ModelProvenance, { value: JSON.stringify({
    modelId: 'previous/model', responseModelId: 'previous/model-revision', provider: 'openrouter', reason: 'Original configured preference.',
  }) }));
  assert.match(html, /previous\/model-revision/); assert.match(html, /Original configured preference/);
  assert.match(html, /Requested previous\/model/);
});

test('live token-priced vision fixture resolves Auto and retains zero surcharge routing caps', async () => {
  const fixture = require('./fixtures/openrouter-token-priced-vision.json');
  const snapshot = snap(fixture.data);
  const baseline = fixture.data[0].id;
  const expected = { prompt: 2, completion: 10, image: 0, request: 0 };
  assert.deepEqual(snapshot.models[0].prices, expected);
  const defaultPolicy = catalog.selectionPolicy(snapshot, baseline, '');
  assert.equal(catalog.selectPreferred(snapshot, defaultPolicy).model.id, baseline);
  const originalModel = process.env.OPENROUTER_MODEL;
  const originalPolicy = process.env.DESIGN_MODEL_POLICY;
  try {
    process.env.OPENROUTER_MODEL = baseline;
    delete process.env.DESIGN_MODEL_POLICY;
    const selected = await design.resolveModel('auto', snapshot);
    await design.generateDesign(selected, [], 'cube', { referenceImage: { base64: 'abc', mediaType: 'image/png' } });
    const sent = JSON.parse(requests.at(-1).options.body);
    assert.equal(sent.model, baseline);
    assert.deepEqual(sent.provider.max_price, expected);
    assert.equal(sent.provider.require_parameters, true);
  } finally {
    process.env.OPENROUTER_MODEL = originalModel;
    process.env.DESIGN_MODEL_POLICY = originalPolicy;
  }
});

test('optional surcharge omission does not accept invalid prices or erase explicit surcharges', () => {
  const tokenPrices = { prompt: '0.000002', completion: '0.00001' };
  for (const field of ['prompt', 'completion', 'image', 'request']) {
    for (const invalid of [null, '', ' ', -1, 'NaN', 'Infinity', {}, true]) {
      assert.equal(snap([raw('invalid/price', { pricing: { ...tokenPrices, [field]: invalid } })]).models[0].prices, null);
    }
  }
  for (const field of ['prompt', 'completion']) {
    const pricing = { ...tokenPrices }; delete pricing[field];
    assert.equal(snap([raw('missing/token', { pricing })]).models[0].prices, null);
  }
  const surcharge = snap([raw('charged/vision', { pricing: { ...tokenPrices, image: '0.02', request: '0.001' } })]).models[0];
  assert.equal(catalog.withinBudget(surcharge, { prompt: 2, completion: 10, image: 0, request: 0 }), false);
});

test('interactive requests apply the reasoning budget and retain safe completion diagnostics', async () => {
  const model = catalog.parseCatalogue({data:[raw('reasoning/vision', {supported_parameters:['max_tokens','reasoning'],reasoning:{default_enabled:true,supported_efforts:['high','low']}})]})[0];
  const resolved = {model:'openrouter:reasoning/vision',vision:true,catalogueModel:model,maxPrice:caps,attribution:{provider:'openrouter',modelId:model.id}};
  completionBody={id:'gen-budget-test',model:model.id,choices:[{finish_reason:'stop',message:{content:'A response'}}],usage:{completion_tokens:123}};
  const result=await design.generateDesign(resolved,[],'cube',{});
  const sent=JSON.parse(requests.at(-1).options.body);
  assert.equal(sent.max_tokens,4096);
  assert.equal(sent.reasoning,undefined, 'Do not silently lower the model reasoning effort');
  assert.equal(result.diagnostics.requestId,'gen-budget-test');

  const project=queries.createProject('karl@wehden.com','exhaustion','auto');
  completionBody={id:'gen-exhausted',model:'preferred/vision',choices:[{finish_reason:'length',message:{content:null,reasoning:'PRIVATE'}}],usage:{completion_tokens:8192,completion_tokens_details:{reasoning_tokens:8191}}};
  await assert.rejects(design.runDesign(project.id,'auto',[],'cube',{}),/budget/);
  const row=db.prepare('SELECT * FROM design_runs WHERE project_id = ?').get(project.id);
  const diagnostics=JSON.parse(row.provider_diagnostics);
  assert.equal(diagnostics.reasoningTokens,8191);
  assert.equal(diagnostics.finishReason,'length');
  assert.doesNotMatch(row.provider_diagnostics,/PRIVATE/);
});


test('quick chat choices expose current Gemini models and preserve availability gates', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { ModelSelector } = require('../.test-build/components/ModelSelector');
  const choices = ['carbon','neon','hydrogen','argon'].map(name => ({value:`openrouter:google/gemini-4-${name}`,label:`Gemini 4 ${name}`,available:name!=='argon',description:'Catalogue eligibility'}));
  choices.push({value:'openrouter:google/gemini-3-pro',label:'Older model',available:true});
  const html = renderToStaticMarkup(React.createElement(ModelSelector,{models:choices,value:choices[0].value,onChange:()=>{}}));
  for (const name of ['carbon','neon','hydrogen','argon']) assert.match(html,new RegExp(`Gemini 4 ${name}`));
  assert.match(html,/disabled=""[^>]*>Gemini 4 argon.*unavailable/);
  assert.doesNotMatch(html,/Older model/);
});

test('deployed Gemini policy permits Carbon and rejects price rises without fallback', () => {
  const manifest = fs.readFileSync(path.resolve(__dirname,'../k8s/app.yaml'),'utf8');
  const configured = manifest.match(/name: DESIGN_MODEL_POLICY\s+value: '([^']+)'/)[1];
  const snapshot = snap([raw('google/gemini-4-carbon',{pricing:{prompt:'0.000004',completion:'0.00002',image:'0.000004',request:'0'}})]);
  const selectedPolicy = catalog.selectionPolicy(snapshot,'google/gemini-4-carbon',configured);
  assert.deepEqual(selectedPolicy.preferredModelIds,['google/gemini-4-carbon']);
  assert.equal(catalog.selectPreferred(snapshot,selectedPolicy).model.id,'google/gemini-4-carbon');
  const expensive = {...snapshot,models:snapshot.models.map(m=>({...m,prices:{...m.prices,completion:21}}))};
  assert.throws(()=>catalog.selectPreferred(expensive,selectedPolicy));
  assert.throws(()=>catalog.selectPreferred({...snapshot,models:[]},selectedPolicy));
});
