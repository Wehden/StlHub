const {test, afterEach}=require('node:test');
const assert=require('node:assert/strict');
const {readApprovalDirectory,mergeAdminAccounts}=require('../.test-build/lib/approvalDirectory');
const originalFetch=global.fetch;
afterEach(()=>{global.fetch=originalFetch;delete process.env.LAMINARAUTH_DIRECTORY_URL;delete process.env.LAMINARAUTH_DIRECTORY_TOKEN;});
const owner={owner_identity:'Existing@example.com',project_count:1,generation_count:2,success_count:1,error_count:1,task_error_count:0,job_error_count:0,first_project_at:10,last_activity_at:20};
test('directory unions zero-project approved users with activity; revocation preserves history',()=>{
 const rows=mergeAdminAccounts([owner],{status:'available',observed_at:'now',emails:['existing@example.com','owen@example.com']});
 assert.equal(rows.length,2);assert.equal(rows[0].approval_status,'approved');assert.equal(rows[1].project_count,0);assert.equal(rows[1].last_activity_at,null);
 assert.equal(mergeAdminAccounts([owner],{status:'available',emails:[]})[0].approval_status,'not_approved');
 assert.equal(mergeAdminAccounts([owner],{status:'unavailable',emails:[]})[0].approval_status,'unknown');
 assert.equal(mergeAdminAccounts([],{status:'available',emails:['owen@example.com']})[0].approval_status,'approved');
});
test('directory requests are scoped, uncached and fresh; failed or malformed responses are unknown',async()=>{
 process.env.LAMINARAUTH_DIRECTORY_URL='http://directory/v1/approved-users';process.env.LAMINARAUTH_DIRECTORY_TOKEN='test-only';
 const valid={route_id:'stlhub-main',observed_at:new Date().toISOString(),users:[{email:'Owen@example.com',approval_status:'approved'}]};
 global.fetch=async(url,options)=>{assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');assert.equal(options.headers.Authorization,'Bearer test-only');return Response.json(valid);};
 assert.deepEqual((await readApprovalDirectory()).emails,['owen@example.com']);
 for(const body of [{...valid,route_id:'another-app'},{...valid,observed_at:new Date(Date.now()-61000).toISOString()},{...valid,users:[{email:'bad',approval_status:'approved'}]},{...valid,users:null}]){
  global.fetch=async()=>Response.json(body);assert.equal((await readApprovalDirectory()).status,'unavailable');
 }
 global.fetch=async()=>new Response('',{status:503});assert.equal((await readApprovalDirectory()).status,'unavailable');
 global.fetch=async()=>{throw new Error('timeout');};assert.equal((await readApprovalDirectory()).status,'unavailable');
 delete process.env.LAMINARAUTH_DIRECTORY_TOKEN;assert.equal((await readApprovalDirectory()).status,'unavailable');
});
