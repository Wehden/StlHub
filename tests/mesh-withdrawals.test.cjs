const { test, after, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), Module=require("node:module");
const build=path.resolve(__dirname, "../.test-build");
const resolve=Module._resolveFilename;
Module._resolveFilename=function(name,...args){
  return resolve.call(this,name.startsWith("@/") ? path.join(build,name.slice(2)) : name,...args);
};
const root=fs.mkdtempSync(path.join(os.tmpdir(),"stl-withdraw-"));
const owner="fixture@example.invalid", admin="admin@example.invalid";
process.env.STORAGE_ROOT=root;
process.env.ADMIN_IDENTITIES=admin;
process.env.MESH_SERVICE_URL="http://127.0.0.1:9";
process.env.RELEASE_CONTROL_TOKEN=crypto.randomUUID();
const { db }=require("../.test-build/lib/db");
const q=require("../.test-build/lib/queries");
const trellis=require("../.test-build/lib/trellisJob");
const { referencePath }=require("../.test-build/lib/storage");
const { deliverWithdrawals }=require("../.test-build/lib/meshWithdrawals");
const { setReleaseDrain, releaseActivity }=require("../.test-build/lib/releaseControl");
const projects=require("../.test-build/app/api/projects/[id]/route");
const users=require("../.test-build/app/api/admin/users/[identity]/route");
const release=require("../.test-build/app/api/internal/release/route");
const originalFetch=global.fetch;
afterEach(()=>{
  clearInterval(global.__stlhubJobWatcher);
  global.__stlhubJobWatcher=undefined;
  global.fetch=originalFetch;
  db.exec("DROP TRIGGER IF EXISTS fail_insert; DELETE FROM mesh_withdrawals; DELETE FROM projects; DELETE FROM release_control");
});
after(()=>{db.close(); Module._resolveFilename=resolve; fs.rmSync(root,{recursive:true,force:true});});

function request(identity,body) {
  return new Request("http://localhost",{method:"DELETE",headers:{
    "X-Laminarauth-Identity":identity,"X-Laminarauth-Identity-Kind":"email","X-Laminarauth-Route":"stlhub-main"
  },body});
}
function remove(id){return projects.DELETE(request(owner),{params:Promise.resolve({id})});}
async function status(){
  return (await release.GET(new Request("http://localhost",{headers:{authorization:"Bearer "+process.env.RELEASE_CONTROL_TOKEN}}))).json();
}
const capability={withdrawal_version:1};
const activity={...capability,active:0,uncollected:0,recovery_held:false};
const receipt=id=>({...capability,withdrawn:true,job_id:id});
function seed(){
  const p=q.createProject(owner,"fixture");
  const {id}=q.createJob(p.id,"trellis");
  q.updateJob(id,{remote_job_id:id});
  fs.writeFileSync(referencePath(id),"image");
  return {project:p.id,id};
}

test("delayed submission cannot lose its registered ID or return a deleted job",async t=>{
  const {id:project}=q.createProject(owner,"delayed");
  const write=fs.writeFileSync;
  const gate=Promise.withResolvers();
  const calls=[];
  t.mock.method(fs,"writeFileSync",(file,...args)=>{
    assert.equal(db.inTransaction,true);
    write(file,...args);
  });
  global.fetch=async(url,init)=>{
    calls.push([new URL(url).pathname,init?.method]);
    if(url.endsWith("/jobs")) return gate.promise;
    if(url.endsWith("/activity")) return Response.json(activity);
    if(init.method==="DELETE") return Response.json({...capability,ok:true});
    assert.equal(init.method,"POST");
    assert.equal(init.body,undefined);
    assert.equal(q.getProject(project),undefined);
    assert.equal(releaseActivity().withdrawals,1);
    return Response.json(receipt(new URL(url).pathname.split("/")[2]));
  };
  const pending=trellis.startTrellisJob(project,Buffer.from("image"),"input.png");
  const [j]=q.listJobs(project);
  assert.equal(j.id,j.remote_job_id);
  assert.equal((await remove(project)).status,200);
  gate.resolve(Response.json({job_id:j.id}));
  assert.equal(await pending,null);
  assert.equal(await trellis.startTrellisJob(project,Buffer.from("late"),"input.png"),null);
  assert.equal(releaseActivity().withdrawals,0);
  assert.equal(fs.existsSync(referencePath(j.id)),false);
  assert.deepEqual(calls,[["/jobs","POST"],["/activity",undefined],["/jobs/"+j.id,"DELETE"],["/jobs/"+j.id+"/withdraw","POST"]]);
});

