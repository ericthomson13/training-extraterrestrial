import { test, expect } from "./fixtures.js";
import { createAndActivateProgram, isoDaysAgo, minimalProgram } from "./helpers.js";

// Four 7-day weeks starting 8 days ago, so week 2 is "this week" (week 1 is
// locked history, weeks 3-4 are still ahead).
function fourWeeks() {
  return minimalProgram({
    startDate: isoDaysAgo(8),
    periods: [1, 2, 3, 4].map((n) => ({ n, phase: `Phase ${n}`, lengthDays: 7 })),
    ongoingPeriod: { phase: "In-season", startDate: isoDaysAgo(-20) },
    sessionTemplates: [
      { key: "A", title: "Day A", scope: { type: "periodRange", periods: [1, 2, 3, 4] }, items: [{ name: "Squat", rx: { 1: "3×5", 2: "3×4", 3: "3×3", 4: "3×2" } }] },
      { key: "B", title: "Day B", scope: { type: "periodRange", periods: [1, 2, 3, 4] }, items: [{ name: "Bench", rx: { 1: "3×8", 2: "3×7", 3: "3×6", 4: "3×5" } }] },
    ],
  });
}

const H = (userEmail) => ({ "X-Test-User-Email": userEmail });
const current = async (request, userEmail) => (await (await request.get("/api/programs/current", { headers: H(userEmail) })).json()).program;

async function open(page, programId) {
  await page.goto("/");
  await page.locator('.nav button[data-view="start"]').click();
  await page.locator(`#repeat-${programId}`).click();
}

test("repeating a whole week inserts it as a new week and shifts the rest, gated by typing the week", async ({ page, request, userEmail }) => {
  const programId = await createAndActivateProgram(request, userEmail, { name: "Repeatable", content: fourWeeks() });
  await open(page, programId);

  await expect(page.locator(`#adjPreview-${programId}`)).toContainText("New week 3 repeats all of week 2");
  const submit = page.locator(`#adjSubmit-${programId}`);
  await expect(submit).toBeDisabled();
  await page.locator(`#adjConfirm-${programId}`).fill("1"); // wrong week
  await expect(submit).toBeDisabled();
  await page.locator(`#adjConfirm-${programId}`).fill("2");
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.locator(`#adjReload-${programId}`)).toBeVisible();

  const { content, versionNo } = await current(request, userEmail);
  expect(versionNo).toBe(2);
  expect(content.periods.map((p) => p.n)).toEqual([1, 2, 3, 4, 5]);
  const a = content.sessionTemplates.find((t) => t.key === "A");
  expect(a.scope.periods).toEqual([1, 2, 3, 4, 5]);
  expect(a.items[0].rx).toMatchObject({ 2: "3×4", 3: "3×4", 4: "3×3", 5: "3×2" });
});

test("repeating only some sessions into next week adds them without moving anything, and undo restores", async ({ page, request, userEmail }) => {
  const programId = await createAndActivateProgram(request, userEmail, { name: "Repeatable 2", content: fourWeeks() });
  await open(page, programId);

  await page.locator(`#adjAction-${programId}`).selectOption("repeat-week");
  await page.locator(`input[name="adjWhat-${programId}"][value="some"]`).check();
  await expect(page.locator(`#adjPreview-${programId}`)).toContainText("Tick the sessions");
  await page.locator(`#adjKeys-${programId} input[value="B"]`).check();
  await page.locator(`#adjAction-${programId}`).selectOption("copy-sessions");
  await page.locator(`#adjTgt-${programId}`).selectOption("3");
  await expect(page.locator(`#adjPreview-${programId}`)).toContainText("Week 3 gains 1 extra session: BR");
  await page.locator(`#adjConfirm-${programId}`).fill("3");
  await page.locator(`#adjSubmit-${programId}`).click();
  await expect(page.locator(`#adjUndo-${programId}`)).toBeVisible();

  let program = await current(request, userEmail);
  expect(program.content.periods.length).toBe(4);
  const br = program.content.sessionTemplates.find((t) => t.key === "BR");
  expect(br.scope).toEqual({ type: "period", n: 3 });
  expect(br.items[0].rx).toBe("3×7");

  await page.locator(`#adjUndo-${programId}`).click();
  await page.waitForEvent("load");
  program = await current(request, userEmail);
  expect(program.versionNo).toBe(3);
  expect(program.content.sessionTemplates.some((t) => t.key === "BR")).toBe(false);
});

