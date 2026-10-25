const {test} = require('node:test');
const assert = require('node:assert/strict');
const {parseGuidedDraft} = require('../.test-build/lib/guidedStart');
test('guided handoff accepts only supported methods and preserves the brief as text', () => {
  for (const method of ['auto','uploaded-image']) {
    const draft = {method,prompt:'Keep a 6 mm hole. <script> is plain text.'};
    assert.deepEqual(parseGuidedDraft(JSON.stringify(draft)),draft);
  }
});
test('invalid or oversized browser drafts cannot set build options', () => {
  for (const raw of [JSON.stringify({method:'parametric',prompt:'spacer'}),null,'broken','null','{}',JSON.stringify({method:'scad',prompt:'x'}),JSON.stringify({method:'auto',prompt:5}),JSON.stringify({method:'auto',prompt:'x'.repeat(8001)})]) assert.equal(parseGuidedDraft(raw),null);
  assert.deepEqual(parseGuidedDraft('{"method":"uploaded-image","prompt":"","autoSubmit":true}'),{method:'uploaded-image',prompt:''});
});
