const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),Module=require('node:module');
const root=path.resolve(__dirname,'../.test-build'),resolve=Module._resolveFilename;
Module._resolveFilename=function(id,...args){return resolve.call(this,id.startsWith('@/')?path.join(root,id.slice(2)):id,...args);};
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stlhub-choices-'));
process.env.STORAGE_ROOT=dir;
let unexpectedCalls=0;
global.fetch=async()=>{unexpectedCalls++;throw new Error('No network in regression tests');};
const {db}=require('../.test-build/lib/db'),q=require('../.test-build/lib/queries');
const images=require('../.test-build/lib/imagegen'),trellis=require('../.test-build/lib/trellisJob');
const choices=require('../.test-build/lib/referenceChoices');
const owner='karl@wehden.com';
const project=()=>q.createProject(owner,'Choices','auto','A sea donkey');
const request=(who=owner)=>new Request('http://local',{headers:{'X-Laminarauth-Identity':who,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'}});
let calls=[],jobs=0,submitted;
images.generateReferenceImage=async(brief,model,context,history)=>{calls.push({brief,model,context,history});if(model===choices.REFERENCE_MODELS[1])throw new Error('Provider unavailable');return {bytes:Buffer.from('png-'+model),model,note:'A proposal'};};
trellis.startTrellisJob=async(id,image,filename,options)=>{jobs++;submitted={id,image,filename,options};return {id:'saved-job',status:'queued'};};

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
  assert.equal(submitted.options.prompt,'Original brief');
  assert.equal(submitted.options.referenceModel,c.model);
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
  const before=db.prepare('SELECT total_changes() AS n').get(), started=jobs;
  for (const [req, params, status] of [
    [request('someone@example.com'), context, 404],
    [new Request('http://local'), context, 401],
    [request(), {params:Promise.resolve({id:other.id,candidateId:c.id})}, 404],
    [request(), {params:Promise.resolve({id:p.id,candidateId:set.candidates[1].id})}, 404],
    [request(), {params:Promise.resolve({id:p.id,candidateId:'missing'})}, 404],
  ]) {
    const denied=await route.GET(req,params);
    assert.equal(denied.status,status);
    assert.match(denied.headers.get('Cache-Control'),/private, no-store/);
  }
  const response=await route.GET(request(),context);
  assert.equal(response.status,200);assert.equal(response.headers.get('Cache-Control'),'private, no-store');
  assert.equal(response.headers.get('Content-Type'),'image/png');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from('png-'+c.model));
  assert.equal((await choices.selectReferenceCandidate(other.id,c.id)).status,404);
  assert.deepEqual(db.prepare('SELECT total_changes() AS n').get(),before);
  assert.equal(jobs,started);
  assert.equal(unexpectedCalls,0);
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
  assert.match(html,/Build this image/);assert.match(html,/Provider unavailable/);assert.match(html,/google\/a/);assert.match(html,/single 3D build/);
});
after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
