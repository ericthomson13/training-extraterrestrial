// Direct unit tests for programEngine.js's own behavior -- specifically the
// capability that's genuinely NEW versus the old ski-specific logic
// (variable-length periods) and therefore isn't exercised by
// program-parity.test.js, whose fixture data is 100% uniform 7-day weeks.
import { describe, expect, it } from "vitest";
import { currentPeriod, getSession, periodEnd, periodPhase, periodStart, sessionKeysFor } from "../public/programEngine.js";

const content = {
  displayName: "Test Program",
  startDate: "2026-01-05", // a Monday
  periods: [
    { n: 1, phase: "Intro", lengthDays: 3, deload: false }, // a short first period
    { n: 2, phase: "Build", lengthDays: 10, deload: false }, // a long second period
    { n: 3, phase: "Peak", lengthDays: 7, deload: true },
  ],
  ongoingPeriod: { phase: "Maintenance", startDate: "2026-02-01" },
  seedMaxes: {},
  testDefinitions: [],
  videos: {},
  circuits: {},
  activation: {},
  warmupTemplates: [],
  sessionTemplates: [
    { key: "A", title: "Period 1 only", scope: { type: "period", n: 1 }, warmupTemplate: null, noWarmupSpikes: false, testDayNote: null, isTest: false, items: [] },
    { key: "B", title: "Periods 2-3", scope: { type: "periodRange", periods: [2, 3] }, warmupTemplate: null, noWarmupSpikes: false, testDayNote: null, isTest: false, items: [{ name: "Ex", rx: { 2: "3×5", 3: "4×5" }, options: {} }] },
    { key: "M", title: "Maintenance", scope: { type: "ongoing" }, warmupTemplate: null, noWarmupSpikes: false, testDayNote: null, isTest: false, items: [] },
  ],
};

describe("programEngine: variable-length periods (cumulative walk, not division)", () => {
  it("computes period boundaries by summing lengthDays, not by dividing by a fixed 7", () => {
    // period 1: days 0-2 (3 days), period 2: days 3-12 (10 days), period 3: days 13-19 (7 days)
    expect(periodStart(content, 1)).toEqual(new Date(2026, 0, 5));
    expect(periodEnd(content, 1)).toEqual(new Date(2026, 0, 7));
    expect(periodStart(content, 2)).toEqual(new Date(2026, 0, 8));
    expect(periodEnd(content, 2)).toEqual(new Date(2026, 0, 17));
    expect(periodStart(content, 3)).toEqual(new Date(2026, 0, 18));
    expect(periodEnd(content, 3)).toEqual(new Date(2026, 0, 24));
  });

  it("resolves the correct current period for a date inside a short period", () => {
    expect(currentPeriod(content, new Date(2026, 0, 6))).toBe(1);
  });

  it("resolves the correct current period for a date inside a long period", () => {
    expect(currentPeriod(content, new Date(2026, 0, 15))).toBe(2);
  });

  it("resolves the correct current period right at a boundary", () => {
    expect(currentPeriod(content, new Date(2026, 0, 8))).toBe(2); // first day of period 2
    expect(currentPeriod(content, new Date(2026, 0, 18))).toBe(3); // first day of period 3
  });

  it("falls back to period 1 before the program starts", () => {
    expect(currentPeriod(content, new Date(2025, 11, 1))).toBe(1);
  });

  it("returns 'ongoing' once every period has elapsed", () => {
    expect(currentPeriod(content, new Date(2026, 0, 25))).toBe("ongoing");
  });

  it("reads the ongoing phase label from ongoingPeriod, not from a period entry", () => {
    expect(periodPhase(content, "ongoing")).toBe("Maintenance");
  });
});

describe("programEngine: scope resolution", () => {
  it("a 'period' scope only matches its exact period number", () => {
    expect(sessionKeysFor(content, 1)).toEqual(["A"]);
    expect(sessionKeysFor(content, 2)).toEqual(["B"]);
  });

  it("a 'periodRange' scope matches every period it lists", () => {
    expect(sessionKeysFor(content, 2)).toContain("B");
    expect(sessionKeysFor(content, 3)).toContain("B");
  });

  it("an 'ongoing' scope only matches the ongoing sentinel, never a period number", () => {
    expect(sessionKeysFor(content, "ongoing")).toEqual(["M"]);
    expect(sessionKeysFor(content, 1)).not.toContain("M");
  });

  it("resolves rx by period number for a periodRange session", () => {
    expect(getSession(content, 2, "B").items[0].rx).toBe("3×5");
    expect(getSession(content, 3, "B").items[0].rx).toBe("4×5");
  });

  it("a deload period ORs into noWarmupSpikes even when the template itself doesn't set it", () => {
    expect(getSession(content, 3, "B").noWarmupSpikes).toBe(true);
    expect(getSession(content, 2, "B").noWarmupSpikes).toBe(false);
  });
});

