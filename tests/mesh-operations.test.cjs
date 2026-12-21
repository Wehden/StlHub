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
  quality: { singular_vertices: 0 },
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
after(() => {
  db.close();
  Module._resolveFilename = resolve;
  fs.rmSync(directory, { recursive: true, force: true });
});
test("preview does not create a version; saving is separate, idempotent and preserves its parent", async () => {
  const { p, g, owner } = seed();
  const response = await api.POST(
    req(owner, { generationId: g.id, operation: "smooth" }),
    ctx(p.id),
  );
  assert.equal(response.status, 200);
  const { preview } = await response.json();
  assert.equal(q.getGenerations(p.id).length, 1);
  const before = await api.GET(
    req(owner, null, `?preview=${preview.id}&original=1`),
    ctx(p.id),
  );
  assert.equal(await before.text(), "original");
  const saved = await (
    await api.POST(req(owner, { previewId: preview.id }), ctx(p.id))
  ).json();
  assert.equal(saved.generation.parent_generation_id, g.id);
  await api.POST(req(owner, { previewId: preview.id }), ctx(p.id));
  assert.equal(q.getGenerations(p.id).length, 2);
  assert.equal(fs.readFileSync(storage.stlPath(g.id), "utf8"), "original");
});
test("cross-owner preview, save and download refuse before mesh work", async () => {
  const { p, g, owner } = seed();
  const prior = calls;
  assert.equal(
    (
      await api.POST(
        req("other@example.com", { generationId: g.id, operation: "repair" }),
        ctx(p.id),
      )
    ).status,
    404,
  );
  assert.equal(calls, prior);
  assert.equal(
    (
      await api.GET(
        req("other@example.com", null, "?preview=anything"),
        ctx(p.id),
      )
    ).status,
    404,
  );
  const other = seed("other@example.com");
  assert.equal(
    (
      await api.POST(
        req(owner, { generationId: other.g.id, operation: "repair" }),
        ctx(p.id),
      )
    ).status,
    422,
  );
  assert.equal(calls, prior);
});
test("material changes require explicit acknowledgement when saving", async () => {
  const { p, g, owner } = seed();
  report.material_change = true;
  const { preview } = await (
    await api.POST(
      req(owner, { generationId: g.id, operation: "smooth" }),
      ctx(p.id),
    )
  ).json();
  assert.equal(
    (await api.POST(req(owner, { previewId: preview.id }), ctx(p.id))).status,
    422,
  );
  assert.equal(
    (
      await api.POST(
        req(owner, { previewId: preview.id, acceptMaterialChange: true }),
        ctx(p.id),
      )
    ).status,
    200,
  );
  report.material_change = false;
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
  assert.equal(body.assistantMessage.content, "Smoothing preview ready. Compare the changes before saving a new version.");
  assert.equal(body.generation, null);
  assert.equal(q.getGenerations(p.id).length, 1);
});

