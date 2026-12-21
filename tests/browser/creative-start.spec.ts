import { expect, test, type Page } from "@playwright/test";

async function mockWorkspace(page: Page, available = { generate: true, upload: true }) {
  const posts: string[] = [];
  const project = { id: "draft", name: "Pickled sea donkeys", model: "auto" };
  const methods = [
    { value: "generated-image", label: "Generate an image", usesImageModel: true },
    { value: "uploaded-image", label: "Upload an image", needsUpload: true },
  ];
  await page.route("**/api/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST") {
      posts.push(path);
      if (path.endsWith("/generate")) {
        expect(request.headers()["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
        expect(request.headers()["x-stl-previous-task"]).toBe("none");
        return route.fulfill({ status: 202, json: { task: { id:"draw", project_id:project.id, kind:"generate", status:"queued" } } });
      }
      return route.fulfill({ status: 202, json: { project } });
    }
    if (path === "/api/projects") return route.fulfill({ json: {
      projects: [], models: [], methods: methods.map(method => ({
        ...method, available: method.needsUpload ? available.upload : available.generate,
        unavailableReason: "Configure STL_HUB_KEY",
      })),
    } });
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
  const generate = page.getByRole("button", { name: "Generate 3 paid images" });
  await expect(generate).toHaveAccessibleDescription(/Three AI models.*won’t cancel/);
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
  await expect(page.getByRole("button", { name: "Generate 3 paid images" })).toBeEnabled();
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
    const start = page.getByRole("button", { name: "Generate 3 paid images" });
    await start.click();
    await expect(page.getByRole("alert").filter({ hasText: "may have started" })).toBeVisible();
    await expect(start).toBeDisabled();
    await page.getByRole("link", { name: "Check the saved project" }).click();
    await expect(page).toHaveURL(/\/project\/draft$/);
    expect(attempts).toBe(1);
    expect(posts).toEqual(["/api/projects"]);
  });
}

test("fresh upload-only workspace never switches to paid on refresh", async ({ page }) => {
  const available = { generate: false, upload: true };
  const posts = await mockWorkspace(page, available);
  await page.goto("/app");
  const upload = page.getByRole("button", { name: /Upload an image/ });
  await expect(upload).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /Describe an idea/ })).toBeDisabled();
  await expect(page.getByText(/STL_HUB_KEY/)).toHaveCount(0);
  const notes = page.getByRole("textbox", { name: /Image notes/ });
  await notes.fill("Keep the bow");
  available.generate = true;
  available.upload = false;
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await expect(page.getByText(/Uploads are unavailable/)).toBeVisible();
  await expect(upload).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Build from image" })).toBeDisabled();
  await expect(notes).toHaveValue("Keep the bow");
  await expect(page.getByRole("button", { name: "Generate 3 paid images" })).toHaveCount(0);
  expect(posts).toEqual([]);
});

test("unavailable guided method preserves the draft until an explicit switch", async ({ page }) => {
  const posts = await mockWorkspace(page, { generate: false, upload: true });
  await page.goto("/getting-started");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /ring dish/i }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Review in workspace" }).click();
  await expect(page.getByText(/Image generation is unavailable/)).toBeVisible();
  const prompt = page.getByRole("textbox", { name: "Describe your model" });
  await expect(prompt).toHaveValue(/ring dish/i);
  await expect(page.getByRole("button", { name: "Generate 3 paid images" })).toBeDisabled();
  await prompt.fill("My own notes");
  await page.getByRole("button", { name: /pickled sea donkeys/i }).click();
  await page.getByRole("button", { name: "Restore previous description" }).click();
  await expect(prompt).toHaveValue("My own notes");
  await page.getByRole("button", { name: "Upload an image" }).click();
  await expect(page.getByRole("textbox", { name: /Image notes/ })).toHaveValue("My own notes");
  expect(posts).toEqual([]);
});

test("no image paths still offers direct STL import and existing models", async ({ page }) => {
  const posts = await mockWorkspace(page, { generate: false, upload: false });
  await page.goto("/app");
  await expect(page.getByText(/New builds are unavailable/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Generate 3|Build from image/ })).toHaveCount(0);
  await page.getByRole("link", { name: "Import an STL" }).click();
  await expect(page.getByRole("button", { name: "Choose STL file" })).toBeInViewport();
  await expect(page.getByRole("heading", { name: "Your models" })).toBeVisible();
  expect(posts).toEqual([]);
});