describe("graceful handling of missing optional fields", () => {
  const content = {
    startDate: "2027-01-04",
    periods: [{ n: 1, lengthDays: 7 }],
    sessionTemplates: [{ key: "A", scope: { type: "period", n: 1 }, items: [{ name: "Back squat" }] }],
  };
  it("defaults title to the key, phase to empty, and an item with no rx to one set", () => {
    const s = getSession(content, 1, "A");
    expect(s.title).toBe("A");
    expect(periodPhase(content, 1)).toBe("");
    expect(s.items[0]).toMatchObject({ name: "Back squat", rx: "", sets: 1 });
  });
});

import { nextUp as _nextUp, currentPeriod as _currentPeriod } from "../public/programEngine.js";
describe("nextUp", () => {
  const mk = (extra = {}) => ({
    startDate: "2026-10-05",
    periods: [1, 2, 3].map((n) => ({ n, lengthDays: 7, phase: "p" })),
    sessionTemplates: [
      { key: "A", scope: { type: "periodRange", periods: [1, 2, 3] } },
      { key: "B", scope: { type: "periodRange", periods: [1, 2, 3] } },
      { key: "C", scope: { type: "periodRange", periods: [1, 2, 3] } },
      { key: "D", scope: { type: "periodRange", periods: [1, 2, 3] } },
    ],
    ...extra,
  });
  const wk2 = new Date(2026, 9, 14);
  const L = (week, ...keys) => keys.map((key) => ({ week, key }));
  it("opens the first undone session, not the one after the last done (A, D done -> B)", () => {
    expect(_nextUp(mk(), [...L(2, "A", "D")], wk2)).toEqual({ week: 2, key: "B" });
  });
  it("ignores skipped earlier weeks and later-logged weeks do not pull it forward", () => {
    expect(_nextUp(mk(), L(1, "A"), wk2)).toEqual({ week: 2, key: "A" });
  });
  it("moves to the next week when the current one is complete", () => {
    expect(_nextUp(mk(), L(2, "A", "B", "C", "D"), wk2)).toEqual({ week: 3, key: "A" });
  });
  it("stays on the current week when everything ahead is also done", () => {
    const log = [1, 2, 3].flatMap((w) => L(w, "A", "B", "C", "D"));
    expect(_nextUp(mk(), log, new Date(2026, 9, 21))).toEqual({ week: 3, key: "A" });
  });
  it("moves into the ongoing phase and maps the S sentinel", () => {
    const c = mk({ ongoingPeriod: { phase: "m" }, sessionTemplates: [...mk().sessionTemplates, { key: "M", scope: { type: "ongoing" } }] });
    expect(_nextUp(c, [], new Date(2027, 0, 1))).toEqual({ week: "ongoing", key: "M" });
    expect(_nextUp(c, L("S", "M"), new Date(2027, 0, 1))).toEqual({ week: "ongoing", key: "M" });
  });
  it("before the start date uses the first period", () => {
    expect(_nextUp(mk(), [], new Date(2026, 8, 1))).toEqual({ week: 1, key: "A" });
  });
});
describe("currentPeriod across DST", () => {
  it("does not flip a week early at 11:30pm on a week's last day after fall-back", () => {
    const c = { startDate: "2026-10-05", periods: [1, 2, 3, 4, 5].map((n) => ({ n, lengthDays: 7 })) };
    expect(_currentPeriod(c, new Date(2026, 10, 7, 23, 30))).toBe(5);
    expect(_currentPeriod(c, new Date(2026, 10, 8, 0, 30))).toBe(5);
  });
});

describe("nextUp ongoing detection and edges", () => {
  const base = () => ({
    startDate: "2026-10-05",
    periods: [{ n: 1, lengthDays: 7, phase: "p" }],
    sessionTemplates: [{ key: "A", scope: { type: "period", n: 1 } }],
  });
  const after = new Date(2026, 11, 1);
  it("with no ongoing phase, finishing the last week stays there instead of an empty ongoing", () => {
    expect(_nextUp(base(), [{ week: 1, key: "A" }], after)).toEqual({ week: 1, key: "A" });
  });
  it("an ongoing template alone (no ongoingPeriod) counts as an ongoing phase", () => {
    const c = base();
    c.sessionTemplates.push({ key: "M", scope: { type: "ongoing" } });
    expect(_nextUp(c, [{ week: 1, key: "A" }], after)).toEqual({ week: "ongoing", key: "M" });
  });
  it("an ongoingPeriod alone with no ongoing sessions is skipped over", () => {
    const c = { ...base(), ongoingPeriod: { phase: "m" } };
    expect(_nextUp(c, [], new Date(2026, 9, 6))).toEqual({ week: 1, key: "A" });
    expect(_nextUp(c, [{ week: 1, key: "A" }], after)).toEqual({ week: "ongoing", key: null });
  });
  it("a program with nothing to open returns a null key", () => {
    expect(_nextUp({ startDate: "2026-10-05", periods: [], sessionTemplates: [] }, [], after).key).toBeNull();
  });
  it("the first period's sessions are picked when its week is current", () => {
    expect(_nextUp(base(), [], new Date(2026, 9, 5))).toEqual({ week: 1, key: "A" });
  });
});
