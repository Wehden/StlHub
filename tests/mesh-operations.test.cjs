const { test, after } = require("node:test");
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  Module = require("node:module");
const build = path.resolve(__dirname, "../.test-build"),
  resolve = Module._resolveFilename;
Module._resolveFilename = function (id, ...args) {
  return resolve.call(
    this,
    id.startsWith("@/") ? path.join(build, id.slice(2)) : id,
    ...args,
  );
};
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "stlhub-edit-"));
process.env.STORAGE_ROOT = directory;
const q = require("../.test-build/lib/queries"),
  { db } = require("../.test-build/lib/db"),
  storage = require("../.test-build/lib/storage");
const mesh = require("../.test-build/lib/mesh");
const realOperateMesh = mesh.operateMesh;
require("../.test-build/lib/openscad").renderStlThumbnail = () => false;
const report = {
  operation: "smooth",
  strength: "medium",
  watertight: true,
  can_save: true,
  material_change: false,
  warnings: [],
  details: [],
  faces_in: 12,
  faces_out: 12,
  p95_displacement_mm: 0.01,
  max_displacement_mm: 0.1,
  volume_change_pct: 0,
};
let calls = 0;
let unexpectedCalls = 0;
global.fetch = async () => { unexpectedCalls++; throw Error("Unexpected network call"); };
mesh.operateMesh = async () => {
  calls++;
  return {
    stl: Buffer.from("edited").toString("base64"),
    source_stl: Buffer.from("original").toString("base64"),
    report: { ...report },
  };
};
const api = require("../.test-build/app/api/projects/[id]/mesh/route");
function req(owner, body, query = "") {
  return new Request("http://local/mesh" + query, {
    method: body ? "POST" : "GET",
    headers: {
      "X-Laminarauth-Identity": owner,
      "X-Laminarauth-Identity-Kind": "email",
      "X-Laminarauth-Route": "stlhub-main",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
const ctx = (id) => ({ params: Promise.resolve({ id }) });
function seed(owner = "owner@example.com") {
  const p = q.createProject(owner, "mesh", "qwen", "creature");
  const g = q.addGeneration(
    p.id,
    "",
    true,
    false,
    null,
    undefined,
    "trellis",
    "uploaded-image",
  );
  fs.writeFileSync(storage.stlPath(g.id), "original");
  return { p, g, owner };
}
function checked(response, status) {
  assert.equal(response.status, status);
  assert.match(response.headers.get("Cache-Control"), /private, no-store/);
  assert.equal(require("../.test-build/lib/releaseControl").releaseActivity().admissions, 0);
  assert.equal(unexpectedCalls, 0);
  return response;
}
function preserved({ p, g, owner }, count = 1) {
  assert.equal(q.getGenerations(p.id).length, count);
  assert.equal(q.getProject(p.id).owner_identity, owner);
  assert.equal(q.getGeneration(g.id).project_id, p.id);
  assert.equal(fs.readFileSync(storage.stlPath(g.id), "utf8"), "original");
}
after(() => {
  db.close();
  Module._resolveFilename = resolve;
  fs.rmSync(directory, { recursive: true, force: true });
});
test("preview does not create a version; saving is separate, idempotent and preserves its parent", async () => {
  const fixture = seed();
  const { p, g, owner } = fixture;
  const response = await api.POST(req(owner, { generationId: g.id, operation: "smooth" }), ctx(p.id));
  const { preview } = await checked(response, 200).json();
  preserved(fixture);
  for (const [query, bytes] of [["&original=1", "original"], ["", "edited"]]) {
    const download = await api.GET(req(owner, null, `?preview=${preview.id}${query}`), ctx(p.id));
    checked(download, 200);
    assert.equal(download.headers.get("Content-Type"), "model/stl");
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), Buffer.from(bytes));
    preserved(fixture);
  }
  const save = () => api.POST(req(owner, { previewId: preview.id }), ctx(p.id));
  const saved = await checked(await save(), 200).json();
  assert.equal(saved.generation.parent_generation_id, g.id);
  assert.equal(fs.readFileSync(storage.stlPath(saved.generation.id), "utf8"), "edited");
  preserved(fixture, 2);
  const duplicate = await checked(await save(), 200).json();
  assert.equal(duplicate.generation.id, saved.generation.id);
  preserved(fixture, 2);
});
test("cross-owner preview, save and download refuse before mesh work", async () => {
  const fixture = seed(), other = seed("other@example.com");
  const { p, g, owner } = fixture;
  const prior = calls;
  const before = db.prepare("SELECT total_changes() AS n").get();
  checked(await api.POST(req(other.owner, { generationId: g.id, operation: "repair" }), ctx(p.id)), 404);
  preserved(fixture);
  checked(await api.POST(req(other.owner, { previewId: "anything" }), ctx(p.id)), 404);
  preserved(fixture);
  checked(await api.GET(req(other.owner, null, "?preview=anything"), ctx(p.id)), 404);
  preserved(fixture);
  assert.deepEqual(db.prepare("SELECT total_changes() AS n").get(), before);
  for (const generationId of [other.g.id, "missing"]) {
    checked(await api.POST(req(owner, { generationId, operation: "repair" }), ctx(p.id)), 422);
    preserved(fixture);
    preserved(other);
  }
  assert.equal(calls, prior);
});
test("material changes require explicit acknowledgement when saving", async () => {
  const fixture = seed();
  const { p, g, owner } = fixture;
  report.material_change = true;
  try {
    const response = await api.POST(req(owner, { generationId: g.id, operation: "smooth" }), ctx(p.id));
    const { preview } = await checked(response, 200).json();
    preserved(fixture);
    checked(await api.POST(req(owner, { previewId: preview.id }), ctx(p.id)), 422);
    preserved(fixture);
    checked(await api.POST(req(owner, { previewId: preview.id, acceptMaterialChange: true }), ctx(p.id)), 200);
    preserved(fixture, 2);
  } finally { report.material_change = false; }
});
test("deletion during processing publishes no orphan preview", async () => {
  const { p, g, owner } = seed();
  const original = mesh.operateMesh;
  mesh.operateMesh = async () => {
    q.deleteProject(p.id);
    return { stl: "", source_stl: "", report };
  };
  try {
    assert.equal(
      (
        await api.POST(
          req(owner, { generationId: g.id, operation: "smooth" }),
          ctx(p.id),
        )
      ).status,
      422,
    );
    assert.equal(fs.existsSync(storage.editDirectory(p.id)), false);
  } finally {
    mesh.operateMesh = original;
  }
});
test("chat targets selected version and sends smoothing to mesh preview without SCAD", async () => {
  const { p, g, owner } = seed();
  require("../.test-build/lib/llm").routeMeshChat = async () => "smooth-light";
  require("../.test-build/lib/design").runDesign = () => {
    throw Error("SCAD must not run");
  };
  const chat = { POST: require("../.test-build/lib/chatTask").executeChat };
  const response = await chat.POST(
    req(owner, { message: "smooth this lightly", generationId: g.id }),
    ctx(p.id),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.preview.parent, g.id);
  assert.equal(body.generation, null);
  assert.equal(q.getGenerations(p.id).length, 1);
});

test("incomplete repairs cannot be saved and expired previews cannot be read", async () => {
  const fixture = seed();
  const { p, g, owner } = fixture;
  report.can_save = false;
  const response = await api.POST(req(owner, { generationId: g.id, operation: "smooth" }), ctx(p.id));
  report.can_save = true;
  const { preview } = await checked(response, 200).json();
  preserved(fixture);
  checked(await api.POST(req(owner, { previewId: preview.id, acceptMaterialChange: true }), ctx(p.id)), 422);
  preserved(fixture);
  const file = path.join(storage.editDirectory(p.id), preview.id + ".json");
  fs.writeFileSync(file, JSON.stringify({ ...preview, created: 0 }));
  checked(await api.GET(req(owner, null, "?preview=" + preview.id), ctx(p.id)), 404);
  preserved(fixture);
});

test("original surface is used only when archived for the selected version", async () => {
  const { p, g, owner } = seed();
  assert.equal(
    (
      await api.POST(
        req(owner, { generationId: g.id, operation: "smooth", original: true }),
        ctx(p.id),
      )
    ).status,
    422,
  );
  fs.mkdirSync(storage.RAW_DIR, { recursive: true });
  fs.writeFileSync(storage.originalPath(g.id), "raw glb");
  q.setMeshMetadata(g.id, { raw: true });
  const original = mesh.operateMesh;
  mesh.operateMesh = async (bytes, filename) => {
    assert.equal(bytes.toString(), "raw glb");
    assert.equal(filename, "original.glb");
    return { stl: "", source_stl: "", report };
  };
  try {
    const r = await api.POST(
      req(owner, { generationId: g.id, operation: "smooth", original: true }),
      ctx(p.id),
    );
    assert.equal(r.status, 200);
    assert.equal((await r.json()).preview.original, true);
  } finally {
    mesh.operateMesh = original;
  }
});

test('original download distinguishes terminal absence from retryable failures', async () => {
  const fetch = global.fetch;
  try {
    for (const status of [404,410]) {
      global.fetch=async()=>new Response('',{status});
      assert.equal(await mesh.fetchOriginalMesh('job'),null);
    }
    for (const status of [409,429,500,503]) {
      global.fetch=async()=>new Response('',{status});
      await assert.rejects(mesh.fetchOriginalMesh('job'));
    }
    global.fetch=async()=>{throw Error('timeout')};
    await assert.rejects(mesh.fetchOriginalMesh('job'));
  } finally {global.fetch=fetch}
});

test('transient original failure leaves job active and the next poll archives it once', async t => {
  const ack = t.mock.method(mesh, 'acknowledgeRemoteJob', async () => {});
  const {p}=seed(); const job=q.createJob(p.id,'trellis');q.updateJob(job.id,{remote_job_id:'remote'});
  const original={get:mesh.getRemoteJob,stl:mesh.fetchJobStl,raw:mesh.fetchOriginalMesh,interval:global.setInterval};
  let tick,attempts=0;
  mesh.getRemoteJob=async()=>({status:'done',report:null});mesh.fetchJobStl=async()=>Buffer.from('stl');
  mesh.fetchOriginalMesh=async()=>{if(++attempts===1)throw Error('temporary 503');return Buffer.from('glb')};
  require('../.test-build/lib/enrich').enrichInBackground=()=>{};
  global.setInterval=callback=>{tick=callback;return {unref(){}}};
  try {
    require('../.test-build/lib/trellisJob').ensureWatcher();
    tick();for(let i=0;i<10;i++)await new Promise(setImmediate);
    assert.notEqual(q.getJob(job.id).status,'done');assert.equal(q.getGenerations(p.id).length,1);
    tick();for(let i=0;i<10;i++)await new Promise(setImmediate);
    const done=q.getJob(job.id);assert.equal(done.status,'done');
    assert.equal(q.getGeneration(done.generation_id).raw_available,1);
    assert.equal(fs.readFileSync(storage.originalPath(done.generation_id),'utf8'),'glb');
    tick();for(let i=0;i<10;i++)await new Promise(setImmediate);
    assert.equal(q.getGenerations(p.id).length,2);
    assert.deepEqual(ack.mock.calls.map(call => call.arguments), [['remote']]);
  } finally {mesh.getRemoteJob=original.get;mesh.fetchJobStl=original.stl;mesh.fetchOriginalMesh=original.raw;global.setInterval=original.interval;delete global.__stlhubJobWatcher}
});

test("async thumbnail rendering keeps duplicate saves idempotent and handles deletion", async () => {
  const renderer = require('../.test-build/lib/openscad');
  const original = renderer.renderStlThumbnail;
  try {
    for (const deleted of [false, true]) {
      const {p,g,owner} = seed();
      const {preview} = await (await api.POST(req(owner,{generationId:g.id,operation:'smooth'}),ctx(p.id))).json();
      let finish, renderedId;
      renderer.renderStlThumbnail = id => { renderedId=id; return new Promise(resolve => {finish=resolve;}); };
      const saving = api.POST(req(owner,{previewId:preview.id}),ctx(p.id));
      while (!finish) await new Promise(resolve => setImmediate(resolve));
      const duplicate = await (await api.POST(req(owner,{previewId:preview.id}),ctx(p.id))).json();
      assert.equal(duplicate.generation.id,renderedId);
      assert.equal(q.getGenerations(p.id).length,2);
      if (deleted) db.prepare('DELETE FROM generations WHERE id = ?').run(renderedId);
      fs.writeFileSync(storage.thumbnailPath(renderedId),'rendered');
      finish(true);
      const response = await saving;
      assert.equal(response.status,deleted ? 422 : 200);
      if (deleted) {
        assert.equal(fs.existsSync(storage.stlPath(renderedId)),false);
        assert.equal(fs.existsSync(storage.thumbnailPath(renderedId)),false);
      } else assert.equal(q.getGeneration(renderedId).has_thumbnail,1);
    }
  } finally {renderer.renderStlThumbnail=original;}
});

test('orientation validates the explicit transform and preserves version lineage', async () => {
  const { p, g, owner } = seed();
  const previous = mesh.operateMesh;
  mesh.operateMesh = async (bytes, filename, operation, strength, rotation) => {
    assert.equal(operation, 'orient');
    assert.deepEqual(rotation, {axis:'x',degrees:90});
    return {stl:Buffer.from('rotated').toString('base64'), source_stl:bytes.toString('base64'), report:{...report,operation:'orient',rotation}};
  };
  try {
    for (const rotation of [undefined, {axis:'r',degrees:90}, {axis:'x',degrees:45}]) {
      checked(await api.POST(req(owner,{generationId:g.id,operation:'orient',rotation}),ctx(p.id)),400);
      preserved({p,g,owner});
    }
    const response = await api.POST(req(owner,{generationId:g.id,operation:'orient',rotation:{axis:'x',degrees:90}}),ctx(p.id));
    assert.equal(response.status,200);
    const {preview} = await response.json();
    const saved = await (await api.POST(req(owner,{previewId:preview.id}),ctx(p.id))).json();
    assert.equal(saved.generation.parent_generation_id,g.id);
    assert.equal(JSON.parse(saved.generation.operation_report).rotation.axis,'x');
    assert.equal(fs.readFileSync(storage.stlPath(g.id),'utf8'),'original');
  } finally { mesh.operateMesh = previous; }
});

test('rejects destructive repair before publishing even when an older mesh service permits saving', async () => {
  const {p,g,owner} = seed();
  const previous = mesh.operateMesh;
  mesh.operateMesh = async () => ({stl:'',source_stl:'',report:{...report,operation:'repair',material_change:true,can_save:true,faces_in:197343,faces_out:6294,p95_displacement_mm:40.708,max_displacement_mm:51.552}});
  try {
    const response = await api.POST(req(owner,{generationId:g.id,operation:'repair'}),ctx(p.id));
    assert.equal(response.status,422);
    const body = await response.json();
    assert.match(body.error,/Repair rejected/);
    assert.equal(body.preview,undefined);
    assert.equal(q.getGenerations(p.id).length,1);
    assert.equal(fs.readFileSync(storage.stlPath(g.id),'utf8'),'original');
  } finally { mesh.operateMesh = previous; }
});

test('chat records rejected operation facts without opening a preview or generating a replacement', async () => {
  const {p,g,owner} = seed();
  const llm = require('../.test-build/lib/llm');
  const previousRoute = llm.routeMeshChat, previousOperation = mesh.operateMesh;
  llm.routeMeshChat = async () => 'repair';
  mesh.operateMesh = async () => ({report:{...report,operation:'repair',material_change:true,faces_in:197343,faces_out:6294,p95_displacement_mm:40.708,max_displacement_mm:51.552}});
  try {
    const response = await require('../.test-build/lib/chatTask').executeChat(req(owner,{message:'retain detail',generationId:g.id}),ctx(p.id));
    const body = await response.json();
    assert.equal(response.status,200);
    assert.equal(body.preview,undefined);
    assert.equal(body.generation,null);
    assert.match(body.assistantMessage.content,/Repair rejected.*40.71/);
    assert.equal(q.getMessages(p.id).at(-1).content,body.assistantMessage.content);
    assert.equal(q.getGenerations(p.id).length,1);
  } finally { llm.routeMeshChat = previousRoute; mesh.operateMesh = previousOperation; }
});

test("make solid always requires acknowledgement and saves a separate version", async () => {
  const { p, g, owner } = seed();
  const previous = report.operation;
  report.operation = "solidify";
  report.material_change = false; // Even an incomplete report cannot bypass acknowledgement.
  try {
    const response = await api.POST(req(owner, { generationId: g.id, operation: "solidify" }), ctx(p.id));
    assert.equal(response.status, 200);
    const { preview } = await response.json();
    assert.equal(q.getGenerations(p.id).length, 1);
    assert.equal((await api.POST(req(owner, { previewId: preview.id }), ctx(p.id))).status, 422);
    const saved = await api.POST(req(owner, { previewId: preview.id, acceptMaterialChange: true }), ctx(p.id));
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).generation.parent_generation_id, g.id);
    assert.equal(q.getGenerations(p.id).length, 2);
    assert.equal(fs.readFileSync(storage.stlPath(g.id), "utf8"), "original");
  } finally { report.operation = previous; }
});

