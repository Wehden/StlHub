import { readFile } from "node:fs/promises";
import { test, expect, type Page } from "@playwright/test";

const stl = "solid fixture\n" + [[[0,0,0],[0,1,0],[1,0,0]],[[0,0,0],[1,0,0],[0,0,1]],[[0,0,0],[0,0,1],[0,1,0]],[[1,0,0],[0,1,0],[0,0,1]]].map(face => "facet normal 0 0 0\nouter loop\n" + face.map(v => `vertex ${v.join(" ")}`).join("\n") + "\nendloop\nendfacet\n").join("") + "endsolid fixture";
const report = { operation: "orient", rotation: { axis: "x", degrees: 90 }, strength: null, watertight: true, input_watertight: true, faces_in: 4, faces_out: 4, p95_displacement_mm: 0, max_displacement_mm: 0, displacement_measure: "rigid", volume_change_pct: 0, material_change: false, details: [], warnings: [], can_save: true };
function generation(id: string, source = "imported") {
  return { id, project_id: "qa-guided", created_at: 1000, has_stl: 1, has_thumbnail: 1, scad_code: "", error: null, source, method: source === "imported" ? "imported-stl" : "uploaded-image", caption: null, caption_tags: null, review_matches: null, review_json: null, printability_json: null, vlm_endpoint: null, model_attribution: null, raw_available: 0, operation_report: null as string | null, engineering_review: null, parent_generation_id: null as string | null };
}
async function fixture(page: Page, options: { delayed?: boolean; expired?: boolean; empty?: boolean; fail?: boolean; material?: boolean } = {}) {
  let owner = "qa@example.invalid";
  const versions = options.empty ? [] : [generation("version-a"), generation("version-b", "trellis")];
  let release: (() => void) | undefined;
  let previewRequested = false;
  let saved = false;
  await page.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/projects/qa-guided") return route.fulfill({ json: { project: { id: "qa-guided", owner_identity: owner, name: "Guided QA", brief: "A test sculpture", model: "qwen", created_at: 1000, updated_at: 1000 }, generations: versions, messages: [], jobs: [], tasks: [], models: [], methods: [] } });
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
      return route.fulfill({ json: { preview: { id: "preview-a", parent: body.generationId, original: false, created: Date.now() - (options.expired ? 31 * 60_000 : 0), report: { ...report, material_change: Boolean(options.material) } } } });
    }
    if (url.pathname.endsWith("/stl") || url.pathname.endsWith("/mesh")) return route.fulfill({ contentType: "application/sla", headers: { "Content-Disposition": "attachment; filename=model.stl" }, body: stl });
    if (url.pathname.endsWith("/thumbnail")) return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="80"><path d="M48 10L82 68H14Z" fill="#6d8dfa"/></svg>' });
    return route.fulfill({ json: {} });
  });
  await page.goto("/project/qa-guided");
  await expect(page.getByRole("heading", { name: "Guided QA" })).toBeVisible();
  return { owner: (next: string) => { owner = next; }, release: () => release?.(), requested: () => previewRequested, saved: () => saved };
}
async function select(page: Page, version: number) {
  await page.getByRole("button", { name: new RegExp(`^Version ${version},`) }).click();
}
async function guided(page: Page) {
  await page.getByRole("button", { name: "Guided inspection", exact: true }).click();
}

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
  await expect(page.getByText("Dimensions: Not checked.", { exact: false })).toBeVisible();
  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download STL · Version 1", exact: true }).click();
  const downloaded = await downloading;
  expect(await readFile((await downloaded.path())!, "utf8")).toBe(stl);
});

test("late previews keep their source and saving selects a fresh child", async ({ page }) => {
  const state = await fixture(page, { delayed: true });
  await guided(page); await select(page, 1);
  await page.getByRole("checkbox", { name: "I inspected the shape", exact: true }).check();
  await page.getByRole("button", { name: "Preview orientation", exact: true }).click();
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
  await dialog.getByRole("button", { name: "Save as new version" }).click();
  await expect.poll(state.saved).toBe(true);
  await expect(page.getByRole("link", { name: "Download STL · Version 3", exact: true })).toHaveAttribute("href", "/api/files/version-c/stl?private=1");
  await expect(page.getByRole("checkbox", { name: "I inspected the shape", exact: true })).not.toBeChecked();
});

test("expired previews cannot save and discard preserves the source", async ({ page }) => {
  const state = await fixture(page, { expired: true });
  await guided(page); await select(page, 1);
  await page.getByRole("button", { name: "Preview orientation", exact: true }).click();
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
  await page.getByRole("button", { name: "Preview orientation", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Save as new version" })).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await expect(dialog.getByRole("button", { name: "Save as new version" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Discard preview" }).click();
  await page.unrouteAll({ behavior: "wait" });
  await fixture(page, { fail: true }); await guided(page); await select(page, 1);
  await page.getByRole("button", { name: "Preview orientation", exact: true }).click();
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
  await expect(page.getByText("No STL is available to inspect.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview orientation", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Download STL/ })).toHaveCount(0);
});
