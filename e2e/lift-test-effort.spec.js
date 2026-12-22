// A lift test drives every % target, so ramp-ups and abandoned attempts must
// not be recorded as a max.
import { test, expect } from "./fixtures.js";
import { createAndActivateProgram, isoDaysAgo, minimalProgram } from "./helpers.js";

const program = () => minimalProgram({
  startDate: isoDaysAgo(0),
  testDefinitions: [
    { key: "deadlift", label: "Deadlift", unit: "lb x reps", kind: "load-reps-e1rm" },
    { key: "broad", label: "Broad jump", unit: "in", kind: "max-value" },
  ],
  sessionTemplates: [{ key: "A", title: "Day A", scope: { type: "period", n: 1 }, isTest: true, items: [
    { name: "Deadlift 5RM", rx: "1×5", options: { t: "deadlift" } },
    { name: "Broad jump", rx: "1×1", options: { t: "broad", bw: 1, u: "in", norpe: 1 } },
  ] }],
});

async function logAndSave(page, request, userEmail, rpe) {
  await createAndActivateProgram(request, userEmail, { content: program() });
  await page.goto("/");
  await page.locator(".ex").nth(0).locator("summary").click();
  await page.locator("#l-w1-A-0-0").fill("135");
  await page.locator("#r-w1-A-0-0").fill("5");
  if (rpe) await page.locator("#p-w1-A-0-0").fill(rpe);
  await page.locator(".ex").nth(1).locator("summary").click();
  await page.locator("#r-w1-A-1-0").fill("90");
  const posted = page.waitForResponse((r) => r.url().includes("/api/tests") && r.request().method() === "POST");
  await page.locator("#saveBtn").click();
  await posted;
  const { tests } = await (await request.get("/api/tests", { headers: { "X-Test-User-Email": userEmail } })).json();
  return tests[0].v;
}

for (const rpe of ["", "7"]) {
  test(`a lift set at RPE '${rpe}' is not recorded as a max, other tests still are`, async ({ page, request, userEmail }) => {
    const v = await logAndSave(page, request, userEmail, rpe);
    expect(v).toEqual({ broad: 90 });
    await expect(page.getByText("No new max for Deadlift 5RM")).toBeVisible();
  });
}

test("a lift set at RPE 8 is recorded as a max", async ({ page, request, userEmail }) => {
  const v = await logAndSave(page, request, userEmail, "8");
  expect(v.deadlift).toEqual({ load: 135, reps: 5, e1rm: 158 });
});
