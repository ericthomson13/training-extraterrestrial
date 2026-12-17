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
