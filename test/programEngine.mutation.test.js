// Mutation-hardening tests for programEngine.js: boundaries, nulls, defaults
// and rx parsing that the main tests don't pin down.
import { describe, expect, it } from "vitest";
import {
  currentPeriod, getSession, parseISO, periodEnd, periodLabel, periodMeta, periodPhase, periodStart, sessionKeysFor,
} from "../public/programEngine.js";

const tpl = (over) => ({ key: "A", scope: { type: "period", n: 1 }, items: [], ...over });
const mk = (over = {}) => ({
  startDate: "2026-01-05",
  periods: [
    { n: 1, phase: "Intro", lengthDays: 3 },
    { n: 2, phase: "Build", lengthDays: 4, deload: true },
  ],
  ongoingPeriod: { phase: "Maint" },
  sessionTemplates: [],
  ...over,
});

describe("parseISO", () => {
  it("builds a local date with 1-based month", () => {
    expect(parseISO("2026-03-09")).toEqual(new Date(2026, 2, 9));
  });
});

describe("period boundaries", () => {
  it("returns null for unknown periods", () => {
    expect(periodStart(mk(), 99)).toBeNull();
    expect(periodEnd(mk(), 99)).toBeNull();
    expect(periodMeta(mk(), 99)).toBeNull();
  });
  it("periodEnd is the last day (exclusive end minus one)", () => {
    expect(periodEnd(mk(), 1)).toEqual(new Date(2026, 0, 7));
    expect(periodEnd(mk(), 2)).toEqual(new Date(2026, 0, 11));
  });
  it("periodMeta returns the period object", () => {
    expect(periodMeta(mk(), 2).phase).toBe("Build");
  });
  it("crosses month boundaries", () => {
    const c = mk({ startDate: "2026-01-30" });
    expect(periodStart(c, 2)).toEqual(new Date(2026, 1, 2));
    expect(periodEnd(c, 2)).toEqual(new Date(2026, 1, 5));
  });
});

describe("currentPeriod", () => {
  it("is exactly period 1 on day 0 and still before start on day -1", () => {
    expect(currentPeriod(mk(), new Date(2026, 0, 5))).toBe(1);
    expect(currentPeriod(mk(), new Date(2026, 0, 4, 23, 59))).toBe(1);
  });
  it("before start with no periods is null, not 'ongoing'", () => {
    expect(currentPeriod(mk({ periods: [] }), new Date(2025, 0, 1))).toBeNull();
  });
  it("on the start day itself with no periods is 'ongoing', not the pre-start fallback", () => {
    expect(currentPeriod(mk({ periods: [] }), new Date(2026, 0, 5))).toBe("ongoing");
  });
  it("after start with no periods is 'ongoing'", () => {
    expect(currentPeriod(mk({ periods: [] }), new Date(2026, 0, 6))).toBe("ongoing");
  });
  it("last day of the last period is still that period, next day is ongoing", () => {
    expect(currentPeriod(mk(), new Date(2026, 0, 11, 12))).toBe(2);
    expect(currentPeriod(mk(), new Date(2026, 0, 12))).toBe("ongoing");
  });
  it("last day of period 1 and first of 2", () => {
    expect(currentPeriod(mk(), new Date(2026, 0, 7, 23))).toBe(1);
    expect(currentPeriod(mk(), new Date(2026, 0, 8))).toBe(2);
  });
  it("defaults now to the current time (far past start => ongoing)", () => {
    expect(currentPeriod(mk({ startDate: "2000-01-01" }))).toBe("ongoing");
  });
});

