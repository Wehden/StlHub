const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), Module = require('node:module');
const build = path.resolve(__dirname, '../.test-build');
const resolve = Module._resolveFilename;
Module._resolveFilename = function(id, ...args) { return resolve.call(this, id.startsWith('@/') ? path.join(build, id.slice(2)) : id, ...args); };
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-queue-'));
process.env.STORAGE_ROOT = directory;
global.fetch = async () => { throw new Error('Unexpected network call'); };
const { db } = require('../.test-build/lib/db');
const q = require('../.test-build/lib/queries');
const queue = require('../.test-build/lib/buildTasks');
const generate = require('../.test-build/lib/generateTask');
const chat = require('../.test-build/lib/chatTask');
const image = require('../.test-build/lib/imageTask');
const client = require('../.test-build/lib/clientResponse');
const owner = 'karl@wehden.com';
const context = id => ({ params: Promise.resolve({ id }) });
const headers = email => ({ 'X-Laminarauth-Identity': email, 'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main' });
const request = (body = { method: 'auto' }, email = owner) => new Request('http://local', { method: 'POST', headers: headers(email), body: JSON.stringify(body) });
const project = () => q.createProject(owner, 'Queue fixture', 'qwen', 'A cube');
const stop = () => { clearInterval(global.__stlhubBuildWorker); global.__stlhubBuildWorker = undefined; };
after(() => { stop(); db.close(); Module._resolveFilename = resolve; fs.rmSync(directory, { recursive: true, force: true }); });

test('submission returns before inference, duplicate active request is reused, conflicting request is rejected', async () => {
  const p = project();
  let finish, calls = 0;
  generate.executeGenerate = async () => { calls++; await new Promise(r => { finish = r; }); return Response.json({ generation: { id: 'new-version' } }); };
  const response = await queue.enqueueBuildRequest(request(), p.id, 'generate');
  stop();
  assert.equal(response.status, 202);
  const { task } = await response.json();
  assert.equal(calls, 0);
  assert.equal(task.body, undefined);
  const duplicate = await queue.enqueueBuildRequest(request(), p.id, 'generate');
  stop();
  assert.equal((await duplicate.json()).task.id, task.id);
  assert.equal((await queue.enqueueBuildRequest(request({ method: 'generated-image' }), p.id, 'generate')).status, 409);
  const work = queue.runBuildTask();
  await new Promise(r => setImmediate(r));
  assert.equal(calls, 1);
  assert.equal(queue.listBuildTasks(p.id)[0].status, 'running');
  await queue.runBuildTask();
  assert.equal(calls, 1);
  finish(); await work;
  const done = queue.listBuildTasks(p.id)[0];
  assert.equal(done.status, 'done');
  assert.equal(JSON.parse(done.result).generation.id, 'new-version');
  assert.equal(db.prepare('SELECT body FROM build_tasks WHERE id = ?').get(task.id).body, '');
});

test('queue status is private and cannot be submitted or read by another owner', async () => {
  const p = project();
  assert.equal((await queue.enqueueBuildRequest(request({}, 'other@example.com'), p.id, 'chat')).status, 404);
  assert.equal((await queue.enqueueBuildRequest(new Request('http://local', { method:'POST', body:'{}' }), p.id, 'chat')).status, 401);
  const route = require('../.test-build/app/api/projects/[id]/tasks/route');
  assert.equal((await route.GET(new Request('http://local', { headers: headers('other@example.com') }), context(p.id))).status, 404);
  const response = await route.GET(new Request('http://local', { headers: headers(owner) }), context(p.id));
  stop();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /private, no-store/);
});

test('queued work resumes and a stale running request fails without being billed again', async () => {
  const p = project();
  await queue.enqueueBuildRequest(request({ message: 'explain this' }), p.id, 'chat'); stop();
  let calls = 0;
  chat.executeChat = async () => { calls++; return Response.json({ error: 'Provider unavailable (HTTP 503)' }, { status: 502 }); };
  await queue.runBuildTask();
  assert.equal(calls, 1);
  assert.equal(queue.listBuildTasks(p.id)[0].status, 'error');
  assert.match(queue.listBuildTasks(p.id)[0].error, /503/);
  const p2 = project();
  await queue.enqueueBuildRequest(request(), p2.id, 'generate'); stop();
  const task = queue.claimBuildTask();
  assert.equal(task.project_id, p2.id);
  queue.expireBuildTasks(Date.now() + 11 * 60_000);
  await queue.runBuildTask();
  assert.equal(queue.listBuildTasks(p2.id)[0].status, 'error');
  assert.match(queue.listBuildTasks(p2.id)[0].error, /no automatic retry/);
  assert.equal(calls, 1);
});

test('image bytes survive queuing and are cleared after execution', async () => {
  const p = project(), form = new FormData();
  form.append('image', new Blob(['image fixture'], { type: 'image/png' }), 'fixture.png');
  form.append('mode', 'trellis');
  const response = await queue.enqueueBuildRequest(new Request('http://local', { method:'POST', headers:headers(owner), body:form }), p.id, 'image');
  stop();
  assert.equal(response.status, 202);
  image.executeImage = async request => {
    const saved = await request.formData();
    assert.equal(await saved.get('image').text(), 'image fixture');
    assert.equal(saved.get('mode'), 'trellis');
    return Response.json({ job: { id: 'trellis-job' } }, { status:202 });
  };
  await queue.runBuildTask();
  assert.equal(queue.listBuildTasks(p.id)[0].status, 'done');
  assert.equal(JSON.parse(queue.listBuildTasks(p.id)[0].result).job.id, 'trellis-job');
});

