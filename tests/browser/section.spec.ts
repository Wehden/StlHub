import { test, expect } from "@playwright/test";

function walls(xs: number[]) {
  return "solid walls\n" + xs.map(x => `facet normal 1 0 0
outer loop
vertex ${x} -1 -1
vertex ${x} 3 -1
vertex ${x} -1 1
endloop
endfacet
`).join("") + "endsolid walls";
}

test("inspect the saved STL, independently of color, without a second request", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  let fetches = 0;
  const generations = ["first", "second"].map((id, i) => ({
    id, project_id: "section", created_at: i + 1, has_stl: 1, has_thumbnail: 1,
    scad_code: i ? "cube(1);" : "", method: "imported-stl", source: "imported",
  }));
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/projects/section") return route.fulfill({ json: {
      project: { id: "section", owner_identity: "section@example.invalid", name: "Section QA", model: "qwen" },
      generations, messages: [], jobs: [], tasks: [], methods: [], models: [],
    } });
    if (path.endsWith("/stl")) {
      fetches++;
      return route.fulfill({ contentType: "model/stl", body: walls(path.includes("second") ? [-5,-4,4,5] : [-1,1]) });
    }
    if (path.endsWith("/preview")) return route.fulfill({ json: { parts: [
      { stl: Buffer.from(walls([15,16])).toString("base64"), color: [1,0,0,1] },
    ] } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/project/section");
  const open = page.getByRole("button", { name: "Cross-section" });
  await expect(open).toBeVisible();
  await expect(page.getByText("Loading colors…")).toHaveCount(0);
  const initial = fetches;
  await open.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Saved STL cross-section" });
  await dialog.getByLabel("Line Y (mm)").fill("0");
  await dialog.getByText("X crossings (4)").click();
  await expect(dialog.getByText("-5, -4, 4, 5 mm", {exact:true})).toBeVisible();
  const from = dialog.getByLabel("From · X (mm)");
  const to = dialog.getByLabel("To · X (mm)");
  const distance = dialog.getByText(/between marks/);
  await from.focus();
  await from.press("ArrowDown");
  await to.selectOption("3");
  await expect(distance).toHaveText("10.00 mm between marks");
  await expect(to.locator("option").nth(1)).toBeDisabled();
  await dialog.getByLabel("Line Y (mm)").fill("1");
  await expect(distance).toHaveCount(0);
  await expect(from).toHaveCount(0);
  await expect(dialog.getByText(/Move the cut/)).toBeVisible();
  await dialog.getByLabel("Line Y (mm)").fill("0");
  await expect(from).toHaveValue("");
  const plot = (await dialog.getByRole("img").boundingBox())!;
  await page.mouse.click(plot.x + plot.width/2, plot.y + plot.height * (360+112)/720);
  await expect(distance).toHaveText("8.00 mm between marks");
  await expect(from).toHaveValue("1");
  await expect(to).toHaveValue("2");
  await dialog.getByLabel("Line Y (mm)").fill("-0.9999");
  await expect(from).toHaveValue("");
  const hit = (await dialog.locator(".cursor-crosshair").boundingBox())!;
  const nearEdge = (await dialog.getByRole("img").boundingBox())!;
  expect(hit.height).toBeGreaterThanOrEqual(44);
  expect(hit.y + hit.height).toBeLessThanOrEqual(nearEdge.y + nearEdge.height + 0.1);
  await page.mouse.click(hit.x + hit.width/2, hit.y + 1);
  await expect(distance).toHaveText("8.00 mm between marks");
  await dialog.getByLabel("Cut Z (mm)").fill("0.01");
  await expect(distance).toHaveCount(0);
  await expect(from).toHaveValue("");
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByLabel("Cut axis").selectOption("0");
  await expect(dialog.getByLabel("Cut X (mm)")).toHaveValue("0");
  await expect(dialog.getByText(/No crossing segments/)).toBeVisible();
  await dialog.getByLabel("Cut axis").selectOption("1");
  await dialog.getByRole("slider").press("ArrowRight");
  await expect(dialog.getByLabel("Cut Y (mm)")).not.toHaveValue("1");
  await dialog.getByLabel("Cut Y (mm)").fill("-100");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("img")).toHaveCount(0);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  expect(fetches).toBe(initial);
  await page.getByRole("button", { name: /^Version 1,/ }).click();
  await page.getByRole("button", { name: "Guided inspection", exact: true }).click();
  await open.click();
  await dialog.getByLabel("Line Y (mm)").fill("0");
  await dialog.getByText("X crossings (2)").click();
  await expect(dialog.getByText("-1, 1 mm", {exact:true})).toBeVisible();
  await expect(distance).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("link", { name: "Download STL · Version 1" })).toHaveAttribute("href", /first/);
});
