import { expect, test, type Page } from "@playwright/test";

const brief = "A freestanding paper towel rack with a wide base";
const methods = ["generated-image", "uploaded-image"].map(value => ({ value, available: true }));
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const project = { id: "rack", name: "Kitchen rack", model: "auto", brief };
const previous = { id:"initial", kind:"generate", project_id: "rack", status:"done" };
const result = { id:"latest", kind:"generate", project_id: "rack", status:"done" };
const choices = (name: string) => ({ id:name, brief, status:"ready", candidates:[
  { id:name+"-a", status:"ready", model:"a" },
  { id:name+"-b", status:"error", error:name+" unavailable", model:"b" },
  { id:name+"-c", status:"ready", model:"c" },
] });

async function fixture(page: Page, home = false) {
  const state = {
    attempts: [] as {key:string; previous:string; body:string}[],
    receiptIds: [] as (string|null)[],
    creates:0, reads:0, mode:"absent", changed:false, reject:false, failFull:false,
    pause: null as Promise<void> | null,
  };
  await page.route("**/api/**",async route=>{
    const request=route.request();
    const url=new URL(request.url());
    const path=url.pathname;
    const accepted=state.mode==="accepted" || state.mode==="error";
    const key = path.endsWith("/generate") ? request.headers()["idempotency-key"] : state.attempts.at(-1)?.key;
    const next = state.attempts.length > 0 && key !== state.attempts[0].key;
    const latest = next ? {...result, id:"second"} : result;
    const receipt=state.mode==="error" ? {...latest,status:"error",error:"Interrupted during generation."} : latest;
    const prior=next ? [result,previous] : home ? [] : [previous];
    const progress={
      brief, tasks: accepted ? [receipt,...prior] : prior,
      referenceSets: accepted ? [choices(latest.id)] : home ? [] : [choices("old")],
    };
    if(path==="/api/projects"){
      if(request.method()==="POST"){
        state.creates++;
        return route.fulfill({status:201,json:{project}});
      }
      const projects=state.creates ? [project] : [];
      if(state.pause) await state.pause;
      return route.fulfill({json:{methods,projects,models:[],defaultModel:"auto"}});
    }
    if(path==="/api/projects/rack") {
      if(state.failFull) return route.fulfill({status:503});
      return route.fulfill({json:{ ...progress, project:{...project,model:state.changed?"qwen":"auto"}, messages:[],jobs:[],generations:[],methods,models:[]}});
    }
    if(path.endsWith("/generate")){
      const headers=request.headers();
      state.attempts.push({key:headers["idempotency-key"],previous:headers["x-stl-previous-task"],body:request.postData()!});
      if(state.reject) return route.fulfill({status:409,json:{superseded:true,error:"The draft is out of date."}});
      return state.attempts.length===1 ? route.abort() : route.fulfill({status:202,json:{task:receipt}});
    }
    if(path.endsWith("/tasks")){
      state.reads++;
      state.receiptIds.push(url.searchParams.get("requestId"));
      expect(url.searchParams.get("requestId")).toBe(state.attempts.at(-1)!.key);
      if(state.mode==="broken") return route.fulfill({status:503});
      return route.fulfill({json:{ ...progress,receipt:accepted?receipt:null }});
    }
    if(path.includes("/references/")) return route.fulfill({contentType:"image/png",body:pixel});
    return route.fulfill({json:{events:[]}});
  });
  return state;
}

test("lost first acknowledgement survives a stale gallery response, leaving and returning",async({page})=>{
  const state=await fixture(page,true);
  await page.goto("/app");
  const text=page.getByRole("textbox",{name:"Describe your model"});
  await text.fill(brief);
  const start=page.getByRole("button",{name:"Generate 3 paid images"});
  await expect(start).toBeEnabled();
  let resume!:()=>void;
  state.pause=new Promise<void>(resolve=>{resume=resolve});
  const pending=page.waitForRequest(r=>r.method()==="GET" && r.url().endsWith("/api/projects"));
  await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")));
  await pending;
  try {
    await start.click();
    await expect(start).toBeDisabled();
    await expect(page.getByText(/may have started/)).toBeVisible();
  } finally { resume(); state.pause=null; }
  await page.getByRole("button",{name:/Upload an image/}).click();
  await page.locator('input[accept="image/*"]').setInputFiles({name:"sketch.png",mimeType:"image/png",buffer:pixel});
  await expect(page.getByRole("button",{name:"Build from image"})).toBeEnabled();
  await page.getByRole("button",{name:/Describe an idea/}).click();
  await expect(start).toBeDisabled();
  await page.reload();
  await text.fill(brief);
  await expect(start).toBeDisabled();
  await page.getByRole("link",{name:"Check the saved project"}).click();
  await expect(page.getByRole("button",{name:"Check status"})).toBeVisible();
  expect(state.creates).toBe(1);
  expect(state.attempts).toHaveLength(1);
  state.mode="accepted";
  await page.getByRole("button",{name:"Check status"}).click();
  await expect(page.getByText("latest unavailable")).toBeVisible();
  expect(state.attempts).toHaveLength(1);
  expect(state.attempts[0].previous).toBe("none");
});

