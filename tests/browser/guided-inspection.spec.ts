import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, expect, type Page } from "@playwright/test";

const stl = "solid fixture\n" + [[[0,0,0],[0,1,0],[1,0,0]],[[0,0,0],[1,0,0],[0,0,1]],[[0,0,0],[0,0,1],[0,1,0]],[[1,0,0],[0,1,0],[0,0,1]]].map(face => "facet normal 0 0 0\nouter loop\n" + face.map(v => `vertex ${v.join(" ")}`).join("\n") + "\nendloop\nendfacet\n").join("") + "endsolid fixture";
function binaryTriangle(width: number) {
  const data = Buffer.alloc(84 + 50);
  data.writeUInt32LE(1, 80);
  [-4, 2, -7, width - 4, 2, -7, -4, 7, 3].forEach((v, i) => data.writeFloatLE(v, 96 + i * 4));
  return data;
}
const report = { operation: "orient", rotation: { axis: "x", degrees: 90 }, strength: null, watertight: true, input_watertight: true, faces_in: 4, faces_out: 4, p95_displacement_mm: 0, max_displacement_mm: 0, displacement_measure: "rigid", volume_change_pct: 0, material_change: false, details: [], warnings: [], can_save: true };
function generation(id: string, source = "imported") {
  return { id, project_id: "qa-guided", created_at: 1000, has_stl: 1, has_thumbnail: 1, scad_code: "", error: null, source, method: source === "imported" ? "imported-stl" : "uploaded-image", caption: null, caption_tags: null, review_matches: null, review_json: null, printability_json: null, vlm_endpoint: null, model_attribution: null, raw_available: 0, operation_report: null as string | null, engineering_review: null, parent_generation_id: null as string | null };
}
async function fixture(page: Page, options: { savedFill?: boolean; delayed?: boolean; expired?: boolean; empty?: boolean; fail?: boolean; material?: boolean; colored?: boolean; invalid?: boolean; thin?: boolean; pinched?: boolean; broken?: boolean; stalePreview?: boolean; proposals?: boolean } = {}) {
  let owner = "qa@example.invalid";
  const versions = options.empty ? [] : [generation("version-a"), generation("version-b", "trellis")];
  if (options.thin || options.pinched) versions[1].operation_report = JSON.stringify({
    ...report, quality: { singular_vertices: options.pinched ? 2 : undefined, thin_region_screen: { samples: 256, below_screening_distance: 230, screening_distance_mm: 0.4 } },
  });
  if (options.broken) versions[1].operation_report = JSON.stringify({
    ...report, watertight: false, quality: { boundary_edges: 182, nonmanifold_edges: 116,
      surface_components: 130, warnings: [], unchecked: [], thin_region_screen: null },
  });
  if (options.savedFill) versions[1].operation_report = JSON.stringify({
    ...report, operation: "cavities", rotation: null,
    cavities: { before_mm3: 10, after_mm3: 15, voids_mm3: [2, 3], heights_mm: [1, 2] },
  });
  if (options.colored) versions[1].scad_code = "cube(1);";
  const created = Date.now() - 10000;
  if (options.stalePreview) versions[1].created_at = created + 5000;
  const tasks = options.stalePreview ? [{
    id: "old-chat", kind: "chat", status: "done", created_at: created, updated_at: created,
    result: JSON.stringify({ preview: { id: "preview-a", created, parent: "version-a", report } }),
  }] : [];
  let submitted = false;
  let colorLoaded = false;
  let release: (() => void) | undefined;
  let previewRequested = false;
  let previewNumber = 0;
  let saved = false;
  await page.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/projects/qa-guided") return route.fulfill({ json: { project: { id: "qa-guided", owner_identity: owner, name: "Guided QA", brief: "A test sculpture", model: "qwen", created_at: 1000, updated_at: 1000 }, generations: versions, messages: [], jobs: [], tasks, models: [],
      methods: options.proposals ? [{value: "generated-image", available: true}] : [],
      referenceSets: options.proposals ? [{ id: submitted ? "new" : "old", status: "ready", brief: "A test sculpture",
        candidates: [{ id: "x", model: submitted ? "New images" : "Old images", status: "error", error: "No result" }] }] : [] } });
    if (url.pathname.endsWith("/generate")) {
      submitted = true;
      return route.fulfill({ status: 202, json: { task: { id: "images", project_id: "qa-guided", kind: "generate", status: "queued" } } });
    }
    if (url.pathname.endsWith("/mesh") && request.method() === "POST") {
      const body = request.postDataJSON();
      if (body.previewId) {
        saved = true;
        const child = { ...generation("version-c"), operation_report: JSON.stringify(report), parent_generation_id: "version-a" };
        versions.push(child);
        return route.fulfill({ json: { generation: child } });
      }
      if (options.fail) return route.fulfill({ status: 503, json: { error: "Mesh service is unavailable. Retry later." } });
      previewRequested = true;
      if (options.delayed) await new Promise<void>(resolve => { release = resolve; });
      return route.fulfill({ json: { preview: { id: "preview-" + ++previewNumber, parent: body.generationId, original: false, created: Date.now() - (options.expired ? 31 * 60_000 : 0), report: { ...report, material_change: Boolean(options.material) } } } });
    }
    if (url.pathname === "/api/files/version-b/stl") return route.fulfill({ contentType: "model/stl", body: options.thin ? stl.replaceAll("vertex 0 0 1", "vertex 0 0 0.15") : binaryTriangle(options.invalid ? NaN : 3) });
    if (url.pathname === "/api/files/version-b/preview") {
      colorLoaded = true;
      return route.fulfill({ json: { parts: [{ stl: Buffer.from(stl).toString("base64"), color: [1, 0, 0, 1] }] } });
    }
    if (url.pathname === "/api/files/version-c/stl") return route.fulfill({ contentType: "model/stl", body: stl.replaceAll("vertex 0 0 1", "vertex 0 0 2") });
    if (url.pathname.endsWith("/stl") || url.pathname.endsWith("/mesh")) return route.fulfill({ contentType: "application/sla", headers: { "Content-Disposition": "attachment; filename=model.stl" }, body: stl });
    if (url.pathname.endsWith("/thumbnail")) return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="80"><path d="M48 10L82 68H14Z" fill="#6d8dfa"/></svg>' });
    return route.fulfill({ json: {} });
  });
  await page.goto("/project/qa-guided");
  await expect(page.getByRole("heading", { name: "Guided QA" })).toBeVisible();
  return { colorLoaded: () => colorLoaded, owner: (next: string) => { owner = next; }, release: () => release?.(), requested: () => previewRequested, saved: () => saved };
}
async function select(page: Page, version: number) {
  await page.getByRole("button", { name: new RegExp(`^Version ${version},`) }).click();
}
async function guided(page: Page) {
  await page.getByRole("button", { name: "Guided inspection", exact: true }).click();
}

test("a previous slicer check never acknowledges supports", async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => sessionStorage.setItem(
    JSON.stringify(["stlhub-inspection", 1, "qa@example.invalid", "qa-guided", "version-a"]),
    "[true,true,true]"));
  await guided(page);
  await select(page, 1);
  await expect(page.getByText("Inspect version 1 · 2/3")).toBeVisible();
  const check = page.getByRole("checkbox", { name: /supports in my slicer/ });
  await expect(check).not.toBeChecked();
  await check.check();
  await page.reload(); await guided(page); await select(page, 1);
  await expect(check).toBeChecked();
});

test("checks follow the selected saved version across modes and reloads", async ({ page }) => {
  const state = await fixture(page);
  await guided(page);
  await select(page, 1);
  const check = page.getByRole("checkbox", { name: "I inspected the shape", exact: true });
  await check.check();
  await select(page, 2);
  await expect(check).not.toBeChecked();
  await select(page, 1);
  await expect(check).toBeChecked();
  await page.getByRole("textbox").fill("Keep this draft");
  await page.getByRole("button", { name: "Expert", exact: true }).click();
  await guided(page);
  await expect(page.getByRole("textbox")).toHaveValue("Keep this draft");
  await page.reload(); await guided(page); await select(page, 1);
  await expect(check).toBeChecked();
  state.owner("another@example.invalid");
  await page.reload(); await guided(page); await select(page, 1);
  await expect(check).not.toBeChecked();
  await expect(page.getByRole("link", { name: "Download STL · Version 1", exact: true })).toHaveAttribute("href", "/api/files/version-a/stl?private=1");
  await expect(page.getByRole("link", { name: /Download STL/ })).toHaveCount(1);
  await page.getByText("X × Y × Z · 1 × 1 × 1 mm").click();
  await expect(page.getByText(/Saved STL · X 1 · Y 1 · Z 1 mm · 4 triangles/)).toBeVisible();
  await page.getByRole("button", {name:"Fill interior"}).click();
  await expect(page.getByText(/Fills hollow spaces in a closed model/)).toBeVisible();
  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download STL · Version 1", exact: true }).click();
  const downloaded = await downloading;
  expect(await readFile((await downloaded.path())!, "utf8")).toBe(stl);
});

