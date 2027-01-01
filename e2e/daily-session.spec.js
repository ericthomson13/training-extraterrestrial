// A daily session (PT) starts blank each day: yesterday's save neither fills
// in today's form nor marks it done.
import { test, expect } from "./fixtures.js";
import { createAndActivateProgram, isoDaysAgo, minimalProgram } from "./helpers.js";

test("a daily session logged yesterday opens blank today, then ticks once saved", async ({ page, request, userEmail }) => {
  const content = minimalProgram({
    startDate: isoDaysAgo(1),
    sessionTemplates: [{ key: "PT", daily: true, scope: { type: "period", n: 1 }, items: [{ name: "Cat cow", rx: "1×10", options: { bw: 1 } }] }],
  });
  await createAndActivateProgram(request, userEmail, { content });
  await request.post("/api/sessions", {
    headers: { "X-Test-User-Email": userEmail },
    data: { id: "pt-yesterday", sessionId: "w1-PT", date: isoDaysAgo(1), week: 1, key: "PT", title: "PT", items: [{ name: "Cat cow", rx: "1×10", u: "", t: null, target: null, sets: [{ load: "", reps: "10", rpe: "" }], note: "" }] },
  });
  await page.goto("/");
  await expect(page.locator("#prog")).toContainText("0/1 sets done");
  await expect(page.locator('[data-key="PT"] .tick')).toHaveCount(0);
  await expect(page.getByText("Already logged")).toHaveCount(0);

  await page.locator("#snotes").fill("done");
  await page.locator("#saveBtn").click();
  await expect(page.locator('[data-key="PT"] .tick')).toHaveCount(1);
  await expect(page.getByText("Already logged")).toHaveCount(1);
});

test("changing the daily set mid-day keeps a half-filled entry on its own exercise", async ({ page, request, userEmail }) => {
  const program = (names) => minimalProgram({
    startDate: isoDaysAgo(8),
    periods: [{ n: 1, lengthDays: 7 }, { n: 2, lengthDays: 7 }],
    sessionTemplates: [{ key: "PT", daily: true, scope: { type: "periodRange", periods: [1, 2] }, items: names.map((name) => ({ name, rx: "1×10", options: { bw: 1 } })) }],
  });
  const programId = await createAndActivateProgram(request, userEmail, { content: program(["Cat cow", "Clamshell"]) });
  await page.goto("/");
  await page.locator("details.ex").filter({ hasText: "Clamshell" }).locator("summary").click();
  await page.getByRole("button", { name: "+ Note" }).filter({ visible: true }).click();
  await page.locator("details.ex").filter({ hasText: "Clamshell" }).locator("textarea").fill("left side tight");
  await page.waitForTimeout(400); // draft save is debounced

  const res = await request.post(`/api/programs/${programId}/versions`, { headers: { "X-Test-User-Email": userEmail }, data: { content: program(["Prone press up", "Cat cow", "Clamshell"]) } });
  expect(res.status()).toBe(201);
  await page.reload();

  const note = (name) => page.locator("details.ex").filter({ hasText: name }).locator("textarea");
  await expect(note("Clamshell")).toHaveValue("left side tight");
  await expect(note("Cat cow")).toHaveValue("");
  await expect(note("Prone press up")).toHaveValue("");
});

test("a session already completed this week stays as logged when the daily set changes", async ({ page, request, userEmail }) => {
  const program = (names) => minimalProgram({
    startDate: isoDaysAgo(2),
    sessionTemplates: [{ key: "PT", daily: true, scope: { type: "period", n: 1 }, items: names.map((name) => ({ name, rx: "1×10", options: { bw: 1 } })) }],
  });
  const headers = { "X-Test-User-Email": userEmail };
  const programId = await createAndActivateProgram(request, userEmail, { content: program(["Clamshell"]) });
  const done = { id: "pt-done", sessionId: "w1-PT", date: isoDaysAgo(1), week: 1, key: "PT", title: "PT", items: [{ name: "Clamshell", rx: "1×10", u: "", t: null, target: null, sets: [{ load: "", reps: "10", rpe: "" }], note: "" }] };
  await request.post("/api/sessions", { headers, data: done });

  const res = await request.post(`/api/programs/${programId}/versions`, { headers, data: { content: program(["Bird dog"]) } });
  expect(res.status()).toBe(201);

  await page.goto("/");
  await expect(page.locator("details.ex")).toHaveCount(1);
  await expect(page.locator("details.ex")).toContainText("Bird dog");
  await page.locator('.nav button[data-view="log"]').click();
  await expect(page.locator("main")).toContainText("Clamshell");
});