test("lost response recovered after completion uses a read only and allows a deliberate new order",async({page})=>{
  const state=await fixture(page);
  await page.goto("/project/rack");
  const buy=page.getByRole("button",{name:"Generate 3 more paid images"});
  await buy.click();
  const check=page.getByRole("button",{name:"Check status"});
  await expect(page.getByText(/No confirmation yet/)).toBeVisible();
  await expect(buy).toHaveCount(0);
  expect(await page.evaluate(()=>JSON.stringify(sessionStorage))).not.toContain(brief);
  state.mode="broken";
  await check.click();
  await expect(page.getByText(/Status unavailable/)).toBeVisible();
  await expect(page.getByRole("button",{name:/Resend/})).toHaveCount(0);
  await page.reload();
  await expect(check).toBeVisible();
  await expect(buy).toHaveCount(0);
  state.mode="accepted";
  await check.click();
  await expect(page.getByText("latest unavailable")).toBeVisible();
  expect(state.attempts).toHaveLength(1);
  await buy.click();
  // A terminal 202 is followed by another status read. Ending at POST
  // allowed the assertion inside the route to race page teardown in CI.
  await expect(page.getByText("second unavailable")).toBeVisible();
  expect(state.attempts).toHaveLength(2);
  const [first, second] = state.attempts;
  expect(state.receiptIds).toEqual([first.key, first.key, first.key, second.key]);
  expect(state.attempts[0].key).toMatch(/^[a-f0-9-]{36}$/);
  expect(state.attempts[1].key).not.toBe(state.attempts[0].key);
  expect(state.attempts.map(a=>a.previous)).toEqual(["initial","latest"]);
});

for(const mode of ["accepted","error"]) test("terminal "+mode+" replay cannot unlock an old card after failed status",async({page})=>{
  const state=await fixture(page);
  await page.setViewportSize({width:320,height:568});
  await page.goto("/project/rack");
  const buy=page.getByRole("button",{name:"Generate 3 more paid images"});
  const resend=page.getByRole("button",{name:"Resend same paid request"});
  const check=page.getByRole("button",{name:"Check status"});
  await buy.click();
  await expect(resend).toBeVisible();
  state.changed=true;
  await page.reload();
  await check.click();
  await expect(resend).toBeVisible();
  state.mode="broken";
  state.failFull=true;
  await resend.click();
  await expect(page.getByText(/Status unavailable/)).toBeVisible();
  expect(state.attempts).toHaveLength(2);
  expect(state.attempts[1]).toEqual(state.attempts[0]);
  await expect(buy).toHaveCount(0);
  state.failFull=false;
  await page.reload();
  await expect(check).toBeVisible();
  await expect(buy).toHaveCount(0);
  state.mode=mode;
  await check.click();
  await expect(check).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Build 3D from image 1"})).toBeVisible();
  await page.getByRole("button",{name:"Show image 2, unavailable"}).click();
  await expect(page.getByText("latest unavailable")).toBeVisible();
  if(mode==="error") await expect(page.getByText(/Interrupted during generation/).first()).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  expect(state.attempts).toHaveLength(2);
});

test("a definite stale draft refusal ends recovery without another purchase",async({page})=>{
  const state=await fixture(page);
  await page.goto("/project/rack");
  await page.getByRole("button",{name:"Generate 3 more paid images"}).click();
  state.reject=true;
  await page.getByRole("button",{name:"Resend same paid request"}).click();
  await expect(page.getByText(/draft is out of date/)).toBeVisible();
  await expect(page.getByRole("button",{name:"Check status"})).toHaveCount(0);
  expect(state.attempts).toHaveLength(2);
  expect(state.attempts[1]).toEqual(state.attempts[0]);
});