describe("labels and phases", () => {
  it("labels", () => {
    expect(periodLabel("ongoing")).toBe("In-season");
    expect(periodLabel(3)).toBe("Week 3");
  });
  it("phase for numbered, unknown and ongoing periods", () => {
    expect(periodPhase(mk(), 1)).toBe("Intro");
    expect(periodPhase(mk(), 99)).toBe("");
    expect(periodPhase(mk(), "ongoing")).toBe("Maint");
    expect(periodPhase(mk({ ongoingPeriod: undefined }), "ongoing")).toBe("");
    expect(periodPhase(mk({ ongoingPeriod: {} }), "ongoing")).toBe("");
  });
  it("a period without a phase gives empty string", () => {
    expect(periodPhase(mk({ periods: [{ n: 1, lengthDays: 1 }] }), 1)).toBe("");
  });
});

describe("sessionKeysFor / scope matching", () => {
  const c = mk({
    sessionTemplates: [
      tpl({ key: "A", scope: { type: "period", n: 1 } }),
      tpl({ key: "R", scope: { type: "periodRange", periods: [1, 2] } }),
      tpl({ key: "O", scope: { type: "ongoing" } }),
      tpl({ key: "X", scope: { type: "weird", n: 1, periods: [1] } }),
    ],
  });
  it("matches by scope type", () => {
    expect(sessionKeysFor(c, 1)).toEqual(["A", "R"]);
    expect(sessionKeysFor(c, 2)).toEqual(["R"]);
    expect(sessionKeysFor(c, 3)).toEqual([]);
    expect(sessionKeysFor(c, "ongoing")).toEqual(["O"]);
  });
  it("ongoing never matches period-scoped templates", () => {
    expect(getSession(c, "ongoing", "A")).toBeNull();
    expect(getSession(c, 1, "O")).toBeNull();
  });
  it("unknown scope types never apply", () => {
    expect(getSession(c, 1, "X")).toBeNull();
  });
});

describe("getSession shape and defaults", () => {
  it("fills defaults", () => {
    const c = mk({ sessionTemplates: [tpl({ key: "A" })] });
    expect(getSession(c, 1, "A")).toEqual({
      id: "p1-A", period: 1, key: "A", title: "A", shortLabel: "A", items: [],
      isTest: false, daily: false, noWarmupSpikes: false, warmupTemplate: null, testDayNote: null,
    });
  });
  it("passes through authored fields", () => {
    const c = mk({
      sessionTemplates: [tpl({ title: "T", shortLabel: "S", isTest: true, noWarmupSpikes: true, warmupTemplate: "w", testDayNote: "n" })],
    });
    expect(getSession(c, 1, "A")).toMatchObject({
      title: "T", shortLabel: "S", isTest: true, noWarmupSpikes: true, warmupTemplate: "w", testDayNote: "n",
    });
  });
  it("uses the ongoing id", () => {
    const c = mk({ sessionTemplates: [tpl({ key: "M", scope: { type: "ongoing" } })] });
    const s = getSession(c, "ongoing", "M");
    expect(s.id).toBe("pongoing-M");
    expect(s.noWarmupSpikes).toBe(false);
  });
  it("deload periods force noWarmupSpikes; non-deload do not; ongoing never", () => {
    const c = mk({
      sessionTemplates: [
        tpl({ key: "A", scope: { type: "periodRange", periods: [1, 2] } }),
        tpl({ key: "M", scope: { type: "ongoing" } }),
      ],
      ongoingPeriod: { phase: "x", deload: true },
    });
    expect(getSession(c, 2, "A").noWarmupSpikes).toBe(true);
    expect(getSession(c, 1, "A").noWarmupSpikes).toBe(false);
    expect(getSession(c, "ongoing", "M").noWarmupSpikes).toBe(false);
  });
  it("unknown period number with a matching scope is not a deload", () => {
    const c = mk({ sessionTemplates: [tpl({ scope: { type: "period", n: 9 } })] });
    expect(getSession(c, 9, "A").noWarmupSpikes).toBe(false);
  });
  it("picks the template whose scope applies when keys repeat", () => {
    const c = mk({
      sessionTemplates: [
        tpl({ key: "A", title: "one", scope: { type: "period", n: 1 } }),
        tpl({ key: "A", title: "two", scope: { type: "period", n: 2 } }),
      ],
    });
    expect(getSession(c, 2, "A").title).toBe("two");
  });
});

