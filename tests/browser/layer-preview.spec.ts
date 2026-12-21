import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { layerConfig, layerProfile } from "../../src/lib/layerPaths";

// Elevated, translated triangle. Test the identity and physical grid, not a real slice.
const stl = Buffer.alloc(134);
stl.writeUInt32LE(1, 80);
[7, 9, 8, 9, 9, 8, 7, 11, 9].forEach((v, i) => stl.writeFloatLE(v, 96 + i * 4));
const digest = createHash("sha256").update(stl).digest("hex");

function sample(sha256: string) {
  const header = Buffer.from(JSON.stringify({
    profile: layerProfile, config: layerConfig, sha256, sampled: 5, ambiguous: 1,
    issues: [{ layer: 2, x: 128, y: 128 }],
  }));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(header.length);
  const paths = [1, 3].map(layer => {
    const record = Buffer.alloc(11);
    record.writeUInt16LE(layer);
    record[2] = layer;
    [127, 127, 128, 128].forEach((v, i) => record.writeUInt16LE(v * 200, 3 + i * 2));
    return record;
  });
  return Buffer.concat([length, header, ...paths]);
}

async function fixture(page: Page, enabled: boolean, reply: () => Promise<Buffer>) {
  const requests: string[] = [];
  await page.route("**/api/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/projects/fixture") return route.fulfill({ json: {
      project: { id: "fixture", name: "Model ".repeat(30), owner_identity: "demo@example.invalid" },
      generations: ["older", "latest"].map((id, i) => ({
        id, project_id: "fixture", created_at: i + 1, has_stl: 1, has_thumbnail: 1,
        scad_code: "", method: "imported-stl", source: "imported",
      })),
      layerPreview: enabled, messages: [], jobs: [], tasks: [], methods: [], models: [],
    } });
    if (path.endsWith("/stl")) return route.fulfill({ contentType: "model/stl", body: stl });
    if (path.endsWith("/layers")) {
      requests.push(path);
      expect(request.method()).toBe("POST");
      expect(request.headers()["x-stl-sha256"]).toBe(digest);
      expect(request.postData()).toBeNull();
      return route.fulfill({ contentType: "application/octet-stream", body: await reply() });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/project/fixture");
  await expect(page.getByRole("button", { name: "Cross-section" })).toBeVisible();
  return requests;
}

test("disabled layer experiment leaves local cross-sections available", async ({ page }) => {
  const requests = await fixture(page, false, async () => sample(digest));
  await expect(page.getByRole("button", { name: "Preview layers" })).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("example slice follows the exact saved version and keeps gaps selectable on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const requests = await fixture(page, true, async () => sample(digest));
  const open = page.getByRole("button", { name: "Preview layers" });
  await open.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Example slice" });
  await expect(dialog.getByText(/Version 2/)).toBeVisible();
  expect(requests).toEqual([]);
  await dialog.getByRole("button", { name: "Slice this version" }).press("Enter");
  await expect(dialog.getByText("No extrusion paths at this height")).toBeVisible();
  await expect(dialog.getByText(/Layer 2 of 5 · 0.4 mm · Cut at 0.3 mm/)).toBeVisible();
  await expect(dialog.getByRole("img")).toBeVisible();
  await dialog.getByRole("button", { name: "Zoom to spot" }).press("Enter");
  await dialog.getByRole("button", { name: "Pan left" }).press("Enter");
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const slider = dialog.getByRole("slider");
  await slider.press("ArrowRight");
  await expect(dialog.getByText("0 wall segments · 1 fill segment")).toBeVisible();
  await dialog.getByLabel("STL outline").press("Space");
  await expect(dialog.getByText(/Cut at/)).toHaveCount(0);
  await slider.press("End");
  await expect(dialog.getByText("No extrusion paths at this height")).toBeVisible();
  await slider.press("Home");
  await expect(dialog.getByText("1 wall segment · 0 fill segments")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await page.getByRole("button", { name: /^Version 1,/ }).click();
  await open.click();
  await expect(dialog.getByText(/Version 1/)).toBeVisible();
  await expect(dialog.getByRole("slider")).toHaveCount(0);
  expect(requests).toEqual(["/api/files/latest/layers"]);
});

test("stale or cancelled slices cannot appear on a different version", async ({ page }) => {
  let finish!: (body: Buffer) => void;
  const pending = new Promise<Buffer>(resolve => { finish = resolve; });
  let stale = true;
  const requests = await fixture(page, true, async () => stale ? sample("f".repeat(64)) : pending);
  const open = page.getByRole("button", { name: "Preview layers" });
  const dialog = page.getByRole("dialog", { name: "Example slice" });
  const slice = dialog.getByRole("button", { name: "Slice this version" });
  await open.click();
  await slice.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("img")).toHaveCount(0);
  stale = false;
  await slice.click();
  await expect.poll(() => requests.length).toBe(2);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Version 1,/ }).click();
  await open.click();
  finish(sample(digest));
  await expect(dialog.getByText(/Version 1/)).toBeVisible();
  await expect(slice).toBeEnabled();
  await expect(dialog.getByRole("slider")).toHaveCount(0);
});
