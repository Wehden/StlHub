const {test}=require('node:test');
const assert=require('node:assert/strict');
const {failureCategory}=require('../.test-build/lib/failureSummary');
test('failure categories combine IDs and paths but distinguish service loss, missing jobs and budgets',()=>{
 assert.equal(failureCategory('spawnSync openscad ETIMEDOUT'),'OpenSCAD render timeout');
 assert.equal(failureCategory('OpenSCAD exceeded its 120-second render budget.'),'OpenSCAD render timeout');
 for(const id of ['abc','def']){
 assert.equal(failureCategory(`ERROR: Parser error: syntax error in file /data/${id}.scad, line 17`),'OpenSCAD syntax error');
 assert.equal(failureCategory(`Mesh service /jobs/${id} failed (404): {"detail":"no such job"}`),'Mesh job missing from service');
 }
 assert.equal(failureCategory('Failed to reach the mesh service: fetch failed'),'Mesh service connection failure');
 assert.equal(failureCategory('Gave up after 45 minutes.'),'Mesh reconstruction timeout');
 assert.equal(failureCategory('Provider unavailable (HTTP 503)'),'Provider unavailable (HTTP 503)');
});
