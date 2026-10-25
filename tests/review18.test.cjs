const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const originalFetch = global.fetch;
after(() => { global.fetch = originalFetch; });
const success = () => Response.json({choices:[{finish_reason:'stop',message:{content:'Complete answer'}}]});

function openai(model, capacity) {
  process.env.OPENAI_KEY = 'test';
  process.env.OPENAI_MODEL = model;
  delete process.env.DESIGN_MAX_OUTPUT_TOKENS;
  if (capacity === undefined) delete process.env.OPENAI_MODEL_MAX_OUTPUT_TOKENS;
  else process.env.OPENAI_MODEL_MAX_OUTPUT_TOKENS = capacity;
  delete require.cache[require.resolve('../.test-build/lib/openai')];
  return require('../.test-build/lib/openai').generateDesignWithOpenAI;
}

test('direct OpenAI overrides do not inherit an unsupported 32768 allowance', async () => {
  let sent;
  global.fetch = async (url, options) => { sent = JSON.parse(options.body); return success(); };
  await openai('smaller-custom-model')([], 'Design a bracket', {});
  assert.equal(sent.max_completion_tokens, undefined);
  assert.equal(sent.max_tokens, undefined);
  await openai('smaller-custom-model','4096')([], 'Design a bracket', {});
  assert.equal(sent.max_completion_tokens, 4096);
  const generate = openai('smaller-custom-model','4096');
  process.env.DESIGN_MAX_OUTPUT_TOKENS = '2048';
  await generate([], 'Design a bracket', {});
  assert.equal(sent.max_completion_tokens, 2048);
  await openai('gpt-5.2')([], 'Design a bracket', {});
  assert.equal(sent.max_completion_tokens, 32768);
});

test('legacy parameter retry retains the declared model ceiling; capacity errors are not retried', async () => {
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push(JSON.parse(options.body));
    return calls.length === 1 ? Response.json({error:{code:'unsupported_parameter',message:"max_completion_tokens is not supported; use max_tokens"}}, {status:400}) : success();
  };
  await openai('legacy-model','4096')([], 'Design a bracket', {});
  assert.equal(calls.length, 2);
  assert.equal(calls[1].max_tokens, 4096);
  calls.length = 0;
  global.fetch = async (url, options) => {
    calls.push(JSON.parse(options.body));
    return Response.json({error:{message:'max_completion_tokens exceeds the context window'}}, {status:400});
  };
  await assert.rejects(openai('legacy-model','4096')([], 'Design a bracket', {}), /context window/);
  assert.equal(calls.length, 1);
});

test('method descriptions and availability match the actual image pipeline', () => {
  const image = require('../.test-build/lib/imagegen');
  const mesh = require('../.test-build/lib/mesh');
  const imageConfigured = image.isImageGenConfigured, meshConfigured = mesh.isMeshServiceConfigured;
  try {
    for (const i of [true,false]) for (const m of [true,false]) {
      image.isImageGenConfigured = () => i;
      mesh.isMeshServiceConfigured = () => m;
      const methods = require('../.test-build/lib/methods').buildMethods();
      const auto = methods.find(m => m.value === 'auto');
      const generated = methods.find(m => m.value === 'generated-image');
      assert.equal(auto.label, 'Generated image → 3D (default)');
      assert.equal(auto.available, i && m);
      assert.equal(auto.unavailableReason, generated.unavailableReason);
      assert.equal(methods.find(m => m.value === 'uploaded-image').available, m);
      assert.equal(methods.find(m => m.value === 'parametric'), undefined);
    }
  } finally { image.isImageGenConfigured = imageConfigured; mesh.isMeshServiceConfigured = meshConfigured; }
});

test('router bounds long history while preserving recent conversion offers and the current request', async () => {
  const history = Array.from({length:100}, (_,i) => ({role:'assistant',content:`OLD-${i} ` + 'cube(100);'.repeat(5000)}));
  history.push({role:'assistant',content:'Would you like me to rebuild it in SCAD?'});
  const before = structuredClone(history);
  let sent;
  global.fetch = async (url, options) => {
    sent = JSON.parse(options.body);
    assert.ok(sent.messages[0].content.length < 8500);
    return Response.json({choices:[{message:{content:'{"route":"scad"}'}}]});
  };
  const route = await require('../.test-build/lib/llm').routeMeshChat('Yes, please do that', history);
  assert.equal(route, 'discussion');
  assert.match(sent.messages[0].content, /Would you like me to rebuild it in SCAD/);
  assert.match(sent.messages[0].content, /Yes, please do that/);
  assert.doesNotMatch(sent.messages[0].content, /OLD-0 /);
  assert.deepEqual(history, before);
});
