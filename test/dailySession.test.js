import { describe, expect, it } from "vitest";
import { getSession, nextUp, sessionKeysFor } from "../public/programEngine.js";
import { repeatOptions, repeatWeek } from "../public/programEdit.js";
import { findUpdateViolations } from "../functions/_lib/programLock.js";
import { validateProgram } from "../functions/_lib/programValidator.js";

const content = (daily = true) => ({
  startDate: "2027-01-04",
  periods: [{ n: 1, lengthDays: 7 }, { n: 2, lengthDays: 7 }],
  sessionTemplates: [
    { key: "A", scope: { type: "periodRange", periods: [1, 2] }, items: [{ name: "Back squat" }] },
    { key: "PT", daily, scope: { type: "periodRange", periods: [1, 2] }, items: [{ name: "Cat cow" }] },
  ],
});
const now = new Date(2027, 0, 5);

describe("daily sessions", () => {
  it("are flagged on the session", () => {
    expect(getSession(content(), 1, "PT").daily).toBe(true);
    expect(getSession(content(), 1, "A").daily).toBe(false);
  });

  it("never count as the next thing left to do in a week", () => {
    expect(nextUp(content(), [{ week: 1, key: "A" }], now)).toEqual({ week: 2, key: "A" });
  });

  it("must be a boolean", () => {
    expect(validateProgram(content()).errors).toEqual([]);
    expect(validateProgram(content("yes")).errors).toEqual(["sessionTemplates[PT]: daily must be a boolean"]);
  });
});

describe("changing a daily set", () => {
  const midWeek2 = new Date(2027, 0, 13);
  const edit = (fn) => { const c = content(); fn(c); return c; };

  it("is allowed after weeks it covers have happened", () => {
    const next = edit((c) => { c.sessionTemplates[1].items = [{ name: "Clamshell" }]; });
    expect(findUpdateViolations(content(), next, midWeek2)).toEqual([]);
  });

  it("includes dropping it", () => {
    const next = edit((c) => { c.sessionTemplates.pop(); });
    expect(findUpdateViolations(content(), next, midWeek2)).toEqual([]);
  });

  it("does not unlock an ordinary session that gets marked daily", () => {
    const next = edit((c) => { c.sessionTemplates[0].daily = true; });
    expect(findUpdateViolations(content(), next, midWeek2).length).toBeGreaterThan(0);
  });

  it("is never offered as a missed session, and a repeated week still has it", () => {
    expect(repeatOptions(content(), now).sources[0].sessions.map((s) => s.key)).toEqual(["A"]);
    expect(sessionKeysFor(repeatWeek(content(), { source: 1, now }).content, 2)).toEqual(["A", "PT"]);
  });
});