test("phone compares without building, can reload a broken reference and starts only the chosen one", async({page})=>{
  const state=await fixture(page);
  let failed=true;
  const builds:string[]=[];
  await page.route("**/references/old-c*",route=>failed ? route.fulfill({status:503}) :
    route.fulfill({contentType:"image/png",body:pixel}));
  await page.route("**/api/projects/rack/generate",route=>{
    builds.push(route.request().postDataJSON().candidateId);
    return route.fulfill({status:202,json:{task:{id:"selected",kind:"generate",project_id:"rack",status:"queued"}}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto("/project/rack");
  await page.getByRole("button",{name:"Show image 3"}).click();
  const build=page.getByRole("button",{name:"Build 3D from image 3"});
  await expect(page.getByRole("button",{name:"Reload image 3"})).toBeVisible();
  await expect(build).toHaveCount(0);
  failed=false;
  await page.getByRole("button",{name:"Reload image 3"}).click();
  await page.getByRole("button",{name:"Enlarge image 3"}).click();
  await page.getByRole("button",{name:"Previous image"}).click();
  await expect(page.getByRole("dialog").getByRole("img")).toHaveAttribute("src",/old-a/);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button",{name:"Enlarge image 1"})).toBeFocused();
  await page.keyboard.press("Enter");
  await page.getByRole("button",{name:"Next image"}).click();
  await page.getByRole("button",{name:"Close preview"}).click();
  await expect(build).toBeEnabled();
  expect(state.attempts).toHaveLength(0);
  expect(builds).toHaveLength(0);
  await build.click();
  await expect.poll(()=>builds).toEqual(["old-c"]);
});

test("ready images must load in this browser before selection", async ({page}) => {
  await fixture(page);
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/references/old-a", async route => {
    await paused;
    await route.fulfill({ contentType: "image/png", body: pixel });
  });
  await page.goto("/project/rack", {waitUntil: "domcontentloaded"});
  const build = page.getByRole("button", {name:"Build 3D from image 1"});
  try {
    await expect(page.getByRole("button", {name:"Build 3D from image 3"})).toBeEnabled();
    await expect(build).toBeDisabled();
    await expect(page.getByRole("button", {name:"Enlarge image 1"})).toBeDisabled();
  } finally { release(); }
  await expect(build).toBeEnabled();
});

test("one status follows the selected image through queue, build and recovery", async ({page}) => {
  await fixture(page);
  const choice = {...choices("old"), status:"selected", job_id:"build", selected_id:"old-c"};
  const job = {
    id:"build", status:"queued", created_at:Date.now(), updated_at:Date.now(), started_at:null as number|null,
    stage:"queued", poll_failing_since:null, reference_source:"generated", progress:0, error:"",
  };
  await page.route("**/api/projects/rack", route => route.fulfill({json:{
    project, methods, jobs:[job], tasks:[], messages:[], generations:[], models:[], referenceSets:[choice],
  }}));
  await page.route("**/api/jobs/build", route => route.fulfill({json:{job}}));
  await page.goto("/project/rack");
  await expect(page.getByText("Image 3 · Queued")).toBeVisible();
  await expect(page.getByText(/Building in 3D|Generate 3 more paid images/)).toHaveCount(0);
  await expect(page.getByRole("img",{name:/reference the reconstruction/})).toHaveCount(0);
  Object.assign(job, {status:"running",stage:"Reconstructing",progress:.45,started_at:Date.now()});
  await page.reload();
  await expect(page.getByText("Image 3 · Building in 3D")).toBeVisible();
  await expect(page.getByRole("progressbar",{name:"Build progress"})).toHaveAttribute("value","0.45");
  await expect(page.getByText("Reconstructing")).toBeVisible();
  Object.assign(job, {status:"error",stage:"Stopped",error:"Mesh service unavailable."});
  await page.reload();
  await expect(page.getByText("Mesh service unavailable.")).toBeVisible();
  await expect(page.getByRole("button",{name:"Retry saved reference"})).toBeVisible();
  await expect(page.getByText(/Image 3 · (Queued|Building)/)).toHaveCount(0);
  Object.assign(job, {id:"upload",reference_source:"upload",status:"queued",stage:"waiting",error:""});
  await page.reload();
  await expect(page.getByText("Your image → 3D (queued)")).toBeVisible();
  await expect(page.getByText(/Image 3 · Queued/)).toHaveCount(0);
});