test('HTTP, login, malformed response, and transport failures remain distinguishable', async () => {
  await assert.rejects(client.readApiResponse(new Response('<html>gateway</html>', { status:502 })), /HTTP 502/);
  await assert.rejects(client.readApiResponse(Response.json({ error:'Quota exhausted' }, { status:429 })), /Quota exhausted/);
  await assert.rejects(client.readApiResponse(new Response('', { status:401 })), /Sign in/);
  await assert.rejects(client.readApiResponse(new Response('<html>not json</html>')), /unexpected response/);
  assert.match(client.requestFailure(new TypeError('fetch failed')), /may still be running/);
  assert.deepEqual(await client.readApiResponse(Response.json({ task:{ id:'one' } }, { status:202 })), { task:{ id:'one' } });
});

test('disabled parametric requests do not enter the build queue', async () => {
  const p = project();
  const generateResponse = await queue.enqueueBuildRequest(request({method:'parametric'}),p.id,'generate');
  assert.equal(generateResponse.status,400);
  const form = new FormData();
  form.set('image',new File(['pixels'],'reference.png',{type:'image/png'}));
  form.set('mode','openscad');
  const imageResponse = await queue.enqueueBuildRequest(new Request('http://local',{method:'POST',headers:headers(owner),body:form}),p.id,'image');
  assert.equal(imageResponse.status,400);
  assert.equal(queue.listBuildTasks(p.id).length,0);
});

test('legacy parametric request is rejected without queueing an image build', async () => {
  const url = new URL('http://local/project/example?q=spacer&method=parametric');
  const p = project();
  const response = await queue.enqueueBuildRequest(request({method:url.searchParams.get('method'),message:url.searchParams.get('q')}),p.id,'generate');
  assert.equal(response.status,400);
  assert.match((await response.json()).error,/temporarily disabled/);
  assert.equal(queue.listBuildTasks(p.id).length,0);
});

test('queued candidate is visible only as a validated ID for its own project', async () => {
  const p = project(), other = project();
  db.prepare("INSERT INTO reference_sets (id, project_id, brief, status, created_at) VALUES ('set', ?, 'brief', 'ready', 1)").run(p.id);
  db.prepare("INSERT INTO reference_candidates(id, set_id, model, status, image, diagnostics) VALUES ('second', 'set', 'model', 'ready', ?, 'private diagnostics')").run(Buffer.from('private pixels'));
  const body = { method: 'generated-image', candidateId: 'second', message: 'private queue body' };
  const response = await queue.enqueueBuildRequest(request(body), p.id, 'generate');
  stop();
  assert.equal(response.status, 202);
  const route = require('../.test-build/app/api/projects/[id]/tasks/route');
  const result = await route.GET(new Request('http://local', { headers: headers(owner) }), context(p.id));
  stop();
  const data = await result.json();
  assert.equal(data.tasks[0].candidateId, 'second');
  assert.equal(data.brief, p.brief);
  assert.doesNotMatch(JSON.stringify(data), /private queue body|private pixels|private diagnostics/);
  assert.equal(Object.hasOwn(data.tasks[0], 'body'), false);
  db.prepare("UPDATE build_tasks SET status='running' WHERE project_id=?").run(p.id);
  assert.equal(queue.listBuildTasks(p.id)[0].candidateId, 'second');
  db.prepare("UPDATE build_tasks SET project_id=? WHERE project_id=?").run(other.id, p.id);
  assert.equal(queue.listBuildTasks(other.id)[0].candidateId, null);
});

test('paid chat draft must match the latest task, version and exact text', async () => {
  const p = project();
  const offer = { draftTaskId: 'chat-offer', method: 'generated-image', message: 'A blue birdhouse' };
  const submit = async body => {
    const result = await queue.enqueueBuildRequest(request(body), p.id, 'generate');
    stop();
    return result;
  };
  const insert = db.prepare("INSERT INTO build_tasks(id, project_id, kind, status, body, result, created_at, updated_at) VALUES (?, ?, 'chat', 'done', '', ?, 1, 2)");
  insert.run(offer.draftTaskId, p.id, JSON.stringify({ proposedBrief: offer.message }));
  assert.equal((await submit({ ...offer, message: 'Unrelated model' })).status, 409);
  insert.run('newer', p.id, '{}');
  assert.equal((await submit(offer)).status, 409);
  db.prepare("DELETE FROM build_tasks WHERE id='newer'").run();
  const version = q.addGeneration(p.id, '', true, false, null);
  assert.equal((await submit(offer)).status, 409);
  db.prepare("DELETE FROM generations WHERE id=?").run(version.id);
  const accepted = await submit(offer);
  assert.equal(accepted.status, 202);
  assert.equal((await (await submit(offer)).json()).task.id, (await accepted.json()).task.id);
  db.prepare("UPDATE build_tasks SET status='done', body='' WHERE project_id=?").run(p.id);
  assert.equal((await submit(offer)).status, 409);
  assert.equal(queue.listBuildTasks(p.id).length, 2);
});