test("repeat-week API rejects a source week that hasn't started", async ({ request, userEmail }) => {
  const programId = await createAndActivateProgram(request, userEmail, { name: "Repeatable 3", content: fourWeeks() });
  const res = await request.post(`/api/programs/${programId}/adjust`, { headers: H(userEmail), data: { action: "repeat-week", source: 4 } });
  expect(res.status()).toBe(422);
  expect((await res.json()).error).toMatch(/hasn't started/);
});

test("pausing and skipping from the UI change the schedule", async ({ page, request, userEmail }) => {
  const programId = await createAndActivateProgram(request, userEmail, { name: "Adjustable", content: fourWeeks() });
  await open(page, programId);

  await page.locator(`#adjAction-${programId}`).selectOption("pause");
  await page.locator(`#adjDaysIn-${programId}`).fill("5");
  await expect(page.locator(`#adjPreview-${programId}`)).toContainText("Week 2 now runs 12 days");
  await page.locator(`#adjConfirm-${programId}`).fill("5");
  await page.locator(`#adjSubmit-${programId}`).click();
  await expect(page.locator(`#adjReload-${programId}`)).toBeVisible();
  let program = await current(request, userEmail);
  expect(program.content.periods.find((p) => p.n === 2).lengthDays).toBe(12);

  await open(page, programId);
  await page.locator(`#adjAction-${programId}`).selectOption("skip-week");
  await page.locator(`#adjWeekIn-${programId}`).selectOption("4");
  await page.locator(`#adjConfirm-${programId}`).fill("4");
  await page.locator(`#adjSubmit-${programId}`).click();
  await expect(page.locator(`#adjReload-${programId}`)).toBeVisible();
  program = await current(request, userEmail);
  expect(program.content.periods.map((p) => p.n)).toEqual([1, 2, 3]);
});

test("a session logged ahead follows its week when a week is repeated, and a skip over a logged week is refused", async ({ request, userEmail }) => {
  const programId = await createAndActivateProgram(request, userEmail, { name: "Remap", content: fourWeeks() });
  const post = (body) => request.post(`/api/programs/${programId}/adjust`, { headers: H(userEmail), data: body });
  const log = async () => (await (await request.get("/api/sessions", { headers: H(userEmail) })).json()).sessions;
  const entry = (week) => ({ id: `${isoDaysAgo(0)}-w${week}-A-x`, sessionId: `w${week}-A`, date: isoDaysAgo(0), week, key: "A", title: "Day A", items: [] });
  await request.post("/api/sessions", { headers: H(userEmail), data: entry(3) });

  // Week 3 is logged, so skipping it is refused.
  expect((await post({ action: "skip-week", week: 3 })).status()).toBe(422);

  // Repeating week 2 inserts a new week 3; the entry for old week 3 becomes week 4.
  expect((await post({ action: "repeat-week", source: 2 })).status()).toBe(201);
  const [e] = await log();
  expect(e).toMatchObject({ week: 4, sessionId: "w4-A", key: "A" });

  // The repeated week starts with nothing done, and the source week keeps its own log.
  await request.post("/api/sessions", { headers: H(userEmail), data: { ...entry(2), id: "src-w2" } });
  const weeks = (await log()).map((x) => x.week).sort();
  expect(weeks).toEqual([2, 4]); // nothing logged in new week 3
});

test("skip refusal points to Repeat a week, and undo of a renumbering edit is refused while entries are logged ahead", async ({ request, userEmail }) => {
  const programId = await createAndActivateProgram(request, userEmail, { name: "Guards", content: fourWeeks() });
  const post = (path, body) => request.post(`/api/programs/${programId}/${path}`, { headers: H(userEmail), data: body });
  const entry = (week) => ({ id: `g-w${week}`, sessionId: `w${week}-A`, date: isoDaysAgo(0), week, key: "A", title: "Day A", items: [] });

  expect((await post("adjust", { action: "repeat-week", source: 2 })).status()).toBe(201); // v2: 5 weeks
  await request.post("/api/sessions", { headers: H(userEmail), data: entry(4) });

  const skip = await post("adjust", { action: "skip-week", week: 4 });
  expect(skip.status()).toBe(422);
  expect((await skip.json()).error).toContain("Repeat a week");

  const undo = await post("revert", { toVersion: 1 });
  expect(undo.status()).toBe(422);
  expect((await undo.json()).error).toContain("logged sessions in week 4");
});

test("repeating a week moves unfinished drafts with their week, so the new week starts empty", async ({ page, request, userEmail }) => {
  const programId = await createAndActivateProgram(request, userEmail, { name: "Drafts", content: fourWeeks() });
  await page.goto("/");
  const draft = JSON.stringify({ items: [], bw: "", sore: null, notes: "week 3 draft" });
  await page.evaluate((d) => { localStorage.setItem("ssl:draft:w3-A", d); localStorage.setItem("ssl:draft:w2-A", d); localStorage.setItem("ssl:draft:w4-B", d); }, draft);

  await page.locator('.nav button[data-view="start"]').click();
  await page.locator(`#repeat-${programId}`).click();
  await page.locator(`#adjConfirm-${programId}`).fill("2");
  await page.locator(`#adjSubmit-${programId}`).click();
  await expect(page.locator(`#adjReload-${programId}`)).toBeVisible();

  const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ssl:draft:")).sort());
  // w2 (current week) stays; old w3 -> w4, old w4 -> w5; nothing left on the new w3.
  expect(keys).toEqual(["ssl:draft:w2-A", "ssl:draft:w4-A", "ssl:draft:w5-B"]);
});