test("incompatible service, failed preflight and local rollback do not commit withdrawal",async()=>{
  const {project,id}=seed();
  const calls=[];
  let supported=false,preflight=false;
  global.fetch=async(url,init)=>{
    calls.push(init.method);
    if(url.endsWith("/activity")) return Response.json(supported?activity:{active:0});
    if(init.method==="DELETE") return Response.json(preflight ? {ok:true,...capability} : {ok:true});
    throw Error("unexpected POST");
  };
  assert.equal((await remove(project)).status,503);
  assert.deepEqual(calls,[undefined]);
  supported=true;
  assert.equal((await remove(project)).status,503);
  preflight=true;
  db.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON mesh_withdrawals BEGIN SELECT RAISE(ABORT, 'stop'); END");
  assert.equal((await remove(project)).status,503);
  assert.ok(q.getProject(project) && q.getJob(id));
  assert.equal(fs.readFileSync(referencePath(id),"utf8"),"image");
  assert.equal(calls.includes("POST"),false);
  assert.equal(releaseActivity().withdrawals,0);
});

test("lost or mismatched delivery keeps deletion pending and prevents release",async()=>{
  const {project,id}=seed();
  const replies=[()=>{throw Error("lost");},()=>Response.json(receipt("wrong")),
    ()=>Response.json({...receipt(id),withdrawal_version:2}),()=>Response.json({ok:true}),
    ()=>Response.json(receipt(id),{status:202}),()=>new Response("",{status:404}),()=>Response.json(receipt(id))];
  global.fetch=async(url,init)=>{
    if(url.endsWith("/activity")) return Response.json(activity);
    if(init.method==="DELETE") return Response.json({...capability,ok:true});
    return replies.shift()();
  };
  const result=await remove(project);
  assert.equal(result.status,202);
  assert.deepEqual(await result.json(),{ok:true,cleanupPending:true});
  assert.equal((await remove(project)).status,404);
  setReleaseDrain("test",true);
  while(replies.length) {
    const s=await status();
    assert.equal(s.withdrawals,1);
    assert.equal(s.ready,false);
    db.prepare("UPDATE mesh_withdrawals SET retry_at = 0").run();
    await deliverWithdrawals();
  }
  assert.equal((await status()).ready,true);
});

test("a concurrent owner deletion cannot be counted as a completed admin withdrawal",async()=>{
  const rows=[seed(),seed()];
  const [first,second]=q.listProjectIdsForIdentity(owner).map(key=>rows.find(row=>row.project===key));
  const entered=Promise.withResolvers(),go=Promise.withResolvers();
  global.fetch=async(url,init)=>{
    if(url.endsWith("/activity")) return Response.json(activity);
    if(init.method==="DELETE"){
      if(url.endsWith(first.id)){entered.resolve();await go.promise;}
      return Response.json({...capability,ok:true});
    }
    if(url.includes(second.id)) throw Error("pending");
    return Response.json(receipt(first.id));
  };
  const bulk=users.DELETE(request(admin,JSON.stringify({confirmIdentity:owner})),{params:Promise.resolve({identity:owner})});
  await entered.promise;
  assert.equal((await remove(second.project)).status,202);
  go.resolve();
  const answer=await (await bulk).json();
  assert.equal(answer.deleted,1);
  assert.equal(answer.unavailable,1);
  assert.equal(releaseActivity().withdrawals,1);
});

test("the release drain waits for a compatible worker and explicit idle evidence",async()=>{
  setReleaseDrain("rollout",true);
  for(const body of [{}, {active:0,uncollected:0,recovery_held:false}, {...activity,active:1},
    {...activity,recovery_held:true},{...activity,uncollected:1},capability,activity]){
    global.fetch=async()=>Response.json(body);
    assert.equal((await status()).ready,body===activity);
  }
});

test("a failed delivery cannot starve a backlog",async()=>{
  const keys=Array.from({length:13},()=>crypto.randomUUID());
  for(const id of keys)
    db.prepare("INSERT INTO mesh_withdrawals(remote_id, created_at) VALUES(?,?)").run(id,Date.now());
  const calls=[];
  global.fetch=async url=>{
    const key=new URL(url).pathname.split("/")[2];
    calls.push(key);
    if(key===keys[0]) throw Error("pending");
    return Response.json(receipt(key));
  };
  await deliverWithdrawals();
  assert.equal(releaseActivity().withdrawals,6);
  await deliverWithdrawals();
  assert.deepEqual(calls,keys);
  assert.deepEqual(db.prepare("SELECT remote_id FROM mesh_withdrawals").all(),[{remote_id:keys[0]}]);
});
