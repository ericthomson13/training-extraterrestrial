import { describe, expect, it } from "vitest";
import { RepeatError, applyAdjustment, copySessions, pauseSchedule, repeatOptions, repeatWeek, skipWeek } from "../public/programEdit.js";
import { getSession, periodStart, sessionKeysFor } from "../public/programEngine.js";
import { validateProgram } from "../functions/_lib/programValidator.js";
import { findUpdateViolations } from "../functions/_lib/programLock.js";

// periods: 1 Jan 4-10, 2 Jan 11-17, 3 Jan 18-24, 4 Jan 25-31; ongoing Feb 1
function base() {
  return {
    displayName: "T", units: "lb", startDate: "2027-01-04",
    periods: [1, 2, 3, 4].map((n) => ({ n, phase: n === 2 ? "Deload" : "Build", lengthDays: 7, deload: n === 2 })),
    ongoingPeriod: { phase: "Maintenance", startDate: "2027-02-01" },
    testDefinitions: [], videos: {}, circuits: {}, activation: {}, warmupTemplates: [],
    sessionTemplates: [
      { key: "A", title: "Day A", scope: { type: "periodRange", periods: [1, 2, 3, 4] }, items: [{ name: "Squat", rx: { 1: "3×5", 2: "2×5", 3: "3×3", 4: "3×2" } }] },
      { key: "B", title: "Day B", scope: { type: "periodRange", periods: [1, 2, 3, 4] }, items: [{ name: "Bench", rx: { 1: "3×8", 2: "2×8", 3: "3×6", 4: "3×4" } }] },
      { key: "T", title: "Test", scope: { type: "period", n: 2 }, items: [{ name: "Max", rx: "1×1" }] },
      { key: "M1", title: "Maint", scope: { type: "ongoing" }, items: [{ name: "Walk", rx: "1×1" }] },
    ],
  };
}
const NOW = new Date(2027, 0, 12); // inside period 2

describe("repeatOptions", () => {
  it("offers started weeks as sources and finds the next week", () => {
    const o = repeatOptions(base(), NOW);
    expect(o.current).toBe(2);
    expect(o.next).toBe(3);
    expect(o.sources.map((s) => s.n)).toEqual([1, 2]);
  });
  it("refuses once every numbered week is over", () => {
    expect(repeatOptions(base(), new Date(2027, 2, 1)).ok).toBe(false);
  });
});

describe("repeatWeek", () => {
  it("repeats a whole week right after the current one and shifts everything later", () => {
    const r = repeatWeek(base(), { source: 2, now: NOW });
    const c = r.content;
    expect(c.periods.map((p) => p.n)).toEqual([1, 2, 3, 4, 5]);
    expect(c.periods[2]).toMatchObject({ n: 3, phase: "Deload", deload: true });
    expect(c.ongoingPeriod.startDate).toBe("2027-02-08");
    expect(sessionKeysFor(c, 3).sort()).toEqual(["A", "B", "T"]);
    // new week 3 uses old week 2's prescription; old weeks 3,4 are now 4,5
    expect(getSession(c, 3, "A").items[0].rx).toBe("2×5");
    expect(getSession(c, 4, "A").items[0].rx).toBe("3×3");
    expect(getSession(c, 5, "B").items[0].rx).toBe("3×4");
    expect(sessionKeysFor(c, 4)).toEqual(["A", "B"]);
    expect(periodStart(c, 3).getDate()).toBe(18);
    expect(periodStart(c, 4).getDate()).toBe(25);
  });

  it("produces a valid program that doesn't touch past weeks", () => {
    const r = repeatWeek(base(), { source: 2, now: NOW });
    expect(validateProgram(r.content).errors).toEqual([]);
    expect(findUpdateViolations(base(), r.content, NOW)).toEqual([]);
  });

  it("copies only the chosen sessions into the new week", () => {
    const r = repeatWeek(base(), { source: 2, keys: ["B"], now: NOW });
    expect(sessionKeysFor(r.content, 3)).toEqual(["B"]);
    expect(getSession(r.content, 3, "B").items[0].rx).toBe("2×8");
    expect(getSession(r.content, 4, "A").items[0].rx).toBe("3×3");
    expect(r.content.periods.length).toBe(5);
    expect(validateProgram(r.content).errors).toEqual([]);
  });

  it("can repeat an earlier week (slotted after the current one)", () => {
    const r = repeatWeek(base(), { source: 1, now: NOW });
    expect(getSession(r.content, 3, "A").items[0].rx).toBe("3×5");
    expect(r.content.periods[2].deload).toBe(false);
  });

  it("does not mutate its input", () => {
    const b = base();
    repeatWeek(b, { source: 2, now: NOW });
    expect(b).toEqual(base());
  });

  it("rejects bad input", () => {
    expect(() => repeatWeek(base(), { source: 4, now: NOW })).toThrow(RepeatError);
    expect(() => repeatWeek(base(), { source: 9, now: NOW })).toThrow(RepeatError);
    expect(() => repeatWeek(base(), { source: 2, keys: ["Z"], now: NOW })).toThrow(/no session Z/);
  });
});

