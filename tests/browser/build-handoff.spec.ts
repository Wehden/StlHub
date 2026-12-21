import { expect, test, type Page } from "@playwright/test";

const project = { id: "holder", name: "Toothbrush holder", model: "auto", owner_identity: "maker@example.invalid", brief: "Two sockets" };
const choices = { id: "images", brief: project.brief, candidates: ["a", "b"].map(id => ({ id, model: id, status: "ready" })) };
const task = { id: "choose", project_id: project.id, kind: "generate", status: "running", candidateId: "b", created_at: 1 };
const job = { id: "reconstruct", project_id: project.id, status: "running", created_at: 2, progress: .5, reference_source: "generated" };
const saved = { id: "new", project_id: project.id, created_at: 3, has_stl: 1, has_thumbnail: 1, source: "trellis", method: "generated-image" };
const finished = { ...job, status: "done", generation_id: saved.id };
const selected = { ...choices, status: "selected", selected_id: "b", job_id: job.id };
const complete = { ...task, status: "done", candidateId: null, result: JSON.stringify({ selectedCandidateId: "b", job }) };
const selecting = {
  project, messages: [], generations: [], tasks: [task], jobs: [],
  referenceSets: [{ ...choices, status: "ready" }], methods: [{ value: "generated-image", available: true }],
};
const building = { ...selecting, tasks: [complete], jobs: [job], referenceSets: [selected] };
const ready = { ...building, jobs: [finished], generations: [saved] };

async function setup(page: Page) {
  await page.clock.install();
  const writes: string[] = [];
  await page.route("**/api/**", route => {
    if (route.request().method() !== "GET") writes.push(route.request().url());
    return route.fulfill({ status: 404 });
  });
  return writes;
}

