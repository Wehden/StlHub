import { expect, test, type Page } from "@playwright/test";

async function mockWorkspace(page: Page) {
  const posts: string[] = [];
  const project = { id: "draft", name: "Pickled sea donkeys", model: "auto" };
  const methods = [
    { value: "generated-image", label: "Generate an image", available: true, usesImageModel: true },
    { value: "uploaded-image", label: "Upload an image", available: true, needsUpload: true },
  ];
  await page.route("**/api/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST") {
      posts.push(path);
      return route.fulfill({ status: 202, json: { project } });
    }
    if (path === "/api/projects") return route.fulfill({ json: { projects: [], models: [], methods } });
    if (path === "/api/projects/draft") return route.fulfill({ json: {
      project, methods, models: [], messages: [], jobs: [], generations: [], tasks: [], referenceSets: [],
    } });
    return route.fulfill({ json: { events: [] } });
  });
  return posts;
}

test("edit examples and press Enter without buying images until explicit submission", async ({ page }) => {
  const posts = await mockWorkspace(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app");
  const prompt = page.getByRole("textbox", { name: "Describe your model" });
  await page.getByRole("button", { name: /ring dish/i }).click();
  await expect(prompt).toHaveValue(/ring dish/i);
  await page.getByRole("button", { name: /pickled sea donkeys/i }).click();
  await expect(prompt).toHaveValue(/sea donkeys/i);
  await prompt.press("Control+End");
  await prompt.press("Enter");
  await prompt.pressSequentially("Add fins.");
  await expect(prompt).toHaveValue(/\nAdd fins\.$/);
  await expect(page.getByText(/60 mm/)).toBeVisible();
  const generate = page.getByRole("button", { name: "Generate 3 images" });
  await expect(generate).toHaveAccessibleDescription(/Paid/);
  await expect(page.getByRole("button", { name: "Choose STL file" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(posts).toEqual([]);
  await generate.click();
  await expect.poll(() => posts).toEqual(["/api/projects", "/api/projects/draft/generate"]);
});

test("guided example arrives as an editable draft without submitting", async ({ page }) => {
  const posts = await mockWorkspace(page);
  await page.goto("/getting-started");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /ring dish/i }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Review in workspace" }).click();
  const prompt = page.getByRole("textbox", { name: "Describe your model" });
  await expect(prompt).toHaveValue(/ring dish/i);
  await expect(prompt).toBeEditable();
  await expect(page.getByRole("button", { name: "Generate 3 images" })).toBeEnabled();
  expect(posts).toEqual([]);
});

test("guided photo path accepts a blank brief and bypasses paid proposals", async ({ page }) => {
  const posts = await mockWorkspace(page);
  await page.goto("/getting-started");
  await page.getByRole("radio", { name: /photo or sketch/i }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Review in workspace" }).click();
  const build = page.getByRole("button", { name: "Build from image" });
  await expect(build).toBeDisabled();
  await page.locator('input[accept="image/*"]').setInputFiles({
    name: "sketch.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=", "base64"),
  });
  await expect(build).toBeEnabled();
  expect(posts).toEqual([]);
  await build.click();
  await expect.poll(() => posts).toEqual(["/api/projects", "/api/projects/draft/image"]);
});

for (const outcome of ["disconnect", "gateway"]) {
  test(`unconfirmed ${outcome} preserves the project and prevents another paid start`, async ({ page }) => {
    const posts = await mockWorkspace(page);
    let attempts = 0;
    await page.route("**/api/projects/draft/generate", route => {
      attempts++;
      return outcome === "disconnect" ? route.abort() : route.fulfill({ status: 502 });
    });
    await page.goto("/app");
    await page.getByRole("button", { name: /ring dish/i }).click();
    const start = page.getByRole("button", { name: "Generate 3 images" });
    await start.click();
    await expect(page.getByRole("alert").filter({ hasText: "may have started" })).toBeVisible();
    await expect(start).toBeDisabled();
    await page.getByRole("link", { name: "Check the saved project" }).click();
    await expect(page).toHaveURL(/\/project\/draft$/);
    expect(attempts).toBe(1);
    expect(posts).toEqual(["/api/projects"]);
  });
}