test("saved measurements follow printable vertices across colors and modes", async ({ page }) => {
  const state = await fixture(page, { colored: true });
  await expect.poll(state.colorLoaded).toBe(true);
  await expect(page.getByText("Loading colors…")).toHaveCount(0);
  const size = page.getByText("X × Y × Z · 3 × 5 × 10 mm", { exact: true });
  await expect(size).toBeVisible();
  await size.click();
  await expect(page.getByText(/Saved STL · X 3 · Y 5 · Z 10 mm · 1 triangle/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Cross-section" })).toBeVisible();
  await guided(page);
  await expect(size).toBeVisible();
  await select(page, 1);
  await expect(size).toHaveCount(0);
  await expect(page.getByText(/1 × 1 × 1 mm/)).toBeVisible();
});

test("invalid printable coordinates do not inherit measurements or block download", async ({ page }) => {
  await fixture(page, { invalid: true });
  await select(page, 1);
  await expect(page.getByText(/1 × 1 × 1 mm/)).toBeVisible();
  await select(page, 2);
  await expect(page.getByText("Saved STL · Size unavailable")).toBeVisible();
  await expect(page.getByText(/1 × 1 × 1 mm/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Download STL · Version \d+$/ })).toHaveAttribute("href", /version-b/);
});

test("late previews keep their source and saving selects a fresh child", async ({ page }) => {
  const state = await fixture(page, { delayed: true });
  await guided(page); await select(page, 1);
  await page.getByRole("checkbox", { name: "I inspected the shape", exact: true }).check();
  await page.getByRole("button", { name: "Rotate", exact: true }).click();
  await page.getByRole("button", { name: "Preview change", exact: true }).click();
  await expect.poll(state.requested).toBe(true);
  await select(page, 2); state.release();
  const dialog = page.getByRole("dialog", { name: "Mesh operation preview" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save as new version" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Switch to Expert", exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Switch to Guided inspection", exact: true }).click();
  await dialog.getByRole("button", { name: "Return to source version" }).click();
  await expect(dialog.getByRole("button", { name: "Save as new version" })).toBeEnabled();
  await expect(dialog.getByText(/Saved STL ·/)).toHaveCount(0);
  await expect(page.getByText(/1 × 1 × 1 mm/)).toBeVisible();
  await dialog.getByRole("button", { name: "Save as new version" }).click();
  await expect.poll(state.saved).toBe(true);
  await expect(page.getByText(/1 × 1 × 2 mm/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Download STL · Version 3", exact: true })).toHaveAttribute("href", "/api/files/version-c/stl?private=1");
  await expect(page.getByRole("checkbox", { name: "I inspected the shape", exact: true })).not.toBeChecked();
});

test("expired previews cannot save and discard preserves the source", async ({ page }) => {
  const state = await fixture(page, { expired: true });
  await guided(page); await select(page, 1);
  await page.getByRole("button", { name: "Rotate", exact: true }).click();
  await page.getByRole("button", { name: "Preview change", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/preview expired/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save as new version" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Discard preview" }).click();
  expect(state.saved()).toBe(false);
  await expect(page.getByRole("link", { name: "Download STL · Version 1", exact: true })).toHaveAttribute("href", /version-a/);
});

test("storage write failure retains checks in memory and explains the limit", async ({ page }) => {
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new Error("blocked"); }; });
  await fixture(page); await guided(page);
  const check = page.getByRole("checkbox", { name: "I inspected the shape", exact: true });
  await check.check();
  await expect(check).toBeChecked();
  await expect(page.getByText(/Checks will be lost on reload/)).toBeVisible();
  await page.getByRole("button", { name: "Expert", exact: true }).click(); await guided(page);
  await expect(check).toBeChecked();
  await page.reload(); await guided(page);
  await expect(check).not.toBeChecked();
});


test("material change needs acknowledgement and failures preserve selection", async ({ page }) => {
  await fixture(page, { material: true }); await guided(page); await select(page, 1);
  await page.getByRole("button", { name: "Rotate", exact: true }).click();
  await page.getByRole("button", { name: "Preview change", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Save as new version" })).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await expect(dialog.getByRole("button", { name: "Save as new version" })).toBeEnabled();
  await expect(dialog.getByText(/Saved STL ·/)).toHaveCount(0);
  await expect(page.getByText(/1 × 1 × 1 mm/)).toBeVisible();
  await dialog.getByRole("button", { name: "Discard preview" }).click();
  await page.unrouteAll({ behavior: "wait" });
  await fixture(page, { fail: true }); await guided(page); await select(page, 1);
  await page.getByRole("button", { name: "Rotate", exact: true }).click();
  await page.getByRole("button", { name: "Preview change", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Mesh service is unavailable" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Download STL · Version 1", exact: true })).toHaveAttribute("href", /version-a/);
});

test("narrow-screen keyboard flow and missing STL remain usable", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await page.getByRole("button", { name: "Guided inspection", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Inspect selected version" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("guided-inspection.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.unrouteAll({ behavior: "wait" });
  await fixture(page, { empty: true }); await guided(page);
  await expect(page.getByText("Inspection starts when the STL is saved.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Rotate", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Download STL/ })).toHaveCount(0);
});

test("resize previews explicit dimensions and requires accepting the new size", async ({ page }) => {
  const state = await fixture(page);
  await guided(page);
  await select(page, 1);
  await page.getByRole("button", { name: "Resize", exact: true }).click();
  const target = page.getByRole("spinbutton", { name: "Longest side (mm)" });
  const resize = page.getByRole("button", { name: "Preview change" });
  await expect(resize).toBeDisabled();
  await target.fill("2001");
  await expect(resize).toBeDisabled();
  await target.fill("12.5");
  expect(state.requested()).toBe(false);
  let accepted = false;
  await page.route("**/api/projects/qa-guided/mesh", async route => {
    const body = route.request().postDataJSON();
    if (body.previewId) {
      expect(body).toEqual({ previewId: "size-change", acceptMaterialChange: true });
      accepted = true;
      return route.fallback();
    }
    expect(body).toEqual({ generationId: "version-a", operation: "resize", targetLongestMm: 12.5 });
    return route.fulfill({ json: { preview: {
      id: "size-change", parent: body.generationId, original: false, created: Date.now(),
      report: { ...report, operation: "resize", rotation: null, material_change: true,
        resize: { before_mm: [1, 1, 1], after_mm: [12.5, 12.5, 12.5], factor: 12.5, target_longest_mm: 12.5 } },
    } } });
  });
  await resize.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Before .*1 × 1 × 1 mm/)).toBeVisible();
  await expect(dialog.getByText(/After .*12.5 × 12.5 × 12.5 mm/)).toBeVisible();
  await expect(dialog.getByText(/Largest sampled change|surface moved|Largest vertex movement/i)).toHaveCount(0);
  await expect(dialog.getByText("Uniform scale · 12.5×")).toBeVisible();
  await expect(dialog.getByText(/fits its model independently/)).toBeVisible();
  const save = dialog.getByRole("button", { name: "Save as new version" });
  await expect(save).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /accept the new size.*scaled holes/ }).check();
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(accepted).toBe(true);
  await expect(page.getByRole("link", { name: /Download STL · Version 3/ })).toBeVisible();
});

test("a watertight thin shell shows the risk only on the affected version", async ({page}) => {
  await fixture(page, {thin:true});
  const warning = page.getByText("Walls may disappear in print");
  await expect(warning).toBeVisible();
  await expect(page.getByText(/230 of 256 samples/)).toBeHidden();
  await page.getByRole("button",{name:"Show thin spots"}).click();
  await expect(page.getByText(/yellow dots/)).toBeVisible();
  await page.getByRole("button",{name:"Reset view"}).click();
  const inspect = page.getByRole("button",{name:"Inspect spots"});
  await inspect.click();
  const modal = page.getByRole("dialog", {name:"Thin spots by height"});
  const spot = modal.getByRole("slider", {name:"Spot by height"});
  await spot.press("Home");
  await expect(modal.getByText(/^Spot 1 of/)).toContainText("0 mm above the base");
  await spot.press("ArrowRight");
  await expect(modal.getByText(/^Spot 2 of/)).toBeVisible();
  await expect(modal.getByRole("img")).toBeVisible();
  await expect(modal.getByText(/Ring center/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inspect).toBeFocused();
  await page.getByText("Show checks").click();
  await expect(page.getByText(/230 of 256 samples/)).toBeVisible();
  await select(page,1);
  await expect(warning).toHaveCount(0);
  await expect(page.getByText(/yellow dots/)).toHaveCount(0);
  await expect(inspect).toHaveCount(0);
});

test("returning to a tab restores the same unsaved preview only after revalidation",async ({page})=>{
  await fixture(page,{material:true});
  await select(page,1);
  const posts: unknown[] = [];
  await page.route("**/qa-guided/mesh**", route=>{
    if(route.request().method()==="POST") posts.push(route.request().postDataJSON());
    return route.fallback();
  });
  await page.getByRole("button",{name:"Rotate",exact:true}).click();
  await page.getByRole("button",{name:"Preview change"}).click();
  const dialog=page.getByRole("dialog",{name:"Mesh operation preview"});
  const check=dialog.getByRole("checkbox");
  const save=dialog.getByRole("button",{name:"Save as new version"});
  await check.check();
  await expect(save).toBeEnabled();
  let release!:()=>void;
  const waiting=new Promise<void>(resolve=>{release=resolve});
  let reads=0;
  await page.route("**/api/projects/qa-guided",async route=>{
    if(++reads===1) await waiting;
    if(reads===2) return route.fulfill({status:503});
    return route.fallback();
  });
  try {
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(()=>reads).toBe(1);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("Guided QA")).toHaveCount(0);
  } finally {release();}
  await expect(check).toBeEnabled();
  await expect(check).not.toBeChecked();
  await expect(save).toBeDisabled();
  await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")));
  await expect(page.getByRole("button",{name:"Try again"})).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button",{name:"Try again"}).click();
  await check.check();
  await save.click();
  await expect(page.getByRole("link",{name: /^Download STL · Version \d+$/})).toHaveAttribute("href",/version-c/);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toMatchObject({previewId:"preview-1"});
});

