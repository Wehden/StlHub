import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

for (const enrollmentAvailable of [true, false]) {
  test(`welcome renders request access only when LaminarAuth is ${enrollmentAvailable ? "available" : "disabled"}`, async ({ page }) => {
    const landing = await readFile("welcome/index.html", "utf-8");
    await page.route("**/?signed_out=1", route =>
      route.fulfill({ contentType: "text/html", body: landing }));
    await page.route("**/onboarding", route => {
      if (route.request().method() === "HEAD") {
        return route.fulfill(enrollmentAvailable
          ? { status: 200, headers: { "X-LaminarAuth-Enrollment": "available" } }
          : { status: 403 });
      }
      return route.fulfill({ contentType: "text/html", body: "<h1>Request access</h1>" });
    });
    const probe = page.waitForResponse(response =>
      response.url().endsWith("/onboarding") && response.request().method() === "HEAD");
    await page.goto("/?signed_out=1");
    await probe;
    await expect(page.getByRole("link", { name: "Sign in with Google" })).toBeVisible();
    const requestAccess = page.locator('a[href="/onboarding"]');
    if (enrollmentAvailable) {
      await expect(requestAccess).toBeVisible();
      await requestAccess.click();
      await expect(page.getByRole("heading", { name: "Request access" })).toBeVisible();
    } else {
      await expect(requestAccess).toBeHidden();
      await expect(page.locator("p[data-enrollment]")).toBeHidden();
    }
  });
}

for (const accessCookiePresent of [true, false]) {
  test(`logout returns to the landing when the Access cookie is ${accessCookiePresent ? "present" : "gone"}`, async ({ page }) => {
    const landing = await readFile("welcome/index.html", "utf-8");
    let authorized = true;
    let accessLogoutRequests = 0;
    let sessionProbes = 0;

    // The deployed edge serves the separate welcome image at / and gates /app.
    await page.route("**/?signed_out=1", route =>
      route.fulfill({ contentType: "text/html", body: landing }));
    await page.route("**/onboarding", route => route.fulfill({ status: 403 }));
    await page.route("**/api/auth/session", route => {
      sessionProbes++;
      return route.fulfill({ status: authorized ? 204 : 403 });
    });
    await page.route("**/app", route =>
      authorized ? route.continue() : route.fulfill({ status: 403 }));
    await page.route("**/cdn-cgi/access/logout", route => {
      expect(route.request().resourceType()).toBe("fetch");
      accessLogoutRequests++;
      authorized = false;
      return accessCookiePresent
        ? route.fulfill({ status: 302, headers: { location: "/unexpected-access-redirect" } })
        : route.fulfill({ status: 403, body: "No Access cookie found. Please login first." });
    });

    await page.goto("/app");
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page).toHaveURL(/\/\?signed_out=1$/);
    await expect(page.getByRole("link", { name: "Sign in with Google" })).toBeVisible();
    expect(sessionProbes).toBe(0);
    expect(accessLogoutRequests).toBe(1);
    expect((await page.goto("/app"))?.status()).toBe(403);
  });
}

test("logout offers a retry when Access returns an unrelated error", async ({ page }) => {
  await page.route("**/cdn-cgi/access/logout", route =>
    route.fulfill({ status: 403, body: "Another Access error" }));

  await page.goto("/app");
  const logout = page.getByRole("button", { name: "Log out" });
  await logout.click();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("alert")).toHaveText(
    "Could not log out. Please try again.",
  );
  await expect(logout).toBeEnabled();
  await expect(page).toHaveURL(/\/app$/);
});
