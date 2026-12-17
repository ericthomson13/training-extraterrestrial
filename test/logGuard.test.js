import { describe, expect, it } from "vitest";
import { loggedAheadMessage, loggedAheadWeeks, renumbers } from "../functions/_lib/logGuard.js";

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