test("lost task and job refreshes recover the chosen STL without reordering", async ({page}) => {
  const writes = await setup(page);

  let reads = 0;
  await page.route("**/api/projects/holder", route => {
    switch (++reads) {
      case 1: return route.fulfill({ json: selecting });
      case 2: case 5: return route.fulfill({ status: 503 });
      case 3: return route.fulfill({ json: { ...building, jobs: [{ ...job, id: "unrelated" }] } });
      case 4: return route.fulfill({ json: building });
      case 6: return route.fulfill({ json: { ...ready, generations: [{ ...saved, id: "old" }] } });
      default: return route.fulfill({ json: ready });
    }
  });
  await page.route("**/holder/tasks", route => route.fulfill({ json: { tasks: [complete], referenceSets: [selected] } }));
  await page.route("**/jobs/reconstruct", route => route.fulfill({ json: { job: finished } }));
  await page.goto("/project/holder");
  const chosen = page.getByRole("img", {name: "Selected image 2 from b"});
  await expect(chosen).toBeVisible();
  const buy = page.getByRole("button", { name: /Generate 3 more paid/ });
  for (const interval of [2200, 4200]) {
    const retry = page.getByRole("button", {name: interval === 2200 ? "Check build status" : "Refresh versions"});
    await page.clock.fastForward(interval);
    await expect(retry).toBeVisible();
    await expect(chosen).toBeVisible();
    await expect(buy).toHaveCount(0);
    await retry.click();
    await expect(retry).toBeEnabled();
    await expect(buy).toHaveCount(0);
    await expect(page.getByRole("link", {name:"Download STL"})).toHaveCount(0);
    await page.clock.fastForward(5100);
    await expect(retry).toHaveCount(0);
    if (interval === 2200) await expect(page.getByText("Image 2 · Building in 3D")).toBeVisible();
  }
  await expect(page.getByRole("link", {name:"Download STL"})).toHaveAttribute("href", /files\/new\/stl/);
  await expect(page.getByText(/503|confirm progress/)).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("one job read at a time and a denial clears the project", async ({page}) => {
  const writes = await setup(page);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route("**/api/projects/holder", route => route.fulfill({ json: building }));
  await page.route("**/jobs/reconstruct", async route => {
    calls++;
    await hold;
    await route.fulfill({ status: 403 });
  });
  await page.goto("/project/holder");
  await expect(page.getByText("Image 2 · Building in 3D")).toBeVisible();
  try {
    await page.clock.fastForward(4100);
    await expect.poll(() => calls).toBe(1);
    await page.clock.fastForward(8100);
    await page.waitForTimeout(200);
    expect(calls).toBe(1);
  } finally { release(); }
  await expect(page.getByText("This model is unavailable.")).toBeVisible();
  await expect(page.getByRole("img", {name: "Selected image 2 from b"})).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("a newer attempt can replace a failed attempt but an old active row cannot", async ({page}) => {
  const writes = await setup(page);
  let reads = 0;
  await page.route("**/api/projects/holder", route => route.fulfill({ json: ++reads <= 2 ? building :
    { ...building, jobs: [{ ...job, created_at: job.created_at + 1, status: "queued" }] } }));
  await page.route("**/jobs/reconstruct", route => route.fulfill({ json: { job: { ...job, status: "error" } } }));
  await page.goto("/project/holder");
  await expect(page.getByText("Image 2 · Building in 3D")).toBeVisible();
  await page.clock.fastForward(4100);
  await page.getByRole("button", {name:"Check build status"}).click();
  await expect(page.getByText("Image 2 · Queued")).toBeVisible();
  expect(writes).toEqual([]);
});

test("a delayed project snapshot adds a second job without rewinding the first", async ({page}) => {
  await setup(page);
  const other = { ...job, id: "first", reference_source: "upload" };
  const prior = { ...saved, id: "prior", has_thumbnail: 0 };
  let release!: () => void;
  const wait = new Promise<void>(resolve => {release = resolve;});
  let releaseTasks!: () => void;
  const taskWait = new Promise<void>(resolve => { releaseTasks = resolve; });
  let holds = 0;
  await page.route("**/api/projects/holder", async route => {
    if (++holds === 1) return route.fulfill({json:{...selecting, jobs: [other], generations: [prior]}});
    await wait;
    await route.fulfill({json:{...building, jobs: [other,job], generations: [saved]}});
  });
  await page.route("**/holder/tasks", async route => {
    await taskWait;
    await route.fulfill({json:{tasks:[complete], referenceSets:[selected]}});
  });
  let reads = 0;
  await page.route("**/jobs/first", route => route.fulfill({json:{job:{...other,stage:"Stage " + (++reads)}}}));
  await page.goto("/project/holder");
  await expect(page.getByText("Image 2 · Submitting selection")).toBeVisible();
  try {
    await page.clock.fastForward(10100);
    await expect.poll(() => holds).toBe(2);
    await expect(page.getByText("Stage 1")).toBeVisible();
    await page.clock.fastForward(4100);
    await expect(page.getByText("Stage 2")).toBeVisible();
    release();
    await expect(page.getByText("Image 2 · Building in 3D")).toBeVisible();
    await expect(page.getByText("Stage 2")).toBeVisible();
    expect(holds).toBe(2);
  } finally {release(); releaseTasks();}
});

for (const fault of ["unavailable", "before acceptance"]) test("lost selection and read " + fault + " retry only GET", async ({page}) => {
  const writes = await setup(page);
  let reads = 0;
  const start = { ...selecting, tasks: [] };
  await page.route("**/api/projects/holder", route => ++reads === 2
    ? route.fulfill(fault === "unavailable" ? {status:503} : {json:start})
    : route.fulfill({json: reads === 1 ? start : building}));
  await page.route("**/references/*", route => route.fulfill({contentType:"image/png",body:Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=","base64")}));
  await page.route("**/holder/generate", route => {
    writes.push(route.request().postDataJSON().candidateId);
    return route.abort();
  });
  await page.goto("/project/holder");
  await page.getByRole("button",{name:"Build 3D from image 2"}).click();
  await expect(page.getByRole("button",{name:"Check build status"})).toBeVisible();
  await expect(page.getByRole("button",{name:/Generate 3 more paid/})).toHaveCount(0);
  await expect(page.getByRole("img",{name:"Selected image 2 from b"})).toBeVisible();
  await page.clock.fastForward(2200);
  await expect(page.getByText("Image 2 · Building in 3D")).toBeVisible();
  await expect(page.getByText(/connection was interrupted|503/i)).toHaveCount(0);
  expect(writes).toEqual(["b"]);
});
