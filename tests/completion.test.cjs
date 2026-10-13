const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readCompletion, CompletionError, designOutputLimit } = require('../.test-build/lib/completion');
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
test('output budget allows full reasoning and answer, respects model capacity and configuration',()=>{
  assert.equal(designOutputLimit(base),32768);
  assert.equal(designOutputLimit({...base,maxOutput:4096}),4096);
  process.env.DESIGN_MAX_OUTPUT_TOKENS='49152';
  assert.equal(designOutputLimit(base),49152);
  process.env.DESIGN_MAX_OUTPUT_TOKENS='invalid';
  assert.throws(()=>designOutputLimit(base),/positive integer/);
  delete process.env.DESIGN_MAX_OUTPUT_TOKENS;
});
test('catalogue removes batch adapters but retains interactive models and reasoning capabilities',()=>{
  const raw=id=>({id,architecture:{input_modalities:['text','image'],output_modalities:['text']},supported_parameters:base.parameters,
    reasoning:{default_enabled:true,supported_efforts:['high','low']},pricing:{prompt:'0.000002',completion:'0.00001'},top_provider:{max_completion_tokens:128000}});
  const models=parseCatalogue({data:[raw(base.id),raw('deepseek/deepseek-v4.1-flash:batch')]});
  assert.equal(models.length,1);
  assert.equal(designOutputLimit(models[0]),32768);
});

test('long briefs preserve early dimensions instead of dropping refinements at 6000 characters',()=>{
 const {withRefinement}=require('../.test-build/lib/brief');
 let brief=withRefinement('Trap','The entrance must be exactly 75 mm wide.');
 for(let i=0;i<50;i++) brief=withRefinement(brief, String(i)+': '+ 'Keep this design requirement. '.repeat(10));
 assert.ok(brief.length>6000);
 assert.match(brief,/exactly 75 mm/);
 assert.match(brief,/49:/);
});

test('context diagnostics count images separately without logging base64 or prompt text', () => {
  const { requestContextStats } = require('../.test-build/lib/completion');
  const stats = requestContextStats([{content:'hello'}, {content:[{type:'text',text:'world'}, {type:'image_url',image_url:{url:'data:image/png;base64,PRIVATE_PIXELS'}}]}]);
  assert.deepEqual(stats,{inputMessages:2,inputTextCharacters:10,inputImages:1});
  assert.doesNotMatch(JSON.stringify(stats),/PRIVATE_PIXELS|hello|world/);
});