describe("getSession items", () => {
  const items = (rx, options) => {
    const c = mk({ sessionTemplates: [tpl({ items: [{ name: "Ex", rx, options }] })] });
    return getSession(c, 1, "A").items;
  };
  it("indexes surviving items contiguously after skipping", () => {
    const c = mk({
      sessionTemplates: [tpl({ scope: { type: "periodRange", periods: [1, 2] }, items: [
        { name: "a", rx: { 2: "1" } }, { name: "b", rx: "2×3" }, { name: "c", rx: { 1: "x" } },
      ] })],
    });
    const s = getSession(c, 1, "A").items;
    expect(s.map((x) => [x.i, x.name])).toEqual([[0, "b"], [1, "c"]]);
  });
  it("missing rx is a loggable exercise with empty rx; options missing ok", () => {
    expect(items(undefined, undefined)[0]).toMatchObject({ i: 0, name: "Ex", rx: "", sets: 1, reps: "", pct: null });
    expect(items(null)[0].rx).toBe("");
  });
  it("period-missing key in object rx skips the item", () => {
    expect(items({ 2: "3×5" })).toEqual([]);
  });
  it("empty-string variant is kept (not treated as skipped)", () => {
    expect(items({ 1: "" })).toHaveLength(1);
  });
  it("N×M", () => {
    expect(items("3×5")[0]).toMatchObject({ sets: 3, reps: "5", pct: null });
    expect(items("12 × 10 reps")[0]).toMatchObject({ sets: 12, reps: "10" });
  });
  it("N× with no reps", () => {
    expect(items("4× each")[0]).toMatchObject({ sets: 4, reps: "" });
    expect(items("12× each")[0]).toMatchObject({ sets: 12, reps: "" });
    expect(items("4 × each")[0]).toMatchObject({ sets: 4, reps: "" });
  });
  it("rounds", () => {
    expect(items("3 rounds")[0]).toMatchObject({ sets: 3, reps: "" });
    expect(items("1 round of x")[0].sets).toBe(1);
    expect(items("do 5round")[0].sets).toBe(5);
  });
  it("N×M must be anchored at the start", () => {
    expect(items("warm 3×5")[0]).toMatchObject({ sets: 1, reps: "" });
    expect(items("a 3×")[0]).toMatchObject({ sets: 1 });
  });
  it("N× takes priority over rounds when anchored", () => {
    expect(items("2× 3 rounds")[0].sets).toBe(2);
  });
  it("multi-digit sets and reps are fully captured", () => {
    expect(items("10×12")[0]).toMatchObject({ sets: 10, reps: "12" });
    expect(items("20 rounds")[0].sets).toBe(20);
  });
  it("percent parses from rx and overrides option pct", () => {
    expect(items("3×5 @ 82.5%")[0].pct).toBeCloseTo(0.825);
    expect(items("3×5 @80%", { pct: 0.5 })[0].pct).toBeCloseTo(0.8);
    expect(items("3×5 @ 7%")[0].pct).toBeCloseTo(0.07);
  });
  it("percent without @ is ignored; option pct kept", () => {
    expect(items("3×5 80%", { pct: 0.6 })[0].pct).toBe(0.6);
    expect(items("3×5")[0].pct).toBeNull();
    expect(items("3×5", { pct: 0 })[0].pct).toBeNull();
  });
  it("options are merged into the item, but parsed values win", () => {
    const it0 = items("2×4", { note: "hi", sets: 99, name: "other" })[0];
    expect(it0.note).toBe("hi");
    expect(it0.sets).toBe(2);
    expect(it0.name).toBe("other");
  });
  it("percent as a numeric option on rx-less item", () => {
    expect(items("", { pct: 0.7 })[0].pct).toBe(0.7);
  });
});
