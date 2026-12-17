import { describe, expect, it } from "vitest";
import { planLogRemap, loggedAheadMessage, loggedAheadWeeks, renumbers } from "../functions/_lib/logGuard.js";

const c = { startDate: "2026-10-05", periods: [1, 2, 3, 4].map((n) => ({ n, lengthDays: 7 })) };
const now = new Date(2026, 9, 14); // week 2
const e = (week) => ({ week, key: "A" });

describe("loggedAheadWeeks", () => {
  it("lists distinct weeks after the current one, sorted", () => {
    expect(loggedAheadWeeks(c, [e(4), e(3), e(3), e(2), e(1)], now)).toEqual([3, 4]);
  });
  it("is empty when nothing is ahead, and for the ongoing phase or S entries", () => {
    expect(loggedAheadWeeks(c, [e(1), e(2)], now)).toEqual([]);
    expect(loggedAheadWeeks(c, [e("S")], now)).toEqual([]);
    expect(loggedAheadWeeks(c, [e(9)], new Date(2027, 5, 1))).toEqual([]);
  });
});
describe("helpers", () => {
  it("formats singular and plural", () => {
    expect(loggedAheadMessage([3])).toContain("in week 3,");
    expect(loggedAheadMessage([3, 4])).toContain("in weeks 3, 4,");
  });
  it("renumbers only when the period count changes", () => {
    expect(renumbers(c, { periods: c.periods.slice(1) })).toBe(true);
    expect(renumbers(c, { periods: c.periods })).toBe(false);
  });
});

describe("planLogRemap", () => {
  const ent = (id, week) => ({ id, week, key: "A", sessionId: `w${week}-A` });
  it("repeat-week shifts only weeks after the current one, updating sessionId", () => {
    const { blocked, updates } = planLogRemap("repeat-week", c, [ent("a", 1), ent("b", 2), ent("c", 3), ent("d", 4)], {}, now);
    expect(blocked).toBeNull();
    expect(updates.map((u) => [u.id, u.week, u.sessionId, u.from.week])).toEqual([["c", 4, "w4-A", 3], ["d", 5, "w5-A", 4]]);
  });
  it("skip-week pulls later weeks down and leaves earlier ones", () => {
    const { updates } = planLogRemap("skip-week", c, [ent("a", 2), ent("c", 4)], { week: 3 }, now);
    expect(updates.map((u) => [u.id, u.week, u.sessionId])).toEqual([["c", 3, "w3-A"]]);
  });
  it("skip-week is refused when the skipped week already has entries", () => {
    const r = planLogRemap("skip-week", c, [ent("c", 3)], { week: 3 }, now);
    expect(r.blocked).toContain("week 3");
    expect(r.blocked).toContain("Repeat a week");
    expect(r.updates).toEqual([]);
  });
  it("ignores S entries, other actions, and the ongoing phase; tolerates a missing sessionId", () => {
    expect(planLogRemap("repeat-week", c, [{ id: "s", week: "S", key: "M" }], {}, now).updates).toEqual([]);
    expect(planLogRemap("pause", c, [ent("c", 3)], {}, now).updates).toEqual([]);
    expect(planLogRemap("repeat-week", c, [ent("c", 3)], {}, new Date(2027, 5, 1)).updates).toEqual([]);
    expect(planLogRemap("repeat-week", c, [{ id: "x", week: 3, key: "A" }], {}, now).updates[0].sessionId).toBeUndefined();
  });
});

describe("logGuard exact behavior", () => {
  it("returns nothing when there is no current period (empty program before its start)", () => {
    const empty = { startDate: "2026-10-05", periods: [] };
    expect(loggedAheadWeeks(empty, [e(3)], new Date(2026, 8, 1))).toEqual([]);
    expect(planLogRemap("repeat-week", empty, [{ id: "x", week: 3, key: "A", sessionId: "w3-A" }], {}, new Date(2026, 8, 1))).toEqual({ blocked: null, updates: [] });
  });
  it("ignores non-integer and fractional weeks", () => {
    expect(loggedAheadWeeks(c, [e("3"), e(3.5), e(null)], now)).toEqual([]);
  });
  it("has the full user-facing message", () => {
    expect(loggedAheadMessage([3])).toBe("You've already logged sessions in week 3, which is ahead of the calendar. Changing the number of weeks would point those entries at the wrong week, so delete them first (or adjust after the calendar catches up).");
  });
  it("skip-week refusal message is exact", () => {
    const r = planLogRemap("skip-week", c, [{ id: "c", week: 3, key: "A", sessionId: "w3-A" }], { week: 3 }, now);
    expect(r.blocked).toBe("You've already logged sessions in week 3, so it can't be skipped. To redo that week, use Repeat a week instead.");
  });
  it("reports the shift it applied and rolls back with the old values", () => {
    const rep = planLogRemap("repeat-week", c, [{ id: "c", week: 3, key: "A", sessionId: "w3-A" }], {}, now);
    expect(rep.shift).toEqual({ after: 2, delta: 1 });
    expect(rep.updates[0].from).toEqual({ week: 3, sessionId: "w3-A" });
    const skip = planLogRemap("skip-week", c, [{ id: "d", week: 4, key: "A", sessionId: "w4-A" }], { week: 3 }, now);
    expect(skip.shift).toEqual({ after: 3, delta: -1 });
  });
  it("only rewrites the leading w<n>- of the sessionId", () => {
    const r = planLogRemap("repeat-week", c, [{ id: "c", week: 3, key: "A", sessionId: "w3-A-w3-x" }], {}, now);
    expect(r.updates[0].sessionId).toBe("w4-A-w3-x");
  });
  it("leaves entries at or before the current week alone, and doesn't skip a week with no entries", () => {
    expect(planLogRemap("repeat-week", c, [e(1), e(2)].map((x, i) => ({ ...x, id: String(i) })), {}, now).updates).toEqual([]);
    expect(planLogRemap("skip-week", c, [{ id: "a", week: 1, key: "A" }], { week: 3 }, now).blocked).toBeNull();
  });
});

describe("logGuard stragglers", () => {
  const long = { startDate: "2026-01-05", periods: Array.from({ length: 14 }, (_, i) => ({ n: i + 1, lengthDays: 7 })) };
  const wk2 = new Date(2026, 0, 14);
  it("refuses a skip when ANY entry is in that week (not only when all are)", () => {
    const log = [{ id: "a", week: 5, key: "A", sessionId: "w5-A" }, { id: "b", week: 6, key: "A", sessionId: "w6-A" }];
    expect(planLogRemap("skip-week", long, log, { week: 5 }, wk2).blocked).toContain("week 5");
  });
  it("rewrites multi-digit week ids in full (w12 -> w13)", () => {
    const r = planLogRemap("repeat-week", long, [{ id: "a", week: 12, key: "A", sessionId: "w12-A" }], {}, wk2);
    expect(r.updates[0]).toMatchObject({ week: 13, sessionId: "w13-A" });
  });
});