for(const change of ["denied","new owner"]) test("unsaved preview is forgotten after access changes · "+change,async ({page})=>{
  const state=await fixture(page);
  await page.getByRole("button",{name:"Rotate",exact:true}).click();
  await page.getByRole("button",{name:"Preview change"}).click();
  const dialog=page.getByRole("dialog",{name:"Mesh operation preview"});
  await expect(dialog).toBeVisible();
  let reads=0;
  await page.route("**/api/projects/qa-guided",route=>{
    if(++reads===1 && change==="denied") return route.fulfill({status:403});
    return route.fallback();
  });
  if(change==="new owner") state.owner("new@example.invalid");
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(()=>reads).toBe(1);
  if(change==="denied") {
    await expect(page.getByText(/model is unavailable/i)).toBeVisible();
    await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")));
  }
  await expect(page.getByRole("heading",{name:"Guided QA"})).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Rotate",exact:true})).toBeEnabled();
});

test("a late rename cannot replace a newly verified owner's project",async ({page})=>{
  const state=await fixture(page);
  let started=false, finish!:()=>void;
  const delayed=new Promise<void>(resolve=>{finish=resolve});
  await page.route("**/api/projects/qa-guided/chat",route=>route.fulfill({json:{
    assistantMessage:{id:"reply",role:"assistant",content:"Done"},
  }}));
  await page.route("**/api/projects/qa-guided",async route=>{
    if(route.request().method()!=="PATCH") return route.fallback();
    started=true;
    await delayed;
    return route.fulfill({json:{project:{id:"qa-guided",name:"Private draft",owner_identity:"qa@example.invalid"}}});
  });
  const response=page.waitForResponse(r=>r.request().method()==="PATCH");
  try {
    await page.getByRole("textbox").fill("Private draft");
    await page.getByRole("button",{name:"Send",exact:true}).click();
    await expect.poll(()=>started).toBe(true);
    state.owner("new@example.invalid");
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await expect(page.getByText("Done",{exact:true})).toHaveCount(0);
    await expect(page.getByRole("heading",{name:"Guided QA"})).toBeVisible();
  } finally {finish();}
  await (await response).finished();
  await page.evaluate(()=>window.dispatchEvent(new Event("resize")));
  await page.getByRole("button",{name:"Rotate",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Guided QA"})).toBeVisible();
});

test("review polling cannot supersede a tab's access check", async ({page})=>{
  await page.clock.install();
  await fixture(page);
  await page.route("**/api/projects/qa-guided/chat",route=>route.fulfill({json:{
    assistantMessage:{id:"reply",role:"assistant",content:"Done"},
    reviewPending:true, generation:generation("version-d"),
  }}));
  let reads=0, release!:()=>void;
  const delay=new Promise<void>(resolve=>{release=resolve});
  await page.route("**/api/projects/qa-guided",async route=>{
    if(route.request().method()==="PATCH") return route.fallback();
    if(++reads===1) await delay;
    return route.fulfill({status:503});
  });
  await page.getByRole("textbox").fill("Test");
  await page.getByRole("button",{name:"Send",exact:true}).click();
  await expect(page.getByText("Done",{exact:true})).toBeVisible();
  try {
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await expect(page.getByText("Checking access…")).toBeVisible();
    await page.clock.fastForward(8500);
  } finally {release();}
  await expect(page.getByRole("button",{name:"Try again"})).toBeVisible();
  expect(reads).toBe(1);
});

test("a previous owner's delayed review cannot start polling in a new session",async ({page})=>{
  await page.clock.install();
  const state=await fixture(page);
  await page.getByText("Paid design review",{exact:true}).click();
  let started=false, finish!:()=>void, polls=0;
  const delayed=new Promise<void>(resolve=>{finish=resolve});
  await page.route("**/api/projects/qa-guided/tasks",route=>{
    polls++;
    return route.fulfill({json:{tasks:[]}});
  });
  await page.route("**/api/projects/qa-guided/engineering-review",async route=>{
    started=true;
    await delayed;
    return route.fulfill({json:{task:{id:"old",kind:"review",status:"queued"}}});
  });
  const response=page.waitForResponse(r=>r.url().endsWith("/engineering-review"));
  try {
    await page.getByRole("button",{name:"Paid review",exact:true}).click();
    await expect.poll(()=>started).toBe(true);
    state.owner("new@example.invalid");
    const snapshot=page.waitForResponse(r=>r.url().endsWith("/qa-guided"));
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await snapshot;
    await expect(page.getByRole("heading",{name:"Guided QA"})).toBeVisible();
  } finally {finish();}
  await (await response).finished();
  await page.getByRole("button",{name:"Rotate",exact:true}).click();
  await page.clock.fastForward(2500);
  await page.getByRole("button",{name:"Smooth surface",exact:true}).click();
  expect(polls).toBe(0);
});

test("a later saved version supersedes the last chat preview on reload", async ({ page }) => {
  await fixture(page, { stalePreview: true });
  await page.reload();
  await expect(page.getByText(/X × Y × Z/)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("image proposals preserve the selected version and next edit source", async ({ page }) => {
  await fixture(page, { proposals: true });
  await select(page, 1);
  await page.getByRole("button", { name: "Generate 3 more paid images" }).click();
  await page.getByText("Model details",{exact:true}).click();
  await expect(page.getByText("New images",{exact:true})).toBeVisible();
  await expect(page.getByRole("link", { name: /^Download STL · Version \d+$/ })).toHaveAttribute("href", /version-a/);
  await expect(page.getByText(/X × Y × Z · 1 × 1 × 1/)).toBeVisible();
  const pending = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/mesh"));
  await page.getByRole("button", { name: "Rotate", exact: true }).click();
  await page.getByRole("button", { name: "Preview change", exact: true }).click();
  expect((await pending).postDataJSON().generationId).toBe("version-a");
});

test("shell preview explains changes and requires explicit acceptance", async ({page})=>{
  await fixture(page);
  await page.route("**/api/projects/qa-guided/mesh",route=>{
    const body=route.request().postDataJSON();
    expect(body).toEqual({generationId:"version-b",operation:"thicken"});
    return route.fulfill({json:{preview:{id:"wall-change",parent:"version-b",created:Date.now(),original:false,
      report:{...report,operation:"thicken",quality:{singular_vertices:0},material_change:true,max_displacement_mm:0.59,thicken:{
        before_mm:[3,5,10],after_mm:[4,6,11],pitch_mm:0.15,offset_mm:0.45,genus_before:1,genus_after:0}}}}});
  });
  await page.getByRole("button",{name:"Thicken walls"}).click();
  await page.getByRole("button",{name:"Preview change"}).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.getByText(/Largest sampled change · 0.59 mm/)).toBeVisible();
  await expect(dialog.getByText(/Some openings may have closed/)).toBeVisible();
  await dialog.getByText("Edit details").click();
  await expect(dialog.getByText(/After .*4 × 6 × 11 mm/)).toBeVisible();
  await expect(dialog.getByText(/1 → 0 · Fewer surface tunnels/)).toBeVisible();
  for (const side of ["Before", "After"]) {
    const name = side + " preview cross-section";
    await dialog.getByRole("button", {name}).click();
    const cut = page.getByRole("dialog", {name});
    await expect(cut.getByRole("img")).toHaveAccessibleName(new RegExp(side + " preview cut at"));
    await cut.getByRole("button", {name:"Close"}).click();
    await expect(dialog).toBeVisible();
  }
  await expect(dialog.getByText(/Saved STL ·/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Reset view" }).first().click();
  const save=dialog.getByRole("button",{name:"Save as new version"});
  await expect(save).toBeDisabled();
  await dialog.getByRole("checkbox",{name:/narrower openings/}).check();
  await expect(save).toBeEnabled();
});


// A thin rectangular frame and the same cut after its long opening fills.
// The translated model spans 54 mm, so a focused view starts at 9×.
function windowStl(width: number, short: boolean) {
  const loop = (x: number, y: number, z: number) => [[-x,-y],[x,-y],[x,y],[-x,y]]
    .map(([a,b]) => [100+a,-50+b,z]);
  const faces: number[][][] = [];
  function quad(a:number[], b:number[], c:number[], d:number[]) { faces.push([a,b,c],[a,c,d]); }
  const half = short ? .9 : 27, innerHalf = short ? .6 : 26;
  const base=loop(1,half,20), top=loop(1,half,26);
  const inner=loop(width/2,innerHalf,20), upper=loop(width/2,innerHalf,26);
  for (let i=0;i<4;i++) {
    const j=(i+1)%4;
    quad(base[i],base[j],top[j],top[i]);
    if (width) {
      quad(inner[j],inner[i],upper[i],upper[j]);
      quad(top[i],top[j],upper[j],upper[i]);
      quad(base[j],base[i],inner[i],inner[j]);
    }
  }
  if (!width) {
    quad(top[0],top[1],top[2],top[3]);
    quad(base[3],base[2],base[1],base[0]);
  }
  const data = Buffer.alloc(84 + faces.length * 50);
  data.writeUInt32LE(faces.length,80);
  faces.forEach((face,i) => face.flat().forEach((v,j) => data.writeFloatLE(v,96+i*50+j*4)));
  return data;
}

async function gapPreview(page: Page,afterWidth=0,short=false) {
  await fixture(page);
  let reads=0,posts=0;
  await page.route("**/api/projects/qa-guided/mesh**",route=>{
    if(route.request().method()==="GET"){
      reads++;
      return route.fulfill({body:windowStl(route.request().url().includes("original=1")?1:afterWidth,short)});
    }
    posts++;
    return route.fulfill({json:{preview:{id:"wall-change",parent:"version-b",created:Date.now(),original:false,
      report:{...report,operation:"thicken",quality:{singular_vertices:0},material_change:true,thicken:{
        before_mm:[2,54,6],after_mm:[2,54,6],pitch_mm:0.15,offset_mm:0.45,genus_before:1,genus_after:afterWidth?1:0}}}}});
  });
  await page.getByRole("button",{name:"Thicken walls"}).click();
  await page.getByRole("button",{name:"Preview change"}).click();
  await page.getByRole("button",{name:"Compare a cut"}).click();
  return {count:()=>({reads,posts}),cut:page.getByRole("dialog",{name:"Compare a cut"})};
}

test("a filled gap stays registered on both views and navigation clears the marker",async ({page})=>{
  await page.setViewportSize({width:320,height:568});
  const {count,cut}=await gapPreview(page);
  const button=(name:string)=>cut.getByRole("button",{name,exact:true});
  await button("Find filled gaps").press("Enter");
  await expect(cut.getByText(/gap filled in at the dot/)).toBeVisible();
  await expect(cut.getByText("Spot 1 of 3")).toBeVisible();
  const height=await cut.getByRole("spinbutton").inputValue();
  for(const mode of ["Before","After"]){
    await button(mode).click();
    await expect(cut.getByText(mode==="Before"?/Air at the dot/:/Material at the dot/)).toBeVisible();
    await expect(cut.getByRole("spinbutton")).toHaveValue(height);
    const pixel=await cut.getByRole("img").evaluate((c:HTMLCanvasElement)=>
      Array.from(c.getContext("2d")!.getImageData(c.width/2,c.height/2,1,1).data));
    expect(pixel).toEqual([255,255,255,255]);
  }
  await button("Next spot").press("Enter");
  await expect(cut.getByText("Spot 2 of 3")).toBeVisible();
  expect(await cut.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await button("Zoom in").click();
  await button("Zoom in").click();
  await expect(button("Zoom in")).toBeDisabled();
  for(let i=0;i<5;i++) await button("Zoom out").click();
  await expect(button("Zoom out")).toBeDisabled();
  await expect(cut.getByText(/at the dot/)).toHaveCount(0);
  await button("Show spot 2").click();
  await expect(cut.getByText("Spot 2 of 3")).toBeVisible();
  await button("Next spot").press("Enter");
  await expect(cut.getByText("Spot 3 of 3")).toBeVisible();
  await button("Next spot").press("Enter");
  await expect(cut.getByText("Spot 1 of 3")).toBeVisible();
  await button("Fit").click();
  await expect(cut.getByText(/inside the ring/)).toBeVisible();
  await expect(cut.getByText(/at the dot/)).toHaveCount(0);
  const canvas=await cut.getByRole("img").boundingBox();
  const header=await cut.locator("header").boundingBox();
  expect(canvas!.y).toBeGreaterThanOrEqual(header!.y+header!.height-1);
  // The first example has negative Y relative to the translated centre.
  // Its full-cut locator must be at the bottom.
  const ring=await cut.getByRole("img").evaluate((c:HTMLCanvasElement)=>{
    const pixels=c.getContext("2d")!.getImageData(0,0,c.width,c.height).data;
    let low=c.height,high=0;
    for(let i=0;i<pixels.length;i+=4){
      if(pixels[i]===255 && pixels[i+1]===255 && pixels[i+2]===255){
        const y=Math.floor(i/4/c.width);
        low=Math.min(low,y);
        high=Math.max(high,y);
      }
    }
    return [low,high];
  });
  expect(ring[0]).toBeGreaterThan(690);
  expect(ring[1]-ring[0]).toBeGreaterThan(45);
  await button("Raise cut").click();
  await expect(cut.getByText(/inside the ring/)).toHaveCount(0);
  await button("Show spot 1").click();
  await expect(cut.getByRole("spinbutton")).toHaveValue(height);
  for(let i=0;i<4;i++) await button("Zoom out").click();
  await expect(cut.getByText(/· 1×$/)).toBeVisible();
  await expect(button("Zoom out")).toBeDisabled();
  await button("Show spot 1").click();
  await expect(cut.getByText(/gap filled in at the dot/)).toBeVisible();
  await button("Raise cut").click();
  await expect(cut.getByText(/at the dot/)).toHaveCount(0);
  await button("Back to preview").click();
  await expect(page.getByRole("button",{name:"Save as new version"})).toBeDisabled();
  expect(count()).toEqual({posts:1,reads:2});
});

test("a single spot keeps keyboard focus inside the comparison",async ({page})=>{
  const {cut}=await gapPreview(page,0,true);
  await cut.getByRole("button",{name:"Find filled gaps"}).press("Enter");
  await expect(cut.getByText(/gap filled in at the dot/)).toBeVisible();
  await expect(cut.getByRole("button",{name:"Next spot"})).toHaveCount(0);
  await expect(cut.getByRole("button",{name:"Both"})).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(cut).toBeHidden();
  await page.getByRole("button",{name:"Compare a cut"}).click();
  await expect(cut.getByRole("button",{name:"Find filled gaps"})).toBeVisible();
  await expect(cut.getByText(/at the dot/)).toHaveCount(0);
});

test("cancel and manual navigation interrupt a pending search",async ({page})=>{
  await page.clock.install({time:new Date("2026-01-01T00:00:00Z")});
  const {cut}=await gapPreview(page);
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  const button=(name:string)=>cut.getByRole("button",{name,exact:true});
  for(const name of ["Cancel search","Before","Raise cut"]){
    await button("Find filled gaps").evaluate((b:HTMLButtonElement)=>b.click());
    await expect(button("Cancel search")).toBeVisible();
    await button(name).evaluate((b:HTMLButtonElement)=>b.click());
    await page.clock.runFor(250);
    await expect(button("Find filled gaps")).toBeVisible();
    await expect(cut.getByText(/at the dot/)).toHaveCount(0);
  }
  await expect(button("Before")).toHaveAttribute("aria-pressed","true");
  await page.clock.resume();
});

test("a narrower slot retains the fit warning without a false closure",async ({page})=>{
  const {count,cut}=await gapPreview(page,.4);
  await cut.getByRole("button",{name:"Find filled gaps"}).click();
  await expect(cut.getByText(/No example found in these cuts/)).toBeVisible();
  await expect(cut.getByText(/at the dot/)).toHaveCount(0);
  await cut.getByRole("button",{name:"Back to preview"}).click();
  await expect(page.getByRole("checkbox",{name:/narrower openings/})).not.toBeChecked();
  expect(count()).toEqual({posts:1,reads:2});
});

test("a failed view requires a successful retry and fresh acknowledgement on a phone", async ({ page }) => {
  await page.setViewportSize({width: 320, height: 568});
  const state = await fixture(page, {material: true});
  let before = 0, after = 0, edits = 0;
  await page.route("**/qa-guided/mesh**", route => {
    const request = route.request();
    if (request.method() === "POST") {
      if (!request.postDataJSON().previewId) edits++;
      return route.fallback();
    }
    if (request.url().includes("original=1")) {
      before++;
      return route.fallback();
    }
    after++;
    if (after === 1) return route.fulfill({status: 503});
    if (after === 2) return route.fulfill({body: Buffer.alloc(84)});
    if (after === 3) return route.fulfill({body: binaryTriangle(NaN)});
    if (after === 4) return route.fulfill({body: binaryTriangle(0).fill(0, 96)});
    return route.fallback();
  });
  await page.getByRole("button", {name: "Rotate", exact: true}).click();
  await page.getByRole("button", {name: "Preview change"}).click();
  const dialog = page.getByRole("dialog", {name: "Mesh operation preview"});
  const check = dialog.getByRole("checkbox");
  const save = dialog.getByRole("button", {name: "Save as new version"});
  const retry = dialog.getByRole("button", {name: "Retry after view"});
  for (let i = 1; i <= 4; i++) {
    await expect.poll(() => after).toBe(i);
    await expect(retry).toBeVisible();
    await expect(check).toBeDisabled();
    await expect(save).toBeDisabled();
    await retry.press("Enter");
  }
  await expect(check).toBeEnabled();
  await check.check();
  await expect(save).toBeEnabled();
  await dialog.locator("canvas").first().dispatchEvent("webglcontextlost");
  await expect(dialog.getByRole("button", {name: "Retry before view"})).toBeVisible();
  await expect(check).not.toBeChecked();
  await expect(save).toBeDisabled();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect({before, after, edits}).toEqual({before: 1, after: 5, edits: 1});
  expect(state.saved()).toBe(false);
  await dialog.getByRole("button", {name: "Discard preview"}).press("Enter");
  await expect(dialog).toHaveCount(0);
});

test("late preview data cannot enable a replacement comparison without both views", async ({page}) => {
  const state = await fixture(page);
  const releases: (() => void)[] = [];
  await page.route("**/qa-guided/mesh?preview=*&original=1", async route => {
    await new Promise<void>(resolve => releases.push(resolve));
    await route.fallback();
  });
  await page.getByRole("button", {name: "Rotate", exact: true}).click();
  const preview = page.getByRole("button", {name: "Preview change"});
  const dialog = page.getByRole("dialog", {name: "Mesh operation preview"});
  const save = dialog.getByRole("button", {name: "Save as new version"});
  await preview.click();
  await expect.poll(() => releases.length).toBe(1);
  await expect(save).toBeDisabled();
  await page.keyboard.press("Escape");
  await preview.click();
  await expect.poll(() => releases.length).toBe(2);
  releases[0]();
  await expect(save).toBeDisabled();
  expect(state.saved()).toBe(false);
  releases[1]();
  await expect(save).toBeEnabled();
});

test("open surfaces have no wall reading and repair is explicit, local and version-specific", async ({page}) => {
  await fixture(page, {broken:true});
  const warning = page.getByRole("region", {name:"Print check"});
  const start = warning.getByRole("button", {name:"Preview fixing holes"});
  let attempts = 0;
  await page.route("**/api/projects/qa-guided/mesh", async route => {
    expect(route.request().postDataJSON()).toEqual({operation:"repair",generationId:"version-b",original:false});
    attempts++;
    if (attempts === 1) return route.fulfill({status:422,json:{error:"Repair rejected: failed shape check"}});
    return route.fulfill({json:{preview:{id:"repaired",parent:"version-b",original:false,created:Date.now(),
      report:{...report,operation:"repair",quality:{singular_vertices:0},input_watertight:false}}}});
  });
  await expect(warning.getByText(/Wall thickness is unknown/)).toBeVisible();
  await expect(page.getByText("Show thin spots")).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Paid review"})).toHaveCount(0);
  expect(attempts).toBe(0);
  const section = page.getByRole("button", {name:"Cross-section", exact:true});
  await expect(section).toBeVisible();
  await start.press("Enter");
  await expect(start).toHaveCount(0);
  await expect(section).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", {name:"Saved STL cross-section"})).toBeVisible();
  await page.keyboard.press("Escape");
  expect(attempts).toBe(1);
  await expect(warning.getByRole("button", {name:"Retry repair preview"})).toBeVisible();
  await expect(warning.getByText(/This version is unchanged/)).toBeVisible();
  await expect(warning.getByText(/Repair rejected:/)).not.toBeVisible();
  await warning.getByText("Why repair stopped").click();
  await expect(warning.getByText(/Repair rejected:/)).toBeVisible();
  await select(page, 1);
  await expect(start).toHaveCount(0);
  await expect(page.getByText(/Repair rejected:/)).toHaveCount(0);
  await select(page, 2);
  await start.click();
  const dialog = page.getByRole("dialog", {name:"Mesh operation preview"});
  await expect(dialog.getByText(/Repair closed the surface/)).toBeVisible();
  await expect(dialog.getByRole("button",{name:"Save as new version"})).toBeEnabled();
  await dialog.getByRole("button",{name:"Discard preview"}).click();
  expect(attempts).toBe(2);
});

test("quick preview distinguishes failure from refusal and ignores a late failure after switching back", async ({page}) => {
  await page.setViewportSize({width: 360, height: 720});
  const state = await fixture(page, {broken:true});
  const warning = page.getByRole("region", {name:"Print check"});
  const start = warning.getByRole("button", {name:"Preview fixing holes"});
  const retry = warning.getByRole("button", {name:"Retry repair preview"});
  const held = Promise.withResolvers<void>();
  let attempts = 0;
  await page.route("**/api/projects/qa-guided/mesh", async route => {
    expect(route.request().postDataJSON()).toEqual({operation:"repair",generationId:"version-b",original:false});
    attempts++;
    if (attempts === 1) return route.fulfill({status:422,json:{error:"Mesh operation failed"}});
    if (attempts === 2) return route.fulfill({status:503,json:{error:"Service unavailable"}});
    if (attempts === 3) await held.promise;
    return route.fulfill({status:422,json:{error:"Collapsed triangles remain. Original retained."}});
  });
  await start.click();
  await expect(warning.getByRole("alert")).toContainText("No preview available");
  await expect(start).toHaveCount(0);
  await warning.getByText("Preview details").click();
  await expect(warning.getByText("Mesh operation failed")).toBeVisible();
  await retry.press("Enter");
  await expect(warning.getByRole("alert")).toContainText("Try again later");
  expect(attempts).toBe(2);
  await retry.click();
  await expect.poll(()=>attempts).toBe(3);
  await select(page,1);
  await select(page,2);
  held.resolve();
  await expect(start).toBeEnabled();
  await expect(warning.getByRole("alert")).toHaveCount(0);
  await start.click();
  await expect(warning.getByText(/Some faces collapsed/)).toBeVisible();
  await expect(page.getByRole("link",{name:"Download STL · Version 2"})).toHaveAttribute("href",/version-b/);
  state.owner("next@example.invalid");
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await expect(start).toBeEnabled();
  await expect(warning.getByRole("alert")).toHaveCount(0);
  expect(attempts).toBe(4);
});

test("compare a smoothing cut at the same height without another edit or download", async ({page}) => {
  await page.setViewportSize({width:320,height:568});
  await fixture(page,{broken:true});
  let edits=0, reads=0;
  await page.route("**/qa-guided/mesh**", async route => {
    if (route.request().method() === "GET") { reads++; return route.fallback(); }
    edits++;
    return route.fulfill({json:{preview:{id:"smoothed",parent:"version-b",original:false,created:Date.now(),
      report:{...report,operation:"smooth",material_change:true,max_displacement_mm:.593,
        input_watertight:false,watertight:false,quality:{boundary_edges:182,warnings:[]}}}}});
  });
  await page.getByRole("button",{name:"Smooth surface"}).click();
  await page.getByRole("button",{name:"Preview change"}).click();
  const preview=page.getByRole("dialog",{name:"Mesh operation preview"});
  await expect(preview.getByText(/Smoothing moved the surface up to 0.59 mm/)).toBeVisible();
  await expect(preview.getByText(/Gaps remain/)).toBeVisible();
  await expect(preview.getByRole("button",{name:"Preview fixing holes"})).toHaveCount(0);
  const compare=preview.getByRole("button",{name:"Compare a cut"});
  await compare.press("Enter");
  const cut=page.getByRole("dialog",{name:"Compare a cut"});
  await expect(cut.getByRole("img",{name:/Both at 0.5 mm/})).toBeVisible();
  const height=cut.getByRole("spinbutton",{name:/Height above original base/});
  await height.fill("0.25");
  await cut.getByRole("button",{name:"Before",exact:true}).click();
  await expect(cut.getByRole("img",{name:/Before at 0.25 mm/})).toBeVisible();
  await cut.getByRole("img").click({position: {x: 3, y: 4}});
  await expect(cut.getByText(/2×/)).toBeVisible();
  await cut.getByRole("button",{name:"Zoom in"}).click();
  await expect(cut.getByText(/Outlines outside this view/)).toBeVisible();
  await cut.getByRole("button",{name:"Fit"}).click();
  await cut.getByRole("button",{name:"Zoom in"}).click();
  await cut.getByRole("button",{name:"Pan right"}).click();
  await cut.getByRole("button",{name:"After",exact:true}).click();
  await expect(cut.getByRole("img",{name:/After at 0.25 mm/})).toBeVisible();
  await height.fill("20");
  await expect(height).toHaveAttribute("aria-invalid","true");
  await expect(cut.getByRole("img")).toHaveCount(0);
  await height.fill("0.25");
  await cut.getByRole("slider").press("ArrowRight");
  await expect(cut.getByRole("img",{name:/After at 0.251 mm/})).toBeVisible();
  expect(await cut.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.setViewportSize({width:568,height:320});
  await cut.getByRole("button",{name:"Fit"}).click();
  expect(await cut.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(cut).toHaveCount(0);
  await expect(compare).toBeFocused();
  await expect(preview).toBeVisible();
  await expect(preview.getByRole("checkbox")).not.toBeChecked();
  await compare.click();
  await expect(cut.getByRole("img")).toBeVisible();
  await preview.locator("canvas").last().dispatchEvent("webglcontextlost");
  await expect(cut).toHaveCount(0);
  await expect(preview.getByRole("button",{name:/Retry after view/})).toBeVisible();
  await expect(preview.getByRole("checkbox")).toBeDisabled();
  await preview.getByRole("button",{name:"Discard preview"}).click();
  expect({edits,reads}).toEqual({edits:1,reads:2});
});

test("a saved child stays selected even when the project refresh fails", async ({page}) => {
  const state = await fixture(page);
  await select(page,1);
  const button = (name:string) => page.getByRole("button",{name,exact:true});
  await button("Rotate").click();
  await button("Preview change").click();
  const save = button("Save as new version");
  await expect(save).toBeEnabled();
  let reads = 0, writes = 0;
  await page.route("**/api/projects/qa-guided", route => {
    reads++;
    return route.fulfill({status:503});
  });
  await page.route("**/qa-guided/mesh", async route => {
    if (route.request().postDataJSON().previewId) writes++;
    else expect(route.request().postDataJSON().generationId).toBe("version-c");
    await route.fallback();
  });
  await save.click();
  await expect.poll(state.saved).toBe(true);
  await expect.poll(()=>reads).toBeGreaterThan(0);
  const link = page.getByRole("link",{name: /^Download STL · Version \d+$/});
  await expect(link).toHaveAttribute("href", /version-c/);
  await expect(page.getByText(/1 × 1 × 2 mm/)).toBeVisible();
  await button("Rotate").click();
  await button("Preview change").click();
  await button("Discard preview").click();
  expect(writes).toBe(1);
  await page.unroute("**/api/projects/qa-guided");
  await page.reload();
  await expect(link).toHaveAttribute("href",/version-c/);
});

test("a delayed refresh cannot substitute a different version for the saved child", async ({page}) => {
  await fixture(page);
  await select(page,1);
  await page.getByRole("button",{name:"Rotate",exact:true}).click();
  await page.getByRole("button",{name:"Preview change"}).click();
  const save=page.getByRole("button",{name:"Save as new version"});
  await expect(save).toBeEnabled();
  let finish!:()=>void;
  const delayed = new Promise<void>(resolve => {finish=resolve});
  let reads=0;
  await page.route("**/api/projects/qa-guided", async route => {
    if (++reads === 1) {
      await delayed;
      return route.fulfill({json:{project:{id:"qa-guided",owner_identity:"qa@example.invalid"},generations:[generation("version-b")],tasks:[],messages:[],jobs:[]}});
    }
    if (reads===2) return route.fallback();
    return route.fulfill({status:403});
  });
  const link=page.getByRole("link",{name: /^Download STL · Version \d+$/});
  try {
    await save.click();
    await expect.poll(()=>reads).toBe(1);
    await expect(link).toHaveAttribute("href",/version-c/);
    await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")));
    await expect.poll(()=>reads).toBe(2);
    await expect(link).toHaveAttribute("href",/version-c/);
  } finally {finish();}
  await expect(page.getByRole("button",{name:/^Version 3,/})).toHaveAttribute("aria-pressed","true");
  await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")));
  await expect.poll(()=>reads).toBe(3);
  await expect(link).toHaveCount(0);
  await expect(page.getByText(/model is unavailable/i)).toBeVisible();
});

test("a receipt for another parent cannot select its child", async ({page}) => {
  await fixture(page);
  await select(page,1);
  await page.getByRole("button",{name:"Rotate",exact:true}).click();
  await page.getByRole("button",{name:"Preview change"}).click();
  const save=page.getByRole("button",{name:"Save as new version"});
  await expect(save).toBeEnabled();
  await page.route("**/qa-guided/mesh",route=>route.fulfill({json:{generation:{
    ...generation("wrong"),parent_generation_id:"version-b",
  }}}));
  await save.click();
  await expect(page.getByRole("alert").filter({hasText:/confirm the saved version/})).toBeVisible();
  await page.getByRole("button",{name:"Discard preview"}).click();
  await expect(page.getByRole("link",{name: /^Download STL · Version \d+$/})).toHaveAttribute("href",/version-a/);
});

test("an absent pinned version offers refresh without substituting another download or edit", async ({page}) => {
  await fixture(page);
  await select(page,1);
  let reads=0;
  await page.route("**/api/projects/qa-guided", route => ++reads === 1
    ? route.fulfill({json:{project:{id:"qa-guided",owner_identity:"qa@example.invalid"},generations:[generation("version-b")],tasks:[],jobs:[],messages:[]}})
    : route.fallback());
  await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")));
  const refresh=page.getByRole("button",{name:"Refresh versions"});
  await expect(refresh).toBeVisible();
  await expect(page.getByText("No successful render yet")).toHaveCount(0);
  const link=page.getByRole("link",{name: /^Download STL · Version \d+$/});
  await expect(link).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Fix holes"})).toHaveCount(0);
  await expect(page.getByRole("button",{name:/^Version 1,/})).toHaveAttribute("aria-pressed","false");
  await refresh.click();
  await expect(link).toHaveAttribute("href",/version-a/);
});

test("point contacts preserve wall warnings and constrain only the affected edit", async ({ page }) => {
  await fixture(page, {pinched:true});
  const warning = page.getByText("Surfaces touch at a point");
  await expect(warning).toBeVisible();
  await expect(page.getByText("Thin walls may also disappear.")).toBeVisible();
  await expect(page.getByRole("button", {name:"Show thin spots"})).toBeVisible();
  await page.getByRole("button", {name:"Thicken walls"}).click();
  await expect(page.getByText(/Separate or join/)).toBeVisible();
  await expect(page.getByRole("button", {name:"Preview change"})).toHaveCount(0);
  await page.getByRole("button", {name:"Fill interior"}).click();
  await expect(page.getByText(/Filling may fuse/)).toBeVisible();
  await expect(page.getByRole("button", {name:"Preview change"})).toBeEnabled();
  await select(page, 1);
  await expect(warning).toHaveCount(0);
  await page.getByRole("button", {name:"Thicken walls"}).click();
  await expect(page.getByRole("button", {name:"Preview change"})).toBeEnabled();
});

const digest = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");
const inspection = {
  schema:1, flat:false, sha256:digest(stl), faces:4, watertight:true, winding_consistent:true, positive_volume:true,
  quality:{ status:"basic_topology_passed", boundary_edges:0, nonmanifold_edges:0, surface_components:1,
    singular_vertices:0, degenerate_faces:0, warnings:[], unchecked:["supports"],
    thin_region_screen:{samples:256,hits:256,screening_distance_mm:0.4,below_screening_distance:0,p05_mm:1,median_mm:1} },
};

test("a saved thickening keeps its opening caution through checks, scoped to the selected version", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  function thickened(id: string, after: number) {
    return { ...generation(id), operation_report: JSON.stringify({
      ...report, operation: "thicken", rotation: null, material_change: true, quality: inspection.quality,
      thicken: { before_mm: [1,1,1], after_mm: [2,2,2], pitch_mm: .15, offset_mm: .45, genus_before: 1, genus_after: after },
    }) };
  }
  await page.route("**/api/projects/qa-guided", route => route.fulfill({ json: {
    project: { id: "qa-guided", owner_identity: "qa@example.invalid", name: "Guided QA", created_at: 1000, updated_at: 1000 },
    generations: [thickened("version-a", 1), thickened("version-b", 0)], messages: [], tasks: [], jobs: [], models: [],
  } }));
  await page.route("**/api/files/version-b/stl?*", route => route.fulfill({ body: stl, contentType: "model/stl" }));
  let thin = false;
  await page.route("**/api/files/version-b/check", route => route.fulfill({ json: {
    generation: "version-b", result: thin ? { ...inspection, quality: { ...inspection.quality, status: "needs_review",
      thin_region_screen: { ...inspection.quality.thin_region_screen, below_screening_distance: 32, p05_mm: .2 },
    } } : inspection,
  } }));
  await page.reload();
  const panel = page.getByRole("region", { name: "Print check" });
  const caution = page.getByText(/Some openings may have closed/);
  const check = page.getByRole("button", { name: "Check this STL" });
  await expect(check).toBeEnabled();
  await expect(panel.getByRole("heading", { name: "Some openings may have closed" })).toBeInViewport({ ratio: 1 });
  await expect(caution).toHaveCount(1);
  await expect(panel.getByText(/Check a cross-section/)).toBeVisible();
  await check.press("Enter");
  await expect(caution).toBeFocused();
  await expect(panel.getByText("No issues found in these checks")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Download STL · Version 2" })).toHaveAttribute("href", /version-b/);
  await select(page, 1);
  await expect(caution).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Download STL · Version 1" })).toHaveAttribute("href", /version-a/);
  thin = true;
  await select(page, 2);
  await guided(page);
  await check.press("Enter");
  await expect(panel.getByRole("heading", { name: "Walls may disappear in print" })).toBeFocused();
  await expect(panel.getByRole("button", { name: "Show thin spots" })).toBeVisible();
  await expect(caution).toHaveCount(1);
  await expect(panel.getByText(/Some openings may have closed/)).toBeVisible();
});

test("inspect an ASCII import on a phone without touching the checklist or changing versions", async ({page})=>{
  await page.setViewportSize({width:320,height:700});
  await fixture(page);
  let calls=0;
  const raw = stl.toUpperCase();
  await page.route("**/api/files/version-a/stl?*",route=>route.fulfill({body:raw,contentType:"model/stl"}));
  await page.route("**/api/files/*/check", async route=>{
    expect(route.request().headers()["x-stl-sha256"]).toEqual(digest(raw));
    expect(route.request().method()).toBe("POST");
    calls++;
    await route.fulfill({json:{generation:"version-a",result:{...inspection,sha256:digest(raw)}}});
  });
  await select(page,1);
  await guided(page);
  const checkbox=page.getByRole("checkbox",{name:"I inspected the shape"});
  await checkbox.check();
  const button=page.getByRole("button",{name:"Check this STL"});
  await expect(button).toBeEnabled();
  expect(calls).toBe(0);
  await button.press("Enter");
  await expect(page.getByText("No issues found in these checks")).toBeFocused();
  await expect(checkbox).toBeChecked();
  await expect(page.getByRole("heading",{name:/Inspect version 1 · 1\/3/})).toBeVisible();
  await expect(page.getByRole("link",{name:"Download STL · Version 1"})).toHaveAttribute("href",/version-a/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await select(page,2);
  await expect(page.getByText("No issues found in these checks")).toHaveCount(0);
  await select(page,1);
  await expect(button).toBeEnabled();
  expect(calls).toBe(1);
});

test("read only the selected STL and recover from an invalid check without a paid call", async ({page})=>{
  await fixture(page,{colored:true});
  const hash=digest(binaryTriangle(3));
  let calls=0;
  await page.route("**/api/files/*/check",async route=>{
    calls++;
    expect(route.request().headers()["x-stl-sha256"]).toEqual(hash);
    const result={...inspection,faces:1,flat:true,watertight:false,positive_volume:null,sha256:hash,
      quality:{...inspection.quality,status:"needs_review",boundary_edges:3,singular_vertices:null,thin_region_screen:null}};
    const generation=calls===1 ? "version-a" : "version-b";
    await route.fulfill({json:{generation,result}});
  });
  await page.getByRole("button",{name:"Check this STL"}).click();
  await expect(page.getByText(/Couldn’t verify this check/)).toBeVisible();
  await expect(page.getByRole("button",{name:"Preview fixing holes"})).toHaveCount(0);
  await page.getByRole("button",{name:"Try again"}).click();
  await expect(page.getByText("This shape is flat")).toBeVisible();
  await expect(page.getByRole("button",{name:"Preview fixing holes"})).toHaveCount(0);
  await page.getByRole("button",{name:"Thicken walls"}).click();
  await expect(page.getByRole("button",{name:"Preview change"})).toHaveCount(0);
  expect(calls).toBe(2);
});

test("a late inspection cannot attach after leaving and returning or opening an edit",async({page})=>{
  await fixture(page);
  await select(page,1);
  const check=page.getByRole("button",{name:"Check this STL"});
  let calls=0;
  let release: (()=>void) | undefined;
  await page.route("**/api/files/*/check",async route=>{
    calls++;
    await new Promise<void>(resolve=>{release=resolve;});
    await route.fulfill({json:{generation:"version-a",result:inspection}}).catch(()=>{});
  });
  for (const edit of [false,true]) {
    await check.click();
    await expect.poll(()=>calls).toBe(edit?2:1);
    await expect(page.getByRole("button",{name:/Checking version 1/})).toBeDisabled();
    if(edit) {
      await page.getByRole("button",{name:"Rotate",exact:true}).click();
      await page.getByRole("button",{name:"Preview change"}).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.getByRole("button",{name:"Discard preview"}).click();
    } else {
      await select(page,2);
      await select(page,1);
    }
    release?.();
    await expect(check).toBeEnabled();
    await expect(page.getByText("No issues found in these checks")).toHaveCount(0);
  }
});

test("a saved check retains prior repair history and does not steal focus",async({page})=>{
  await fixture(page);
  const report = {watertight:true, faces_in:4,faces_out:4,bodies_in:1,bodies_out:1,volume_drift_pct:null,
    refused:"A repair removed detail. The original was kept.",rungs:[{name:"voxel remesh",result:"refused"}]};
  await page.route("**/api/projects/qa-guided",async route=>route.fulfill({json:{
    project:{id:"qa-guided",owner_identity:"qa@example.invalid",name:"Guided QA",created_at:1000,updated_at:1000},
    generations:[generation("version-a","trellis")],messages:[],tasks:[],models:[],
    jobs:[{id:"original",generation_id:"version-a",status:"done",report_json:JSON.stringify(report)}],
  }}));
  let release: (()=>void) | undefined;
  await page.route("**/api/files/*/check",async route=>{
    await new Promise<void>(resolve=>{release=resolve;});
    await route.fulfill({json:{generation:"version-a",result:{...inspection,rungs:{},refused:null}}});
  });
  await page.reload();
  await expect(page.getByText("Automatic repair stopped")).toBeVisible();
  await page.getByRole("button",{name:"Check this STL"}).press("Enter");
  await expect.poll(()=>!!release).toBe(true);
  const reset=page.getByRole("button",{name:"Reset view"});
  await reset.focus();
  release?.();
  await expect(page.getByRole("button",{name:/Checking version/})).toHaveCount(0);
  await expect(reset).toBeFocused();
  await expect(page.getByText("Automatic repair stopped")).toBeVisible();
  await page.getByText("Show checks").click();
  await expect(page.getByText(report.refused,{exact:true})).toBeVisible();
  await expect(page.getByText("No issues found in these checks")).toHaveCount(0);
});

test("a checked thin shell offers an explicit preview that can refuse, retry and return to its source",async({page})=>{
  await page.setViewportSize({width:320,height:680});
  await fixture(page,{thin:true});
  let attempts=0;
  const held=Promise.withResolvers<void>();
  await page.route("**/api/files/*/check",route=>route.fulfill({json:{generation:"version-a",result:{
    ...inspection,quality:{...inspection.quality,status:"needs_review",thin_region_screen:{
      ...inspection.quality.thin_region_screen,below_screening_distance:192,median_mm:.15,p05_mm:.1
    }}
  }}}));
  await page.route("**/api/projects/qa-guided/mesh",async route=>{
    expect(route.request().postDataJSON()).toEqual({operation:"thicken",generationId:"version-a"});
    attempts++;
    if(attempts===1) return route.fulfill({status:422,json:{error:"Thickness preview failed geometry checks"}});
    if(attempts===2) return route.fulfill({json:{preview:{id:"other",parent:"version-a",report:{...report,operation:"repair"}}}});
    await held.promise;
    return route.fulfill({json:{preview:{id:"thicker",parent:"version-a",created:Date.now(),original:false,report:{
      ...report,operation:"thicken",material_change:true,quality:{singular_vertices:0},thicken:{
        before_mm:[1,1,1],after_mm:[2,2,2],pitch_mm:.15,offset_mm:.45,genus_before:1,genus_after:0
      }
    }}}});
  });
  const warning=page.getByRole("region",{name:"Print check"});
  const button=warning.getByRole("button",{name:"Preview thicker walls"});
  await expect(warning.getByText("Walls may disappear in print")).toBeVisible();
  await expect(button).toHaveCount(0);
  await select(page,1);
  await guided(page);
  await page.getByRole("button",{name:"Check this STL"}).click();
  await expect(button).toBeVisible();
  await expect(warning.getByRole("button",{name:"Show thin spots"})).toBeVisible();
  await expect(warning.getByText(/Openings may close/)).toBeInViewport({ratio:1});
  await expect(button).toBeInViewport({ratio:1});
  await expect(warning.getByRole("button",{name:"Show thin spots"})).toBeInViewport({ratio:1});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(attempts).toBe(0);
  await button.press("Enter");
  await expect(warning.getByText(/This version is unchanged/)).toBeVisible();
  await expect(warning.getByText(/Thickness preview failed/)).not.toBeVisible();
  await expect(page.getByRole("link",{name:"Download STL · Version 1"})).toHaveAttribute("href",/version-a/);
  const retry = warning.getByRole("button",{name:"Retry thicker walls preview"});
  await expect(button).toHaveCount(0);
  await expect(warning.getByRole("button",{name:"Show thin spots"})).toBeVisible();
  await retry.click();
  await expect(warning.getByText(/match this preview/)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await retry.click();
  await expect(warning.getByText("Thickening walls…")).toBeVisible();
  await expect(button).toBeDisabled();
  await select(page,2);
  await expect(button).toHaveCount(0);
  await expect(page.getByText("Thickening walls…")).toHaveCount(0);
  held.resolve();
  const dialog=page.getByRole("dialog",{name:"Mesh operation preview"});
  await expect(dialog.getByRole("button",{name:"Save as new version"})).toBeDisabled();
  await dialog.getByRole("button",{name:"Return to source version"}).click();
  await expect(dialog.getByRole("button",{name:"Compare a cut"})).toBeVisible();
  await expect(dialog.getByRole("button",{name:"Save as new version"})).toBeDisabled();
  await dialog.getByRole("button",{name:"Discard preview"}).click();
  await expect(button).toHaveCount(0);
  expect(attempts).toBe(3);
});

test("locate checked surface examples in the saved file, never the colored proxy or another version", async ({page})=>{
  await page.setViewportSize({width:320,height:680});
  const state = await fixture(page,{colored:true});
  const raw = "solid samples\n" + [
    "vertex 0 0 0 vertex 4 0 0 vertex 0 2 0",
    "vertex 4 -2 2 vertex 4 6 2 vertex 4 -2 4",
    "vertex 0 8 2 vertex 0 8 6 vertex 2 8 2",
  ].map(v=>"facet normal 0 0 1 outer loop "+v+" endloop endfacet").join(" ")+"\nendsolid samples";
  await page.route("**/api/files/version-b/stl?*",route=>route.fulfill({body:raw,contentType:"model/stl"}));
  let calls=0;
  await page.route("**/api/files/*/check", async route=>{
    expect(route.request().headers()["x-stl-sha256"]).toEqual(digest(raw));
    calls++;
    const quality={...inspection.quality,status:"needs_review",surface_components:3,boundary_edges:9,
      thin_region_screen:null,singular_vertices:null,surface_examples:[0,1,2].map(face=>({face,faces:1}))};
    await route.fulfill({json:{generation:"version-b",result:{...inspection,faces:3,sha256:digest(raw),
      positive_volume:null,watertight:false,quality}}});
  });
  await select(page,1);
  await select(page,2);
  await expect.poll(state.colorLoaded).toBe(true);
  const locate = page.getByRole("button",{name:"Locate surfaces"});
  await expect(locate).toHaveCount(0);
  await page.getByRole("button",{name:"Check this STL"}).press("Enter");
  await locate.press("Enter");
  const modal=page.getByRole("dialog",{name:"Surface locations"});
  await expect(modal.getByText("Ring center · Y 0.5 · Z 0 mm")).toBeVisible();
  await expect(modal.getByRole("button",{name:"Previous"})).toBeDisabled();
  await modal.getByRole("button",{name:"Zoom in"}).press("Enter");
  await expect(modal.getByRole("img",{name:"Saved STL cut at X 2 mm"})).toBeVisible();
  // The focused view centers a vertical outline. Check the actual screenshot
  // after CSS downscaling, not just the high-resolution canvas backing store.
  const png = await modal.getByRole("img").screenshot();
  const lit = await page.evaluate(async data => {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], {type:"image/png"}));
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(Math.floor(image.width/2)-2,Math.floor(image.height/2)-2,5,5);
    return Array.from(pixels.data).filter((value,i)=>i%4===1 && value>140).length;
  }, png.toString("base64"));
  expect(lit).toBeGreaterThanOrEqual(5);
  const next=modal.getByRole("button",{name:"Next"});
  await next.press("Enter");
  await expect(modal.getByText("Ring center · X 4 · Z 2.5 mm")).toBeVisible();
  await expect(modal.getByRole("button",{name:"Zoom in"})).toBeVisible();
  await next.press("Enter");
  await expect(modal.getByText("Ring center · X 0.5 · Y 8 mm")).toBeVisible();
  await expect(next).toBeDisabled();
  expect(await modal.evaluate(d=>d.scrollWidth<=d.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(locate).toBeFocused();
  await select(page,1);
  await expect(locate).toHaveCount(0);
  await select(page,2);
  await expect(locate).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Check this STL"})).toBeEnabled();
  expect(calls).toBe(1);
});

test("sealed fill needs a visible change and fresh consent for this preview", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 620 });
  await fixture(page);
  const after = windowStl(0, true);
  // Nest a reversed, half-size box in the rectangular exterior.
  const inner = Buffer.from(after.subarray(84));
  for (let f = 0; f < inner.length; f += 50) {
    const corners = Buffer.from(inner.subarray(f + 12, f + 48));
    [100, -50, 23].forEach((center, axis) => {
      for (let i = 0; i < 3; i++) {
        const coordinate = corners.readFloatLE((2 - i) * 12 + 4 * axis);
        inner.writeFloatLE((coordinate + center) / 2, f + 12 + i * 12 + 4 * axis);
      }
    });
  }
  const before = Buffer.concat([after, inner]);
  before.writeUInt32LE(24, 80);
  const narrow = Buffer.from(before);
  for (let f = after.length; f < narrow.length; f += 50) {
    for (let v = f + 12; v < f + 48; v += 12) {
      narrow.writeFloatLE(100 + (narrow.readFloatLE(v) - 100) / 100, v);
    }
  }
  let previews = 0;
  await page.route("**/api/projects/qa-guided/mesh**", route => {
    const req = route.request();
    if (req.method() === "GET") {
      const baseline = previews === 2 ? narrow : before;
      return route.fulfill({ body: req.url().includes("original=1") ? baseline : after });
    }
    const body = req.postDataJSON();
    if (body.previewId) return route.fallback();
    expect(body.operation).toBe("cavities");
    return route.fulfill({ json: { preview: {
      id: "fill-" + ++previews, parent: "version-b", created: Date.now(), original: false,
      report: { ...report, operation: "cavities", faces_in: 24, faces_out: 12, material_change: true,
        quality: { singular_vertices: 0 },
        cavities: { before_mm3: 18.9, after_mm3: 21.6, voids_mm3: [2.7], heights_mm: [1] } },
    } } });
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const consent = page.getByRole("checkbox", { name: /fill all sealed spaces/ });
  const save = button("Save as new version");
  const cut = page.getByRole("dialog", { name: "Compare a cut" });
  for (let n = 1; n <= 2; n++) {
    if (n === 1) await button("Fill interior").click();
    await page.getByRole("combobox", { name: "Method" }).selectOption("sealed");
    await button("Preview change").click();
    await expect(page.getByText(/1 sealed space filled/)).toBeVisible();
    await expect(consent).not.toBeChecked();
    await expect(consent).toBeDisabled();
    await expect(save).toBeDisabled();
    await button("Compare a cut").press("Enter");
    await expect(cut.getByText(/No clear fill/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(consent).toBeDisabled();
    await button("Compare a cut").click();
    await cut.getByRole("spinbutton").fill("3");
    if (n === 2) {
      await expect(cut.getByText(/No clear fill/)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(consent).toBeDisabled();
      await button("Compare a cut").click();
      await cut.getByRole("spinbutton").fill("3");
      for (let step = 0; step < 3; step++) await button("Zoom in").click();
    }
    await expect(cut.getByText(/Added material is shaded/)).toHaveCount(1);
    await button("Back to preview").click();
    await expect(consent).toBeEnabled();
    await expect(save).toBeDisabled();
    await consent.check();
    await expect(save).toBeEnabled();
    if (n === 1) await button("Discard preview").click();
  }
  const pending = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/mesh"));
  await save.click();
  expect((await pending).postDataJSON()).toEqual({ previewId: "fill-2", generationId: "version-b", acceptMaterialChange: true });
});

test("identify the filled version when the outside looks the same", async ({ page }) => {
  await page.setViewportSize({width: 320, height: 640});
  await fixture(page, {savedFill: true});
  const selected = page.getByText("Version 2 · Filled 2 sealed spaces", {exact: true});
  const thumb = page.getByRole("button", {name: "Version 2, Filled 2 sealed spaces"});
  await expect(selected).toBeVisible();
  await expect(thumb).toHaveAttribute("title", /^Filled 2 sealed spaces/);
  await select(page, 1);
  await expect(selected).toHaveCount(0);
  await thumb.click();
  await expect(selected).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("a closed model with multiple surfaces points to the fill choice without claiming holes",async({page})=>{
  await fixture(page);
  await select(page,1);
  await page.route("**/api/files/version-a/check",route=>route.fulfill({json:{
    generation:"version-a",result:{...inspection,quality:{...inspection.quality,status:"needs_review",surface_components:3,
      thin_region_screen:{...inspection.quality.thin_region_screen,below_screening_distance:256,p05_mm:.12,median_mm:.13}}}
  }}));
  await page.getByRole("button",{name:"Check this STL"}).click();
  await expect(page.getByText("Walls may disappear in print")).toBeVisible();
  await page.getByRole("button",{name:"Thicken walls"}).click();
  await expect(page.getByText(/separate parts or hollow spaces.*Fill sealed spaces only/)).toBeVisible();
  await expect(page.getByText(/Inspect the gaps first/)).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Preview change"})).toHaveCount(0);
  await page.getByRole("button",{name:"Fill interior"}).click();
  await expect(page.getByRole("combobox",{name:"Method"})).toHaveValue("rebuild");
});

test("a lost save response keeps the preview and retry uses the same preview id",async({page})=>{
  await fixture(page);
  await select(page,1);
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  await button("Rotate").click();
  await button("Preview change").click();
  const save=button("Save as new version");
  await expect(save).toBeEnabled();
  const requests: string[]=[];
  await page.route("**/api/projects/qa-guided/mesh",route=>{
    requests.push(route.request().postDataJSON().previewId);
    return requests.length===1?route.abort("connectionreset"):route.fallback();
  });
  await save.click();
  await expect(page.getByRole("alert").filter({hasText:/Couldn’t confirm the save/})).toBeVisible();
  await expect(page.getByText(/build may still be running/)).toHaveCount(0);
  await expect(save).toBeEnabled();
  expect(requests).toEqual(["preview-1"]);
  await save.click();
  await expect(page.getByRole("link",{name:/Download STL · Version 3/})).toHaveAttribute("href",/version-c/);
  expect(requests).toEqual(["preview-1","preview-1"]);
});

test("width comparison measures the same local span by tap and keyboard at phone width", async ({page}) => {
  await page.setViewportSize({width:320, height:620});
  const {cut, count} = await gapPreview(page,.4,true);
  const button = (name:string) => cut.getByRole("button", {name,exact:true});
  const measure = button("Measure width");
  const x = cut.getByRole("spinbutton",{name:"Probe X (mm)"});
  const y = cut.getByRole("spinbutton",{name:"Probe Y (mm)"});
  await button("Before").click();
  await measure.press("Enter");
  await expect(button("Both")).toHaveAttribute("aria-pressed", "true");
  await x.fill("100");
  await y.fill("-50.2");
  await y.press("Enter");
  const result = cut.getByText("Before 1.00 mm", {exact:true});
  await expect(result).toBeVisible();
  await expect(cut.getByText("After 0.40 mm", {exact:true})).toBeVisible();
  await y.press("ArrowDown");
  await expect(y).toHaveValue("-50.3");
  await x.fill("");
  await expect(result).toHaveCount(0);
  const box = (await cut.getByRole("img").boundingBox())!;
  await page.mouse.click(box.x+box.width/2, box.y+box.height*.59);
  await expect(result).toBeVisible();
  expect(Number(await x.inputValue())).toBeCloseTo(100, 1);
  expect(Number(await y.inputValue())).toBeCloseTo(-50.2, 1);
  const point = await y.inputValue();
  expect(point).toMatch(/^-?\d+(?:\.\d{1,3})?$/);
  const mark = cut.locator("svg circle");
  const originalY = await mark.getAttribute("cy");
  await y.focus();
  await y.press("Enter");
  await expect(mark).toHaveAttribute("cy",originalY!);
  await button("After").click();
  await expect(result).toBeVisible();
  await expect(y).toHaveValue(point);
  await button("Zoom in").click();
  await expect(result).toBeVisible();
  await expect(y).toHaveValue(point);
  await button("Zoom in").click();
  await expect(cut.getByText(/Pan or zoom out/)).toBeVisible();
  await expect(result).toHaveCount(0);
  await button("Fit").click();
  await expect(result).toBeVisible();
  expect(await cut.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button("Raise cut").click();
  await expect(x).toHaveValue("");
  await expect(y).toHaveValue("");
  await expect(result).toHaveCount(0);
  const height = cut.getByRole("spinbutton",{name:/Height above/});
  await height.fill("0");
  await expect(cut.getByText(/Try another height/)).toBeVisible();
  await expect(result).toHaveCount(0);
  await height.fill("2.4");
  await x.fill("100");
  await y.fill("-50.2");
  await expect(result).toBeVisible();
  await measure.click();
  await expect(x).toHaveCount(0);
  await expect(cut.getByText(/Tap an outline/)).toBeVisible();
  await cut.getByRole("img").click();
  await expect(cut.getByText(/· 2×$/)).toBeVisible();
  await button("Back to preview").click();
  await expect(page.getByRole("checkbox",{name:/narrower openings/})).not.toBeChecked();
  expect(count()).toEqual({posts:1,reads:2});
});

test("a filled opening never measures across the entire solid after thickening", async ({page}) => {
  const {cut} = await gapPreview(page,0,true);
  const measure = cut.getByRole("button", {name:"Measure width"});
  await measure.click();
  await cut.getByRole("spinbutton",{name:"Probe X (mm)"}).fill("100");
  await cut.getByRole("spinbutton",{name:"Probe Y (mm)"}).fill("-50.2");
  await expect(cut.getByText(/Can’t match/)).toBeVisible();
  await cut.getByRole("button",{name:"Find filled gaps"}).click();
  await expect(cut.getByText(/gap filled in at the dot/)).toBeVisible();
  await expect(measure).toHaveAttribute("aria-pressed", "false");
  await measure.click();
  await expect(cut.getByText(/gap filled in at the dot/)).toHaveCount(0);
  await expect(cut.getByRole("spinbutton",{name:"Probe X (mm)"})).toHaveValue("");
});
