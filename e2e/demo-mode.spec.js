// The public pages.dev address is a demo: bundled program, saved only in the
// browser, and not a single /api call.
import { test, expect } from "./fixtures.js";

test.use({ serviceWorkers: "block" });

for (const host of ["training-extraterrestrial.pages.dev", "abc123.training-extraterrestrial.pages.dev"]) {
  test(`${host} logs locally and never calls the API`, async ({ page, baseURL }) => {
    const apiCalls = [];
    // Serve the local app under the demo hostname.
    await page.route(`https://${host}/**`, async (route) => {
      const { pathname, search } = new URL(route.request().url());
      if (pathname.startsWith("/api/")) { apiCalls.push(pathname); return route.abort(); }
      await route.fulfill({ response: await route.fetch({ url: baseURL + pathname + search }) });
    });
    await page.goto(`https://${host}/?src=api`); // can't be switched back to the API
    await expect(page.locator("#syncStatus")).toHaveText("Demo");
    await page.locator("#snotes").fill("trying it out");
    await page.locator("#saveBtn").click();
    await page.locator('.nav button[data-view="log"]').click();
    await expect(page.locator("main")).toContainText("trying it out");
    await page.locator('.nav button[data-view="start"]').click();
    await expect(page.getByText("This is a demo.")).toBeVisible();
    await expect(page.locator("#progUpload")).toHaveCount(0);
    expect(apiCalls).toEqual([]);
  });
}