test("resize only accepts numeric saved STL targets in range", async () => {
  const { p, g, owner } = seed();
  const prior = calls;
  const body = { generationId: g.id, operation: "resize", targetLongestMm: 30 };
  for (const change of [
    ...[undefined, null, 0.999, 2001, true, "60", [60], Infinity].map(targetLongestMm => ({ targetLongestMm })),
    { original: true }, { rotation: { axis: "y", degrees: 90 } }, { operation: "smooth" },
  ]) {
    assert.equal((await api.POST(req(owner, { ...body, ...change }), ctx(p.id))).status, 400);
  }
  assert.equal((await api.POST(req("other@example.com", body), ctx(p.id))).status, 404);
  assert.equal(calls, prior);
});

test("resize sends the saved STL, requires explicit acceptance and preserves version lineage", async () => {
  const { p, g, owner } = seed();
  const previous = mesh.operateMesh;
  const fetch = global.fetch;
  mesh.operateMesh = realOperateMesh;
  let submitted = 0;
  let dimensions;
  global.fetch = async (url, options) => {
    assert.match(url, /\/operations$/);
    const form = options.body;
    assert.equal(form.get("operation"), "resize");
    assert.equal(form.get("mesh").name, "version.stl");
    assert.equal(await form.get("mesh").text(), "original");
    assert.equal(form.has("rotation"), false);
    const target = [1, 2000, 90.5][submitted++];
    assert.equal(form.get("target_longest_mm"), String(target));
    dimensions = { before_mm: [60, 30, 12], after_mm: [target, target / 2, target / 5], factor: target / 60, target_longest_mm: target };
    return Response.json({
      source_stl: Buffer.from("original").toString("base64"),
      stl: Buffer.from("resized").toString("base64"),
      report: { ...report, operation: "resize", resize: dimensions, material_change: true },
    });
  };
  try {
    let preview;
    for (const targetLongestMm of [1, 2000, 90.5]) {
      const response = await api.POST(req(owner, { generationId: g.id, operation: "resize", targetLongestMm }), ctx(p.id));
      assert.equal(response.status, 200);
      preview = (await response.json()).preview;
      assert.deepEqual(preview.report.resize, dimensions);
    }
    assert.equal(submitted, 3);
    for (const acceptMaterialChange of [undefined, false, "true"]) {
      const refused = await api.POST(req(owner, { previewId: preview.id, acceptMaterialChange }), ctx(p.id));
      assert.equal(refused.status, 422);
      assert.match((await refused.json()).error, /new size/);
    }
    assert.equal(q.getGenerations(p.id).length, 1);
    const saved = await api.POST(req(owner, { previewId: preview.id, acceptMaterialChange: true }), ctx(p.id));
    const { generation } = await saved.json();
    assert.equal(generation.parent_generation_id, g.id);
    assert.deepEqual(JSON.parse(generation.operation_report).resize, dimensions);
    assert.equal(fs.readFileSync(storage.stlPath(generation.id), "utf8"), "resized");
    assert.equal(fs.readFileSync(storage.stlPath(g.id), "utf8"), "original");
    assert.equal(q.getGenerations(p.id).length, 2);
  } finally {
    mesh.operateMesh = previous;
    global.fetch = fetch;
  }
});

test("resize refuses inconsistent service measurements before publishing", async () => {
  const { p, g, owner } = seed();
  const previous = mesh.operateMesh;
  mesh.operateMesh = async () => ({ report: { ...report, operation: "resize", material_change: true,
    resize: { before_mm: [60, 10, 30], after_mm: [90, 10, 45], factor: 1.5, target_longest_mm: 90 } } });
  try {
    const response = await api.POST(req(owner, { generationId: g.id, operation: "resize", targetLongestMm: 90 }), ctx(p.id));
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /measurements/);
    assert.equal(q.getGenerations(p.id).length, 1);
  } finally { mesh.operateMesh = previous; }
});