describe("copySessions", () => {
  it("adds chosen sessions to the next week without moving anything", () => {
    const r = copySessions(base(), { source: 2, keys: ["A", "B"], target: 3, now: NOW });
    const c = r.content;
    expect(c.periods.length).toBe(4);
    expect(c.ongoingPeriod.startDate).toBe("2027-02-01");
    expect(sessionKeysFor(c, 3).sort()).toEqual(["A", "AR", "B", "BR"]);
    expect(getSession(c, 3, "AR").items[0].rx).toBe("2×5");
    expect(getSession(c, 3, "A").items[0].rx).toBe("3×3");
    expect(validateProgram(c).errors).toEqual([]);
    expect(findUpdateViolations(base(), c, NOW)).toEqual([]);
  });
  it("can target a later week, or this week when the source was earlier", () => {
    expect(sessionKeysFor(copySessions(base(), { source: 2, keys: ["A"], target: 4, now: NOW }).content, 4)).toContain("AR");
    expect(sessionKeysFor(copySessions(base(), { source: 1, keys: ["B"], target: 2, now: NOW }).content, 2)).toContain("BR");
  });
  it("picks a fresh key when a repeat was already added", () => {
    const once = copySessions(base(), { source: 2, keys: ["A"], target: 3, now: NOW }).content;
    const twice = copySessions(once, { source: 2, keys: ["A"], target: 3, now: NOW }).content;
    expect(sessionKeysFor(twice, 3).sort()).toEqual(["A", "AR", "AR2", "B"]);
  });
  it("rejects bad targets and empty picks", () => {
    expect(() => copySessions(base(), { source: 2, keys: ["A"], target: 1, now: NOW })).toThrow(/isn't open/);
    expect(() => copySessions(base(), { source: 2, keys: ["A"], target: 2, now: NOW })).toThrow(/different week/);
    expect(() => copySessions(base(), { source: 2, keys: [], target: 3, now: NOW })).toThrow(/at least one/);
  });
});

describe("pauseSchedule", () => {
  it("stretches the current week and pushes later weeks and in-season back", () => {
    const r = pauseSchedule(base(), { days: 7, now: NOW });
    const c = r.content;
    expect(c.periods.find((p) => p.n === 2).lengthDays).toBe(14);
    expect(periodStart(c, 3).getDate()).toBe(25); // was Jan 18
    expect(c.ongoingPeriod.startDate).toBe("2027-02-08");
    expect(c.sessionTemplates.length).toBe(base().sessionTemplates.length);
    expect(validateProgram(c).errors).toEqual([]);
    expect(findUpdateViolations(base(), c, NOW)).toEqual([]);
  });
  it("rejects silly lengths", () => {
    expect(() => pauseSchedule(base(), { days: 0, now: NOW })).toThrow(RepeatError);
    expect(() => pauseSchedule(base(), { days: 90, now: NOW })).toThrow(RepeatError);
  });
});

describe("skipWeek", () => {
  it("removes an upcoming week and pulls everything after it forward", () => {
    const r = skipWeek(base(), { week: 3, now: NOW });
    const c = r.content;
    expect(c.periods.map((p) => p.n)).toEqual([1, 2, 3]);
    expect(c.ongoingPeriod.startDate).toBe("2027-01-25");
    expect(getSession(c, 3, "A").items[0].rx).toBe("3×2"); // old week 4
    expect(c.sessionTemplates.find((t) => t.key === "A").scope.periods).toEqual([1, 2, 3]);
    expect(validateProgram(c).errors).toEqual([]);
    expect(findUpdateViolations(base(), c, NOW)).toEqual([]);
  });
  it("drops a single-week session along with its week", () => {
    const b = base();
    b.sessionTemplates.push({ key: "X", title: "Only 3", scope: { type: "period", n: 3 }, items: [{ name: "X", rx: "1×1" }] });
    const c = skipWeek(b, { week: 3, now: NOW }).content;
    expect(c.sessionTemplates.some((t) => t.key === "X")).toBe(false);
  });
  it("only skips weeks that haven't started", () => {
    expect(() => skipWeek(base(), { week: 2, now: NOW })).toThrow(/can't be skipped/);
    expect(() => skipWeek(base(), { week: 1, now: NOW })).toThrow(/can't be skipped/);
  });
});

describe("applyAdjustment", () => {
  it("dispatches by action and rejects unknown ones", () => {
    expect(applyAdjustment(base(), { action: "pause", days: 3 }, NOW).content.periods[1].lengthDays).toBe(10);
    expect(() => applyAdjustment(base(), { action: "nope" }, NOW)).toThrow(/Unknown action/);
  });
});

import { shiftDraftKeys as _shiftDraftKeys } from "../public/programEdit.js";
describe("shiftDraftKeys", () => {
  const keys = ["ssl:draft:w2-A", "ssl:draft:w3-A", "ssl:draft:w4-B", "ssl:draft:wS-M", "ssl:log", "other"];
  it("repeat: later weeks' drafts move up so the new week starts empty", () => {
    expect(_shiftDraftKeys(keys, { after: 2, delta: 1 })).toEqual([["ssl:draft:w3-A", "ssl:draft:w4-A"], ["ssl:draft:w4-B", "ssl:draft:w5-B"]]);
  });
  it("skip: later weeks move down and the skipped week's draft is dropped", () => {
    expect(_shiftDraftKeys(keys, { after: 3, delta: -1 })).toEqual([["ssl:draft:w3-A", null], ["ssl:draft:w4-B", "ssl:draft:w3-B"]]);
  });
  it("does nothing without a shift", () => {
    expect(_shiftDraftKeys(keys, null)).toEqual([]);
  });
});
