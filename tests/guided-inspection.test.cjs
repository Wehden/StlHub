const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inspectionKey, parseInspectionChecks, previewSaveBlocked } = require('../.test-build/lib/guidedInspection.js');

test('inspection state is scoped to identity, project, version and schema', () => {
  const keys = [inspectionKey('a', 'p', 'v'), inspectionKey('b', 'p', 'v'), inspectionKey('a', 'q', 'v'), inspectionKey('a', 'p', 'w')];
  assert.equal(new Set(keys).size, 4);
  const stored = new Map([[keys[0], '[true,false,true]']]);
  assert.deepEqual(parseInspectionChecks(stored.get(keys[0])), [true, false, true]);
  assert.deepEqual(parseInspectionChecks(stored.get(keys[3])), [false, false, false]);
  assert.equal(JSON.parse(keys[0])[1], 1);
});

test('untrusted session values cannot acknowledge checks', () => {
  for (const raw of [null, '', '{', '{}', '[true]', '[1,true,true]', '[true,true,true,true]', '{"shape":true}'])
    assert.deepEqual(parseInspectionChecks(raw), [false, false, false]);
});

test('preview save requires the source version and a current preview', () => {
  assert.equal(previewSaveBlocked('a', 'a', 1000, 2000), null);
  assert.match(previewSaveBlocked('a', 'b', 1000, 2000), /source version/);
  assert.match(previewSaveBlocked('a', null, 1000, 2000), /source version/);
  assert.match(previewSaveBlocked('a', 'a', 1000, 1000 + 30 * 60_000 + 1), /expired/);
});
