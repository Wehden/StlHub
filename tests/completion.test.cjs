const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readCompletion, CompletionError, reasoningForDesign } = require('../.test-build/lib/completion');
const { parseCatalogue } = require('../.test-build/lib/modelCatalogue');
const base = { id:'anthropic/claude-sonnet-5', name:'Claude', parameters:['max_tokens','reasoning'], maxOutput:128000 };
const fixture = patch => ({ id:'gen-test', model:base.id, provider:'Provider',
 choices:[{ finish_reason:'stop', message:{ content:'A design\n```openscad\ncube(10);\n```' } }],
 usage:{ prompt_tokens:450, completion_tokens:8192, completion_tokens_details:{reasoning_tokens:8191} }, ...patch });

test('reasoning exhaustion reports tokens and finish reason without persisting hidden reasoning', () => {
  const body=fixture({choices:[{ finish_reason:'length',native_finish_reason:'max_tokens',message:{content:null,reasoning:'PRIVATE REASONING',reasoning_details:[{text:'PRIVATE REASONING'}]} }]});
  assert.throws(()=>readCompletion(body,'OpenRouter'),error=>{
    assert.ok(error instanceof CompletionError);
    assert.match(error.message,/budget/);
    assert.equal(error.diagnostics.reasoningTokens,8191);
    assert.equal(error.diagnostics.completionTokens,8192);
    assert.equal(error.diagnostics.nativeFinishReason,'max_tokens');
    assert.equal(error.diagnostics.requestId,'gen-test');
    assert.doesNotMatch(JSON.stringify(error),/PRIVATE REASONING|reasoning_details/);
    return true;
  });
});
test('nonempty truncated code is rejected instead of rendering an incomplete model', () => {
  assert.throws(()=>readCompletion(fixture({choices:[{finish_reason:'length',message:{content:'```openscad\ncube('}}]}),'OpenAI'),/No incomplete model/);
});
test('refusals, tool-only and truly empty completions cannot masquerade as successful builds',()=>{
  for(const message of [{content:null,refusal:'No'}, {content:'',tool_calls:[{}]}]) {
    assert.throws(()=>readCompletion(fixture({choices:[{finish_reason:message.refusal?'content_filter':'tool_calls',message}]}),'OpenRouter'),CompletionError);
  }
  assert.throws(()=>readCompletion(fixture({choices:[{finish_reason:'stop',message:{content:''}}]}),'OpenRouter'),/no usable final answer/);
  assert.match(readCompletion(fixture(),'OpenRouter').text,/cube/);
});
test('reasoning policy uses advertised support and does not increase the output limit',()=>{
  const model={...base,reasoning:{defaultEnabled:true,efforts:['max','high','medium','low'],supportsMaxTokens:false}};
  assert.deepEqual(reasoningForDesign(model),{reasoning:{effort:'low',exclude:true}});
  assert.deepEqual(reasoningForDesign({...model,parameters:['max_tokens']}),{});
  assert.deepEqual(reasoningForDesign({...model,reasoning:{...model.reasoning,defaultEnabled:false}}),{});
  assert.deepEqual(reasoningForDesign({...model,reasoning:{defaultEnabled:true,efforts:[],supportsMaxTokens:true}}),{reasoning:{max_tokens:2048,exclude:true}});
  assert.deepEqual(reasoningForDesign({...model,reasoning:{defaultEnabled:true,efforts:['high'],supportsMaxTokens:false}}),{});
});
test('catalogue removes batch adapters but retains interactive models and reasoning capabilities',()=>{
  const raw=id=>({id,architecture:{input_modalities:['text','image'],output_modalities:['text']},supported_parameters:base.parameters,
    reasoning:{default_enabled:true,supported_efforts:['high','low']},pricing:{prompt:'0.000002',completion:'0.00001'},top_provider:{max_completion_tokens:128000}});
  const models=parseCatalogue({data:[raw(base.id),raw('deepseek/deepseek-v4.1-flash:batch')]});
  assert.equal(models.length,1);
  assert.deepEqual(reasoningForDesign(models[0]),{reasoning:{effort:'low',exclude:true}});
});
