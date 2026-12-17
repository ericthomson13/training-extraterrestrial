// A superset shows each exercise's last logged weight, even when the program
// names the lift differently than when it was logged ("RFESS 8RM (lb per DB)"
// earlier, "RFESS" now that it's paired with skater jumps).
import { test, expect } from "./fixtures.js";
import { createAndActivateProgram, isoDaysAgo, minimalProgram } from "./helpers.js";

test("paired RFESS shows its last weight from a differently named earlier entry", async ({ page, request, userEmail }) => {
  const content = minimalProgram({
    startDate: isoDaysAgo(0),
    sessionTemplates: [{
      key: "A", title: "Day A", scope: { type: "period", n: 1 },
      items: [
        { name: "RFESS", rx: "3×8", options: { group: "A" } },
        { name: "Skater jumps", rx: "3×5", options: { group: "A", bw: 1 } },
      ],
    }],
  });
  await createAndActivateProgram(request, userEmail, { content });
  await request.post("/api/sessions", {
    headers: { "X-Test-User-Email": userEmail },
    data: { id: "old-rfess", sessionId: "w1-T", date: isoDaysAgo(7), week: 1, key: "T", title: "Test", items: [{ name: "RFESS 8RM (lb per DB)", rx: "3×8", u: "", t: null, target: null, sets: [{ load: "45", reps: "8", rpe: "" }], note: "" }] },
  });
  await page.goto("/");
  await page.locator(".ex-group summary").click();
  await expect(page.locator(".ex-sub").first()).toContainText("Last: 45 lb");
  await expect(page.locator(".ex-sub").first()).toContainText("as RFESS 8RM (lb per DB)");
  await expect(page.locator(".ex-sub").nth(1)).not.toContainText("Last:");
});
