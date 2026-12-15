// Regression: a fresh device (empty localStorage) whose account has logged
// sessions only in early weeks must open on the calendar week, and a reload
// mid-session must open the next unfinished exercise, not the warm-up.
import { test, expect } from "./fixtures.js";
import { createAndActivateProgram, isoDaysAgo, minimalProgram } from "./helpers.js";

const program = () =>
  minimalProgram({
    startDate: isoDaysAgo(77), // calendar week 12
    periods: Array.from({ length: 12 }, (_, i) => ({ n: i + 1, phase: "P", lengthDays: 7 })),
    warmupTemplates: [{ key: "w", mobility: "hips" }],
    sessionTemplates: [
      { key: "A", title: "Day A", scope: { type: "periodRange", periods: Array.from({ length: 12 }, (_, i) => i + 1) }, warmupTemplate: "w",
        items: ["Squat", "Bench", "Row"].map((name) => ({ name, rx: "1×5" })) },
    ],
  });

test("fresh device with only early-week logs opens on the calendar week", async ({ page, request, userEmail }) => {
  await createAndActivateProgram(request, userEmail, { content: program() });
  for (const w of [1, 2, 3, 4]) {
    const res = await request.post("/api/sessions", {
      headers: { "X-Test-User-Email": userEmail },
      data: { id: `w${w}-A-x`, sessionId: `w${w}-A`, date: isoDaysAgo(77 - (w - 1) * 7), week: w, key: "A", title: "Day A", items: [] },
    });
    expect(res.ok()).toBeTruthy();
  }
  await page.goto("/");
  await expect(page.locator('.chip[aria-pressed="true"]')).toHaveText(/Wk 12/);
  await page.reload();
  await expect(page.locator('.chip[aria-pressed="true"]')).toHaveText(/Wk 12/);
});

test("reload after warm-up Done opens the next unfinished exercise", async ({ page, request, userEmail }) => {
  await createAndActivateProgram(request, userEmail, { content: program() });
  await page.goto("/");
  await page.locator("#warmDone").click();
  await page.locator(".ex").first().locator(".set[data-k='0'] .n").click();
  await page.locator(".ex").first().locator('[data-act="next"]').click();
  await page.waitForTimeout(400); // draft save debounce
  await page.reload();
  await expect(page.locator("#warm")).not.toHaveAttribute("open", "");
  const open = await page.locator(".ex").evaluateAll((els) => els.map((e, i) => (e.open ? i : -1)).filter((i) => i >= 0));
  expect(open).toEqual([1]);
});