test("incomplete repairs cannot be saved and expired previews cannot be read", async () => {
  const { p, g, owner } = seed();
  report.can_save = false;
  const { preview } = await (
    await api.POST(
      req(owner, { generationId: g.id, operation: "smooth" }),
      ctx(p.id),
    )
  ).json();
  report.can_save = true;
  assert.equal(
    (
      await api.POST(
        req(owner, { previewId: preview.id, acceptMaterialChange: true }),
        ctx(p.id),
      )
    ).status,
    422,
  );
  const file = path.join(storage.editDirectory(p.id), preview.id + ".json");
  fs.writeFileSync(file, JSON.stringify({ ...preview, created: 0 }));
  assert.equal(
    (await api.GET(req(owner, null, `?preview=${preview.id}`), ctx(p.id)))
      .status,
    404,
  );
  assert.equal(q.getGenerations(p.id).length, 1);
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

test('transient original failure leaves job active and the next poll archives it once', async () => {
  const {p}=seed(); const job=q.createJob(p.id,'trellis');q.updateJob(job.id,{remote_job_id:'remote'});
  const original={get:mesh.getRemoteJob,stl:mesh.fetchJobStl,raw:mesh.fetchOriginalMesh,ack:mesh.acknowledgeRemoteJob,interval:global.setInterval};
  let tick,attempts=0,acks=0;
  mesh.acknowledgeRemoteJob = async id => {
    assert.equal(id,'remote');
    assert.equal(q.getJob(job.id).status,'done');
    acks++;
    return {ok:true};
  };
  mesh.getRemoteJob=async()=>({status:'done',report:null});mesh.fetchJobStl=async()=>Buffer.from('stl');
  mesh.fetchOriginalMesh=async()=>{if(++attempts===1)throw Error('temporary 503');return Buffer.from('glb')};
  require('../.test-build/lib/enrich').enrichInBackground=()=>{};
  global.setInterval=callback=>{tick=callback;return {unref(){}}};
  try {
    require('../.test-build/lib/trellisJob').ensureWatcher();
    await tick();
    assert.notEqual(q.getJob(job.id).status,'done');assert.equal(q.getGenerations(p.id).length,1);
    await tick();
    const done=q.getJob(job.id);assert.equal(done.status,'done');
    assert.equal(q.getGeneration(done.generation_id).raw_available,1);
    assert.equal(fs.readFileSync(storage.originalPath(done.generation_id),'utf8'),'glb');
    await tick();
    assert.equal(q.getGenerations(p.id).length,2);
    assert.equal(acks,1);
    assert.equal(attempts,2);
    assert.equal(q.getJob(job.id).mesh_acked,1);
    assert.equal(require('../.test-build/lib/releaseControl').releaseActivity().admissions,0);
  } finally {mesh.acknowledgeRemoteJob=original.ack;mesh.getRemoteJob=original.get;mesh.fetchJobStl=original.stl;mesh.fetchOriginalMesh=original.raw;global.setInterval=original.interval;delete global.__stlhubJobWatcher}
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
    assert.equal((await api.POST(req(owner,{generationId:g.id,operation:'orient'}),ctx(p.id))).status,400);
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

test("thickening validates the measured result and requires a separate acknowledged save", async () => {
  const { p, g, owner } = seed();
  const send = body => api.POST(req(owner, body), ctx(p.id));
  const edit = { operation: "thicken", generationId: g.id };
  const previous = mesh.operateMesh;
  try {
    for (const invalid of [{original:true}, {targetLongestMm:22}, {strength:"strong"}, {rotation:{axis:"x",degrees:90}}])
      assert.equal((await send({...edit,...invalid})).status,400);
    let genusAfter=0, change={};
    const screen = { samples:256, hits:255, below_screening_distance:0, screening_distance_mm:0.4 };
    mesh.operateMesh = async () => ({
      stl: Buffer.from("offset").toString("base64"),
      source_stl: Buffer.from("original").toString("base64"),
      report: { ...report, operation:"thicken", material_change:true, input_watertight:true, displacement_measure:"sampled",
        thicken:{before_mm:[3,4,5],after_mm:[4,5,6],pitch_mm:0.15,offset_mm:0.45,genus_before:1,genus_after:genusAfter},
        quality:{singular_vertices:0,surface_components:1,thin_region_screen:screen,warnings:[],unchecked:["supports"],degenerate_faces:0,boundary_edges:0,nonmanifold_edges:0}, ...change },
    });
    assert.equal((await send(edit)).status,422);
    screen.hits=256;
    for (genusAfter of [undefined, -1, 2, 0.5]) assert.equal((await send(edit)).status,422);
    genusAfter=0;
    for (change of [{max_displacement_mm:undefined},{p95_displacement_mm:"0.5"},{faces_in:undefined},
      {faces_out:0},{details:undefined},{details:[{}]},{warnings:{text:"warning"}},
      {volume_change_pct:"12%"},{displacement_measure:[]},{resize:{}},{input_watertight:false}]) {
      assert.equal((await send(edit)).status,422);
      assert.equal(fs.existsSync(storage.editDirectory(p.id)),false);
    }
    change={};
    const {preview}=await (await send(edit)).json();
    assert.equal((await send({previewId:preview.id})).status,422);
    assert.equal(q.getGenerations(p.id).length,1);
    const {generation}=await (await send({previewId:preview.id,acceptMaterialChange:true})).json();
    assert.equal(generation.parent_generation_id,g.id);
    assert.equal(fs.readFileSync(storage.stlPath(g.id),"utf8"),"original");
    assert.equal(fs.readFileSync(storage.stlPath(generation.id),"utf8"),"offset");
  } finally {mesh.operateMesh=previous;}
});

test("closed edits require explicit zero point contacts at preview and save, even through chat", async () => {
  const { p, g, owner } = seed();
  const previous = mesh.operateMesh;
  const llm = require("../.test-build/lib/llm");
  const route = llm.routeMeshChat;
  const send = body => api.POST(req(owner, body), ctx(p.id));
  const request = { generationId: g.id, operation: "repair" };
  try {
    let result;
    mesh.operateMesh = async () => ({ ...(await previous()), report: result });
    for (const operation of ["repair", "solidify"]) {
      for (const change of [{operation:"smooth"}, {watertight:false}, {quality:undefined},
        ...[null, undefined, "0", false, 1, -1].map(singular_vertices => ({quality:{singular_vertices}}))]) {
        result = { ...report, operation, ...change };
        assert.equal((await send({ ...request, operation })).status, 422);
      }
    }
    llm.routeMeshChat = async () => "repair";
    result = { ...report, operation: "repair", quality:{singular_vertices:2} };
    const chat = await require("../.test-build/lib/chatTask").executeChat(
      req(owner,{message:"fix holes", generationId:g.id}), ctx(p.id));
    const body = await chat.json();
    assert.match(body.assistantMessage.content, /touch at a point/);
    assert.equal(body.preview, undefined);
    assert.equal(fs.existsSync(storage.editDirectory(p.id)), false);

    result = { ...report, operation: "repair" };
    const { preview } = await (await send(request)).json();
    const file = path.join(storage.editDirectory(p.id), preview.id + ".json");
    const save = () => send({ previewId:preview.id, acceptMaterialChange:true });
    for (const operation of ["repair", "solidify", "thicken"]) {
      for (const quality of [undefined, {}, {singular_vertices:2}]) {
        fs.writeFileSync(file, JSON.stringify({...preview, report:{...result, operation, quality}}));
        const rejected = await save();
        assert.equal(rejected.status,422);
        assert.match((await rejected.json()).error, /point/);
      }
    }
    assert.equal(q.getGenerations(p.id).length, 1);
    fs.writeFileSync(file, JSON.stringify(preview));
    const first = await (await save()).json();
    assert.equal(first.generation.parent_generation_id, g.id);
    fs.writeFileSync(file, JSON.stringify({...preview, savedId:first.generation.id, report:{...result,quality:undefined}}));
    assert.equal((await (await save()).json()).generation.id, first.generation.id);
    assert.equal(q.getGenerations(p.id).length, 2);
  } finally {
    mesh.operateMesh = previous;
    llm.routeMeshChat = route;
  }
});

test("sealed fills bind exact records to the selected source, consent and child", async () => {
  const {p, g, owner} = seed();
  const send = body => api.POST(req(owner, body), ctx(p.id));
  const edit = {operation:"cavities", generationId:g.id};
  const hash = data => require("node:crypto").createHash("sha256").update(data).digest("hex");
  const records = n => {
    const bytes = Buffer.alloc(84 + 50 * n);
    bytes.writeUInt32LE(n,80);
    for (let i=0;i<n;i++) {
      bytes.writeUInt16LE(i,84+i*50+48);
      for (let j=0;j<9;j++) bytes.writeFloatLE((j < 3 ? -1 : 1) * (i<12 ? 5 : 1),96+i*50+4*j);
    }
    return bytes;
  };
  const source = records(24), after = records(12);
  const inner = Buffer.concat([after.subarray(0,84),source.subarray(84+600)]);
  const spec = {
    ...report, operation:"cavities", watertight:true, input_watertight:true, strength:null, rotation:null,
    faces_in:24, faces_out:12, p95_displacement_mm:0, max_displacement_mm:0, displacement_measure:"exterior",
    material_change:true, can_save:true, volume_change_pct:25,
    quality:{ singular_vertices:0, boundary_edges:0, nonmanifold_edges:0, surface_components:1,
      warnings:[], unchecked:[], degenerate_faces:0,
      thin_region_screen:{samples:256,hits:256,screening_distance_mm:0.4,below_screening_distance:0,p05_mm:1,median_mm:3} },
  };
  const previous=mesh.operateMesh;
  let bytes=after, patch={}, response={};
  const fill=()=>({source_sha256:hash(source),result_sha256:hash(bytes),voids_mm3:[20],before_mm3:80,after_mm3:100,heights_mm:[5],...patch});
  mesh.operateMesh=async()=>({
    stl:bytes.toString("base64"),source_stl:source.toString("base64"),
    report:{...spec,faces_out:bytes.readUInt32LE(80),cavities:fill(),...response},
  });
  fs.writeFileSync(storage.stlPath(g.id),source);
  try {
    for(const extra of [{strength:"medium"},{rotation:null},{original:true},{targetLongestMm:5}])
      assert.equal((await send({...edit,...extra})).status,400);
    for(response of [{operation:"solidify"},{quality:null},{material_change:false},{volume_change_pct:2},{can_save:false}])
      assert.equal((await send(edit)).status,422);
    response={};
    for(patch of [{voids_mm3:[]},{voids_mm3:[-1,21]},{before_mm3:1},{after_mm3:90},{heights_mm:[12]},{source_sha256:hash(after)}])
      assert.equal((await send(edit)).status,422);
    patch={};
    for(bytes of [inner,records(23),records(8),Buffer.from(after).fill(1,0,80)])
      assert.equal((await send(edit)).status,422);
    bytes=after;
    const {preview}=await (await send(edit)).json();
    const dir=storage.editDirectory(p.id);
    assert.equal(fs.existsSync(path.join(dir, preview.id+".json")),false);
    const save={previewId:preview.id, generationId:g.id, acceptMaterialChange:true};
    assert.equal((await send({...save,acceptMaterialChange:false})).status,422);
    assert.equal((await send({...save,generationId:p.id})).status,422);
    assert.equal((await api.POST(req("other@example.org",save),ctx(p.id))).status,404);
    for (const file of [storage.stlPath(g.id),path.join(dir,preview.id+".original.stl"),path.join(dir,preview.id+".stl")]) {
      const original=fs.readFileSync(file);
      fs.writeFileSync(file,inner);
      assert.equal((await send(save)).status,422);
      fs.writeFileSync(file,original);
    }
    assert.equal(q.getGenerations(p.id).length,1);
    const {generation}=await (await send(save)).json();
    assert.equal(generation.parent_generation_id,g.id);
    assert.deepEqual(fs.readFileSync(storage.stlPath(generation.id)),after);
    assert.deepEqual(fs.readFileSync(storage.stlPath(g.id)),source);
    assert.equal(fs.existsSync(path.join(dir,preview.id+".json")),false);
    fs.unlinkSync(path.join(dir,preview.id+".cavities.json"));
    for (const override of [{generationId:generation.id},{generationId:undefined},{acceptMaterialChange:false}])
      assert.equal((await send({...save,...override})).status,422);
    assert.equal((await api.POST(req("other@example.org",save),ctx(p.id))).status,404);
    assert.equal((await (await send(save)).json()).generation.id,generation.id);
    assert.equal(q.getGenerations(p.id).length,2);
  } finally {mesh.operateMesh=previous;}
});
