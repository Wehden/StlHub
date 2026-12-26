import { expect, test } from "@playwright/test";

for (const path of ["/app", "/project/owner"]) {
  test("pending deletion removes the model and explains cleanup on " + path, async ({ page }) => {
    await page.setViewportSize({width:360,height:740});
    const project = {id:"owner", name:"Birdhouse", model:"auto",updated_at:Date.now()};
    let attempts=0;
    await page.route("**/api/**", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/projects/owner" && route.request().method() === "DELETE") {
        attempts++;
        return route.fulfill({status:202,json:{ok:true,cleanupPending:true}});
      }
      if (url.pathname === "/api/projects/owner")
        return route.fulfill({json:{project,messages:[],generations:[],tasks:[],jobs:[],models:[],methods:[]}});
      if (url.pathname === "/api/projects")
        return route.fulfill({json:{projects:attempts ? [] : [project],methods:[],models:[]}});
      return route.fulfill({json:{}});
    });
    await page.goto(path);
    if (path === "/project/owner") {
      await expect(page.getByRole("heading",{name:project.name})).toBeVisible();
      const more = page.locator("summary").filter({hasText:/^More$/});
      if (await more.count()) await more.press("Enter");
    }
    const start = page.getByRole("button",{name:path==="/app" ? "Delete Birdhouse" : "Delete model",exact:true});
    await expect(start).toBeVisible();
    await start.press("Enter");
    await page.getByRole("button",{name:"Delete",exact:true}).click();
    await expect(page.getByText(/Build cleanup will continue automatically/)).toBeVisible();
    await expect(page.getByRole("button",{name:/Delete (Birdhouse|model)/})).toHaveCount(0);
    expect(attempts).toBe(1);
  });
}

test("mixed admin results distinguish retained models from background cleanup",async({page})=>{
  const identity = "fixture@example.invalid";
  let attempts=0;
  await page.route("**/api/**",route=>{
    if (route.request().method()==="DELETE") {
      attempts++;
      expect(route.request().postDataJSON()).toEqual({confirmIdentity:identity});
      return route.fulfill({status:202,json:{deleted:1,pending:1,failed:[{id:"kept"}]}});
    }
    if (route.request().url().endsWith("/api/admin/users"))
      return route.fulfill({json:{users:[{owner_identity:identity,project_count:attempts ? 1 : 3,last_activity_at:null}]}});
    return route.fulfill({json:{}});
  });
  await page.goto("/admin");
  await page.getByRole("button",{name:"Delete data"}).click();
  await page.getByPlaceholder(identity).fill(identity);
  await page.getByRole("button",{name:"Delete permanently"}).click();
  await expect(page.getByText(/2 models removed. Build cleanup continues automatically for 1. 1 could not be removed/)).toBeVisible();
  expect(attempts).toBe(1);
});
