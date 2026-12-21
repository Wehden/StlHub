const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),Module=require('node:module');
const root=path.resolve(__dirname,'../.test-build'),resolve=Module._resolveFilename;
Module._resolveFilename=function(id,...args){return resolve.call(this,id.startsWith('@/')?path.join(root,id.slice(2)):id,...args);};
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stlhub-choices-'));
process.env.STORAGE_ROOT=dir;
global.fetch=async()=>{throw new Error('No network in regression tests');};
const {db}=require('../.test-build/lib/db'),q=require('../.test-build/lib/queries');
const images=require('../.test-build/lib/imagegen'),mesh=require('../.test-build/lib/mesh');
const choices=require('../.test-build/lib/referenceChoices');
const owner='karl@wehden.com';
const project=()=>q.createProject(owner,'Choices','auto','A sea donkey');
const request=(who=owner)=>new Request('http://local',{headers:{'X-Laminarauth-Identity':who,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'}});
let calls=[],jobs=0,submitted;
images.generateReferenceImage=async(brief,model,context,history)=>{calls.push({brief,model,context,history});if(model===choices.REFERENCE_MODELS[1])throw new Error('Provider unavailable');return {bytes:Buffer.from('png-'+model),model,note:'A proposal'};};
mesh.submitTrellisJob=async(image,filename,options,id)=>{
  jobs++;
  submitted={id,image,filename,options};
  return {job_id:id};
};

test('three different models share complete context; failures persist and no GPU starts before selection',async()=>{
  const p=project(),before=jobs;
  calls=[];
  const result=await choices.generateReferenceChoices(p.id,'Original brief',{projectBrief:'Requirements'},[{role:'user',content:'Keep fins'}]);
  assert.deepEqual(calls.map(c=>c.model),[...choices.REFERENCE_MODELS]);
  for(const c of calls){assert.equal(c.brief,'Original brief');assert.equal(c.context.projectBrief,'Requirements');assert.equal(c.history[0].content,'Keep fins');}
  assert.equal(jobs,before);
  assert.equal(result.candidates.filter(c=>c.status==='ready').length,2);
  assert.equal(result.candidates[1].error,'Provider unavailable');
  assert.deepEqual(choices.listReferenceSets(p.id)[0],result);
  assert.equal(JSON.stringify(result).includes('png-'),false);
  q.setProjectBrief(p.id,'Changed later');
  const c=result.candidates[0];
  assert.equal((await choices.selectReferenceCandidate(p.id,c.id)).status,202);
  assert.equal(jobs,before+1);
  assert.equal(q.getJob(submitted.id).prompt,'Original brief');
  assert.equal(q.getJob(submitted.id).reference_model,c.model);
  assert.equal(submitted.image.toString(),'png-'+c.model);
  assert.equal((await choices.selectReferenceCandidate(p.id,c.id)).status,200);
  assert.equal((await choices.selectReferenceCandidate(p.id,result.candidates[2].id)).status,409);
  assert.equal(jobs,before+1);
});

test('candidate image reads and selection are isolated by project and owner',async()=>{
  const p=project(),other=project();
  const set=await choices.generateReferenceChoices(p.id,'brief',{},[]),c=set.candidates[0];
  const route=require('../.test-build/app/api/projects/[id]/references/[candidateId]/route');
  const context={params:Promise.resolve({id:p.id,candidateId:c.id})};
  assert.equal((await route.GET(request('someone@example.com'),context)).status,404);
  assert.equal((await route.GET(new Request('http://local'),context)).status,401);
  const response=await route.GET(request(),context);
  assert.equal(response.status,200);assert.equal(response.headers.get('Cache-Control'),'private, no-store');
  assert.equal((await choices.selectReferenceCandidate(other.id,c.id)).status,404);
  q.deleteProject(p.id);
  assert.equal(db.prepare('SELECT count(*) n FROM reference_candidates WHERE set_id=?').get(set.id).n,0);
});

test('task progress exposes only owned reference metadata',async()=>{
  const p=project();
  const set=await choices.generateReferenceChoices(p.id,'brief',{},[]);
  const route=require('../.test-build/app/api/projects/[id]/tasks/route');
  const context={params:Promise.resolve({id:p.id})};
  assert.equal((await route.GET(request('someone@example.com'),context)).status,404);
  assert.equal((await route.GET(new Request('http://local'),context)).status,401);
  const response=await route.GET(request(),context);
  assert.equal(response.headers.get('Cache-Control'),'private, no-store, max-age=0');
  const data=await response.json();
  assert.deepEqual(data.referenceSets,[set]);
  for(const candidate of data.referenceSets[0].candidates) {
    assert.equal('image' in candidate,false);
    assert.equal('diagnostics' in candidate,false);
  }
});

test('a recorded but interrupted selection never submits another GPU job',async()=>{
  const p=project(),set=await choices.generateReferenceChoices(p.id,'brief',{},[]),c=set.candidates[0],before=jobs;
  db.prepare("UPDATE reference_sets SET selected_id=?, status='starting' WHERE id=?").run(c.id,set.id);
  assert.equal((await choices.selectReferenceCandidate(p.id,c.id)).status,409);
  assert.equal(jobs,before);
});

test('expired image work keeps completed candidates and exposes interrupted calls without retry',()=>{
  const p=project();
  db.prepare("INSERT INTO reference_sets(id,project_id,brief,created_at) VALUES ('interrupted',?,'brief',0)").run(p.id);
  db.prepare("INSERT INTO reference_candidates(id,set_id,model) VALUES ('pending','interrupted','google/model')").run();
  require('../.test-build/lib/buildTasks').expireBuildTasks();
  assert.equal(choices.listReferenceSets(p.id)[0].status,'ready');
  assert.match(choices.listReferenceSets(p.id)[0].candidates[0].error,/interrupted/);
});

test('comparison presents model attribution, errors, and explicit build controls',()=>{
  const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
  const View=require('../.test-build/components/ReferenceChoices').default;
  const html=renderToStaticMarkup(React.createElement(View,{projectId:'p',sets:[{id:'s',brief:'A donkey',status:'ready',candidates:[{id:'a',model:'google/a',status:'ready'},{id:'b',model:'openai/b',status:'error',error:'Provider unavailable'}]}],busy:false,onSelect:()=>{}}));
  assert.match(html,/Build 3D from image 1/);assert.match(html,/Provider unavailable/);assert.match(html,/google\/a/);assert.match(html,/Choose one image to build/);
  assert.match(html,/Longest side ≈ 60 mm/);
});
after(()=>{clearInterval(global.__stlhubJobWatcher);db.close();fs.rmSync(dir,{recursive:true,force:true});});

test('commit the selection and the registered ID before dispatch and replay only the link',async t=>{
  const Database=require('better-sqlite3');
  const reader=new Database(path.join(dir,'app.db'),{readonly:true});
  t.after(()=>reader.close());
  const p=project(),set=await choices.generateReferenceChoices(p.id,'picked brief',{},[]);
  const [a,,b]=set.candidates;
  const hold=Promise.withResolvers();
  const posts=[];
  t.mock.method(mesh,'submitTrellisJob',async(image,filename,options,id)=>{
    const row=reader.prepare(`SELECT s.status,s.selected_id,s.job_id,j.remote_job_id,j.mesh_submission_json
      FROM reference_sets s LEFT JOIN jobs j ON s.job_id=j.id AND s.project_id=j.project_id WHERE s.id=?`).get(set.id);
    posts.push({id,row,transaction:db.inTransaction,saved:fs.readFileSync(path.join(dir,'references',id+'.png'),'utf8')});
    await hold.promise;
    throw Error('lost receipt');
  });
  const pending=choices.selectReferenceCandidate(p.id,a.id);
  try {
    const id=q.listJobs(p.id)[0].id;
    assert.deepEqual(posts,[{id,row:{status:'selected',selected_id:a.id,job_id:id,remote_job_id:id,
      mesh_submission_json:JSON.stringify({filename:'selected-reference.png',options:{}})},transaction:false,saved:'png-'+a.model}]);
    const same=await choices.selectReferenceCandidate(p.id,a.id);
    assert.equal(same.status,200);
    assert.equal((await same.json()).jobId,id);
    assert.equal((await choices.selectReferenceCandidate(p.id,b.id)).status,409);
    assert.equal(posts.length,1);
  }finally{
    hold.resolve();
    await pending;
  }
  assert.equal(q.listJobs(p.id).length,1);
  assert.match(q.listJobs(p.id)[0].stage,/confirming/);
  assert.equal((await choices.selectReferenceCandidate(p.id,a.id)).status,200);
  assert.equal(posts.length,1);
});

test('a failed local write or link leaves the original choices intact with no job',async t=>{
  const p=project(),set=await choices.generateReferenceChoices(p.id,'brief',{},[]),before=jobs;
  const refs=path.join(dir,'references'),files=fs.readdirSync(refs);
  const select=()=>choices.selectReferenceCandidate(p.id,set.candidates[0].id);
  const unchanged=()=>{
    assert.equal(jobs,before);
    assert.deepEqual(q.listJobs(p.id),[]);
    assert.deepEqual(choices.listReferenceSets(p.id),[set]);
    assert.deepEqual(fs.readdirSync(refs),files);
  };
  const write=fs.writeFileSync;
  t.mock.method(fs,'writeFileSync',(file,...args)=>{
    write(file,...args);
    throw Error('disk error after write');
  });
  try{assert.equal((await select()).status,503)}finally{t.mock.restoreAll()}
  unchanged();
  db.exec(`CREATE TRIGGER fail_reference BEFORE UPDATE OF job_id ON reference_sets
    BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
  try{assert.equal((await select()).status,503)}finally{db.exec('DROP TRIGGER fail_reference')}
  unchanged();
  assert.equal((await select()).status,202);
  assert.equal(jobs,before+1);
});

test('an expired worker cannot take a selection even when the same candidate is still ready',async()=>{
  const p=project(),set=await choices.generateReferenceChoices(p.id,'brief',{},[]),before=jobs;
  const [a,,b]=set.candidates;
  db.prepare(`INSERT INTO build_tasks(id,project_id,kind,status,body,created_at,updated_at)
    VALUES('stale',?,'generate','running',?,1,1)`).run(p.id,JSON.stringify({candidateId:a.id}));
  assert.equal((await choices.selectReferenceCandidate(p.id,b.id,'stale')).status,409);
  require('../.test-build/lib/buildTasks').expireBuildTasks();
  assert.equal((await choices.selectReferenceCandidate(p.id,a.id,'stale')).status,409);
  assert.equal(jobs,before);
  assert.deepEqual(choices.listReferenceSets(p.id),[set]);
  assert.equal((await choices.selectReferenceCandidate(p.id,b.id)).status,202);
  assert.equal(jobs,before+1);
});

test('a legacy link never returns an unrelated job id or starts another job',async()=>{
  const p=project(),set=await choices.generateReferenceChoices(p.id,'brief',{},[]),before=jobs;
  const c=set.candidates[0],other=q.createJob(project().id,'trellis');
  db.prepare("UPDATE reference_sets SET selected_id=?,job_id=?,status='selected' WHERE id=?").run(c.id,other.id,set.id);
  const response=await choices.selectReferenceCandidate(p.id,c.id);
  assert.equal(response.status,409);
  assert.equal(JSON.stringify(await response.json()).includes(other.id),false);
  assert.equal(jobs,before);
});

test('the full project response cannot lose a job as selection finishes between reads',async t=>{
  const p=project(),set=await choices.generateReferenceChoices(p.id,'brief',{},[]);
  const [c]=set.candidates;
  db.prepare(`INSERT INTO build_tasks(id,project_id,kind,status,body,created_at,updated_at)
    VALUES('snapshot',?,'generate','running',?,1,1)`).run(p.id,JSON.stringify({candidateId:c.id}));
  const writer=new (require('better-sqlite3'))(path.join(dir,'app.db'));
  t.after(()=>writer.close());
  const route=require('../.test-build/app/api/projects/[id]/route');
  const read=async()=> (await route.GET(request(),{params:Promise.resolve({id:p.id})})).json();
  const jobs=q.listJobs;
  let finished=false;
  t.mock.method(q,'listJobs',id=>{
    const rows=jobs(id);
    if(id===p.id&&!finished) {
      writer.transaction(()=>{
        writer.prepare(`INSERT INTO jobs(id,project_id,kind,status,remote_job_id,created_at,updated_at)
          VALUES('snap-job',?,'trellis','queued','snap-job',2,2)`).run(id);
        writer.prepare(`UPDATE reference_sets SET selected_id=?,job_id='snap-job',status='selected'
          WHERE id=?`).run(c.id,set.id);
        writer.prepare("UPDATE build_tasks SET status='done',body='' WHERE id='snapshot'").run();
      }).immediate();
      finished=true;
    }
    return rows;
  });
  t.mock.method(require('../.test-build/lib/design'),'modelAvailability',async()=>{
    assert.equal(db.inTransaction,false);
    return [];
  });
  const before=await read();
  assert.equal(finished,true);
  assert.deepEqual(before.jobs,[]);
  assert.equal(before.tasks[0].status,'running');
  assert.equal(before.referenceSets[0].job_id,null);
  const after=await read();
  assert.equal(after.tasks[0].status,'done');
  assert.equal(after.referenceSets[0].job_id,'snap-job');
  assert.equal(after.jobs[0].id,'snap-job');
});
