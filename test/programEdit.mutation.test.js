import { describe, expect, it } from "vitest";
import { RepeatError, applyAdjustment, copySessions, pauseSchedule, repeatOptions, repeatWeek, skipWeek } from "../public/programEdit.js";
import { getSession, sessionKeysFor } from "../public/programEngine.js";

// periods: 1 Jan 4-10, 2 Jan 11-17 (deload), 3 Jan 18-24, 4 Jan 25-31; ongoing Feb 1
function base() {
  return {
    displayName: "T", units: "lb", startDate: "2027-01-04",
    periods: [1, 2, 3, 4].map((n) => ({ n, phase: n === 2 ? "Deload" : "Build", lengthDays: 7, deload: n === 2 })),
    ongoingPeriod: { phase: "Maintenance", startDate: "2027-02-01" },
    testDefinitions: [], videos: {}, circuits: {}, activation: {}, warmupTemplates: [],
    sessionTemplates: [
      { key: "A", title: "Day A", shortLabel: "A-short", scope: { type: "periodRange", periods: [1, 2, 3, 4] }, items: [{ name: "Squat", rx: { 1: "3×5", 2: "2×5", 3: "3×3", 4: "3×2" } }] },
      { key: "B", title: "Day B", scope: { type: "periodRange", periods: [1, 2, 3, 4] }, items: [{ name: "Bench", rx: { 1: "3×8", 2: "2×8", 3: "3×6", 4: "3×4" } }] },
      { key: "T", scope: { type: "period", n: 2 }, items: [{ name: "Max", rx: "1×1" }] },
      { key: "M1", title: "Maint", scope: { type: "ongoing" }, items: [{ name: "Walk", rx: "1×1" }] },
    ],
  };
}
const NOW = new Date(2027, 0, 12); // inside period 2
const OVER = new Date(2027, 2, 1); // after every numbered week
const OVER_MSG = "Every numbered week of this program has already happened, so there's nothing left to adjust.";
const err = (fn) => { try { fn(); } catch (e) { return e; } throw new Error("did not throw"); };

describe("RepeatError and the 'program is over' guard", () => {
  it("is an Error subclass", () => {
    expect(new RepeatError("x")).toBeInstanceOf(Error);
    expect(new RepeatError("x").message).toBe("x");
  });
  it("repeatOptions explains itself", () => {
    expect(repeatOptions(base(), OVER)).toEqual({ ok: false, reason: OVER_MSG });
  });
  it.each([
    ["repeatWeek", () => repeatWeek(base(), { source: 1, now: OVER })],
    ["copySessions", () => copySessions(base(), { source: 1, keys: ["A"], target: 4, now: OVER })],
    ["pauseSchedule", () => pauseSchedule(base(), { days: 3, now: OVER })],
    ["skipWeek", () => skipWeek(base(), { week: 4, now: OVER })],
  ])("%s refuses with the user-facing reason", (_n, fn) => {
    const e = err(fn);
    expect(e).toBeInstanceOf(RepeatError);
    expect(e.message).toBe(OVER_MSG);
  });
});

describe("repeatOptions", () => {
  it("returns sources (started weeks with sessions), targets, upcoming and next", () => {
    expect(repeatOptions(base(), NOW)).toEqual({
      ok: true, current: 2, next: 3,
      sources: [
        { n: 1, phase: "Build", sessions: [{ key: "A", title: "Day A" }, { key: "B", title: "Day B" }] },
        { n: 2, phase: "Deload", sessions: [{ key: "A", title: "Day A" }, { key: "B", title: "Day B" }, { key: "T", title: "T" }] },
      ],
      targets: [{ n: 2, phase: "Deload" }, { n: 3, phase: "Build" }, { n: 4, phase: "Build" }],
      upcoming: [{ n: 3, phase: "Build" }, { n: 4, phase: "Build" }],
    });
  });
  it("has next=null in the last week and drops weeks with no sessions", () => {
    const c = base();
    c.sessionTemplates = c.sessionTemplates.filter((t) => t.key !== "T" && t.key !== "B");
    c.sessionTemplates[0].scope.periods = [2, 3, 4];
    const o = repeatOptions(c, new Date(2027, 0, 26));
    expect(o.current).toBe(4);
    expect(o.next).toBeNull();
    expect(o.upcoming).toEqual([]);
    expect(o.sources.map((s) => s.n)).toEqual([2, 3, 4]);
  });
  it("lets a periodRange template count only for weeks it lists", () => {
    const c = base();
    c.sessionTemplates[1].scope.periods = [3];
    expect(repeatOptions(c, NOW).sources[1].sessions.map((s) => s.key)).toEqual(["A", "T"]);
  });
});

describe("source validation", () => {
  const rw = (p) => () => repeatWeek(base(), { now: NOW, ...p });
  it.each([
    [{ source: 9 }, "Week 9 doesn't exist in this program."],
    [{ source: 1.5 }, "Week 1.5 doesn't exist in this program."],
    [{ source: undefined }, "Week undefined doesn't exist in this program."],
    [{ source: 3 }, "Week 3 hasn't started yet, so it can't be missed or repeated."],
    [{ source: 1, keys: ["Z"] }, "Week 1 has no session Z."],
    [{ source: 1, keys: ["A", "Y", "Z"] }, "Week 1 has no session Y, Z."],
    [{ source: 1, keys: ["T"] }, "Week 1 has no session T."],
    [{ source: 1, keys: [] }, "Week 1 has no sessions to copy."],
  ])("repeatWeek %j -> %s", (p, msg) => {
    const e = err(rw(p));
    expect(e).toBeInstanceOf(RepeatError);
    expect(e.message).toBe(msg);
  });
  it("reports a week with no sessions at all", () => {
    const c = base();
    c.sessionTemplates = c.sessionTemplates.filter((t) => t.scope.type === "ongoing");
    expect(err(() => repeatWeek(c, { source: 1, now: NOW })).message).toBe("Week 1 has no sessions to copy.");
  });
  it("accepts the current week as a source", () => {
    expect(() => repeatWeek(base(), { source: 2, now: NOW })).not.toThrow();
  });
});

describe("repeatWeek output", () => {
  it("full repeat: summary and explanation lines", () => {
    const r = repeatWeek(base(), { source: 1, now: NOW });
    expect(r.summary).toBe("Week 1 repeated as new week 3; later weeks and in-season start pushed back 7 days");
    expect(r.lines).toEqual([
      "New week 3 repeats all of week 1 (A, B).",
      "Weeks 4–5 are the old weeks 3–4, 7 days later.",
      "In-season now starts 2027-02-08 (was 2027-02-01).",
    ]);
  });
  it("does not mutate its input", () => {
    const c = base();
    const snapshot = JSON.stringify(c);
    repeatWeek(c, { source: 1, now: NOW });
    expect(JSON.stringify(c)).toBe(snapshot);
  });
  it("partial repeat via keys names just those sessions", () => {
    const r = repeatWeek(base(), { source: 2, keys: ["A", "T"], now: NOW });
    expect(r.summary).toBe("Week 2 sessions A, T repeated as new week 3; later weeks and in-season start pushed back 7 days");
    expect(r.lines[0]).toBe("New week 3 repeats just A, T from week 2.");
    expect(sessionKeysFor(r.content, 3).sort()).toEqual(["A", "T"]);
  });
  it("picking every session is not a partial repeat", () => {
    const r = repeatWeek(base(), { source: 1, keys: ["A", "B"], now: NOW });
    expect(r.lines[0]).toBe("New week 3 repeats all of week 1 (A, B).");
    expect(r.summary).toMatch(/^Week 1 repeated as new week 3;/);
  });
  it("the new week borrows the source's phase, length and rx, and later weeks shift", () => {
    const c = base();
    c.periods[0].lengthDays = 5;
    const r = repeatWeek(c, { source: 1, now: new Date(2027, 0, 5) });
    expect(r.content.periods.map((p) => [p.n, p.lengthDays])).toEqual([[1, 5], [2, 5], [3, 7], [4, 7], [5, 7]]);
    expect(r.content.ongoingPeriod.startDate).toBe("2027-02-06");
    expect(r.lines[1]).toBe("Weeks 3–5 are the old weeks 2–4, 5 days later.");
    expect(getSession(r.content, 2, "A").items[0].rx).toBe("3×5");
    expect(getSession(r.content, 3, "A").items[0].rx).toBe("2×5");
    expect(r.content.sessionTemplates.find((t) => t.key === "A").scope.periods).toEqual([1, 2, 3, 4, 5]);
  });
  it("sorts the extended period range even when the new week isn't last", () => {
    const r = repeatWeek(base(), { source: 1, now: NOW });
    expect(r.content.sessionTemplates[0].scope.periods).toEqual([1, 2, 3, 4, 5]);
    expect(r.content.sessionTemplates[0].items[0].rx).toEqual({ 1: "3×5", 2: "2×5", 3: "3×5", 4: "3×3", 5: "3×2" });
  });
  it("copies a period-scoped template into the new week and bumps later single-week templates", () => {
    const c = base();
    c.sessionTemplates.push({ key: "L", title: "Late", scope: { type: "period", n: 4 }, items: [{ name: "X", rx: "1×1" }] });
    const r = repeatWeek(c, { source: 2, now: NOW });
    expect(sessionKeysFor(r.content, 3).sort()).toEqual(["A", "B", "T"]);
    expect(sessionKeysFor(r.content, 5)).toContain("L");
    expect(sessionKeysFor(r.content, 4)).not.toContain("L");
    expect(getSession(r.content, 3, "T").items[0].rx).toBe("1×1");
  });
  it("leaves the ongoing template and a missing ongoing start alone", () => {
    const c = base();
    delete c.ongoingPeriod.startDate;
    const r = repeatWeek(c, { source: 1, now: NOW });
    expect(r.lines).toHaveLength(2);
    expect(r.content.ongoingPeriod.startDate).toBeUndefined();
    expect(r.content.sessionTemplates.find((t) => t.key === "M1").scope).toEqual({ type: "ongoing" });
  });
  it("says no later weeks move when repeating in the last week", () => {
    const r = repeatWeek(base(), { source: 4, now: new Date(2027, 0, 26) });
    expect(r.content.periods.map((p) => p.n)).toEqual([1, 2, 3, 4, 5]);
    expect(r.lines[1]).toBe("No later numbered weeks to move.");
  });
  it("tolerates a recurring rx that lacks the source week and non-object rx values", () => {
    const c = base();
    delete c.sessionTemplates[0].items[0].rx[1];
    c.sessionTemplates[1].items[0].rx = "plain";
    const r = repeatWeek(c, { source: 1, now: NOW });
    expect(r.content.sessionTemplates[0].items[0].rx[3]).toBeUndefined();
    expect(r.content.sessionTemplates[1].items[0].rx).toBe("plain");
  });
});

describe("copySessions", () => {
  const cs = (p, now = NOW) => copySessions(base(), { now, ...p });
  it("validates what to copy and where", () => {
    expect(err(() => cs({ source: 1, keys: [], target: 3 })).message).toBe("Pick at least one session to copy.");
    expect(err(() => cs({ source: 1, keys: null, target: 3 })).message).toBe("Pick at least one session to copy.");
    expect(err(() => cs({ source: 1, keys: "A", target: 3 })).message).toBe("Pick at least one session to copy.");
    expect(err(() => cs({ source: 1, keys: ["A"], target: 1 })).message).toBe("Week 1 isn't open to changes. Pick this week or a later one.");
    expect(err(() => cs({ source: 1, keys: ["A"], target: 9 })).message).toBe("Week 9 isn't open to changes. Pick this week or a later one.");
    expect(err(() => cs({ source: 2, keys: ["A"], target: 2 })).message).toBe("Pick a different week to add these to.");
    expect(err(() => cs({ source: 9, keys: ["A"], target: 3 })).message).toBe("Week 9 doesn't exist in this program.");
    expect(err(() => cs({ source: 1, keys: ["Q"], target: 3 })).message).toBe("Week 1 has no session Q.");
  });
  it("allows copying into the current week", () => {
    const r = cs({ source: 1, keys: ["A"], target: 2 });
    expect(sessionKeysFor(r.content, 2)).toContain("AR");
  });
  it("adds a labelled period-scoped copy with the source week's rx and reports it", () => {
    const r = cs({ source: 1, keys: ["A", "B"], target: 3 });
    const a = r.content.sessionTemplates.find((t) => t.key === "AR");
    expect(a).toMatchObject({ title: "Day A (repeat of week 1)", shortLabel: "A-short repeat", scope: { type: "period", n: 3 } });
    expect(a.items).toEqual([{ name: "Squat", rx: "3×5" }]);
    const b = r.content.sessionTemplates.find((t) => t.key === "BR");
    expect(b.shortLabel).toBe("B repeat");
    expect(r.summary).toBe("Added week 1 2 sessions A, B to week 3 as AR, BR");
    expect(r.lines).toEqual(["Week 3 gains 2 extra sessions: AR, BR (copies of week 1 A, B).", "Nothing else moves."]);
    expect(r.content.periods).toEqual(base().periods);
  });
  it("singular wording for one session; falls back to key for missing titles", () => {
    const r = cs({ source: 2, keys: ["T"], target: 4 });
    const t = r.content.sessionTemplates.find((x) => x.key === "TR");
    expect(t.title).toBe("T (repeat of week 2)");
    expect(t.shortLabel).toBe("T repeat");
    expect(r.summary).toBe("Added week 2 1 session T to week 4 as TR");
    expect(r.lines[0]).toBe("Week 4 gains 1 extra session: TR (copies of week 2 T).");
  });
  it("numbers further copies to avoid key collisions", () => {
    const first = cs({ source: 1, keys: ["A"], target: 3 }).content;
    const second = copySessions(first, { source: 1, keys: ["A"], target: 3, now: NOW });
    const third = copySessions(second.content, { source: 1, keys: ["A"], target: 3, now: NOW });
    expect(second.summary).toMatch(/as AR2$/);
    expect(third.summary).toMatch(/as AR3$/);
    expect(sessionKeysFor(third.content, 3).sort()).toEqual(["A", "AR", "AR2", "AR3", "B"]);
  });
  it("two copies of the same key in one call never collide with each other", () => {
    const c = base();
    c.sessionTemplates.push({ key: "A", title: "dup", scope: { type: "period", n: 1 }, items: [{ name: "Z", rx: "1×1" }] });
    const r = copySessions(c, { source: 1, keys: ["A"], target: 3, now: NOW });
    expect(r.summary).toMatch(/as AR, AR2$/);
  });
  it("drops items with no prescription in the source week", () => {
    const c = base();
    delete c.sessionTemplates[0].items[0].rx[1];
    c.sessionTemplates[0].items.push({ name: "Keep", rx: { 1: "5×1" } }, { name: "Plain", rx: "x" });
    const r = copySessions(c, { source: 1, keys: ["A"], target: 3, now: NOW });
    expect(r.content.sessionTemplates.find((t) => t.key === "AR").items.map((i) => [i.name, i.rx])).toEqual([["Keep", "5×1"], ["Plain", "x"]]);
  });
  it("does not mutate the input", () => {
    const c = base();
    const snap = JSON.stringify(c);
    copySessions(c, { source: 1, keys: ["A"], target: 3, now: NOW });
    expect(JSON.stringify(c)).toBe(snap);
  });
});

describe("pauseSchedule", () => {
  it.each([[0], [-1], [61], [1.5], ["3"], [undefined], [NaN]])("rejects days=%s", (days) => {
    const e = err(() => pauseSchedule(base(), { days, now: NOW }));
    expect(e).toBeInstanceOf(RepeatError);
    expect(e.message).toBe("Pause for between 1 and 60 days.");
  });
  it.each([[1], [60]])("accepts days=%s", (days) => {
    expect(pauseSchedule(base(), { days, now: NOW }).content.periods[1].lengthDays).toBe(7 + days);
  });
  it("extends only the current week and shifts in-season; reports it", () => {
    const r = pauseSchedule(base(), { days: 3, now: NOW });
    expect(r.content.periods.map((p) => p.lengthDays)).toEqual([7, 10, 7, 7]);
    expect(r.content.ongoingPeriod.startDate).toBe("2027-02-04");
    expect(r.summary).toBe("Schedule paused: week 2 extended by 3 days; later weeks and in-season start pushed back");
    expect(r.lines).toEqual([
      "Week 2 now runs 10 days instead of 7 (until 2027-01-20).",
      "Weeks 3–4 start 3 days later; their sessions don't change.",
      "In-season now starts 2027-02-04 (was 2027-02-01).",
    ]);
    expect(pauseSchedule(base(), { days: 1, now: NOW }).summary).toContain("extended by 1 day;");
  });
  it("in the last week there are no later weeks to move", () => {
    const c = base();
    delete c.ongoingPeriod.startDate;
    const r = pauseSchedule(c, { days: 2, now: new Date(2027, 0, 26) });
    expect(r.lines).toEqual(["Week 4 now runs 9 days instead of 7 (until 2027-02-02).", "No later numbered weeks to move."]);
  });
});

describe("skipWeek", () => {
  it.each([[2], [1], [9], [undefined], [3.5]])("rejects week=%s (only upcoming weeks)", (week) => {
    const e = err(() => skipWeek(base(), { week, now: NOW }));
    expect(e).toBeInstanceOf(RepeatError);
    expect(e.message).toBe(`Week ${week} can't be skipped. Only weeks that haven't started yet can be.`);
  });
  it("removes the week, renumbers later ones, pulls in-season forward and reports it", () => {
    const c = base();
    c.sessionTemplates.push({ key: "L", title: "Late", scope: { type: "period", n: 4 }, items: [{ name: "X", rx: "1×1" }] });
    c.sessionTemplates.push({ key: "G", title: "Gone", scope: { type: "period", n: 3 }, items: [{ name: "X", rx: "1×1" }] });
    const r = skipWeek(c, { week: 3, now: NOW });
    expect(r.content.periods.map((p) => [p.n, p.phase])).toEqual([[1, "Build"], [2, "Deload"], [3, "Build"]]);
    expect(r.content.ongoingPeriod.startDate).toBe("2027-01-25");
    expect(sessionKeysFor(r.content, 3).sort()).toEqual(["A", "B", "L"]);
    expect(r.content.sessionTemplates.some((t) => t.key === "G")).toBe(false);
    expect(r.content.sessionTemplates[0].scope.periods).toEqual([1, 2, 3]);
    expect(r.content.sessionTemplates[0].items[0].rx).toEqual({ 1: "3×5", 2: "2×5", 3: "3×2" });
    expect(r.summary).toBe("Week 3 (Build) skipped; later weeks and in-season start pulled forward 7 days");
    expect(r.lines).toEqual([
      "Week 3 (Build) is removed from the plan.",
      "Weeks 4–4 become 3–3, 7 days earlier.",
      "In-season now starts 2027-01-25 (was 2027-02-01).",
    ]);
  });
  it("skipping the last week has no later weeks to move", () => {
    const r = skipWeek(base(), { week: 4, now: NOW });
    expect(r.content.periods.map((p) => p.n)).toEqual([1, 2, 3]);
    expect(r.lines[1]).toBe("No later numbered weeks to move.");
    expect(r.content.sessionTemplates[0].scope.periods).toEqual([1, 2, 3]);
  });
  it("drops a range template left with no weeks and tolerates a missing ongoing start", () => {
    const c = base();
    c.sessionTemplates.push({ key: "Q", title: "Q", scope: { type: "periodRange", periods: [4] }, items: [{ name: "X", rx: { 4: "1×1" } }] });
    delete c.ongoingPeriod.startDate;
    const r = skipWeek(c, { week: 4, now: NOW });
    expect(r.content.sessionTemplates.some((t) => t.key === "Q")).toBe(false);
    expect(r.lines).toHaveLength(2);
  });
  it("keeps ongoing templates and non-object rx, and doesn't mutate input", () => {
    const c = base();
    c.sessionTemplates[1].items[0].rx = "plain";
    const snap = JSON.stringify(c);
    const r = skipWeek(c, { week: 3, now: NOW });
    expect(JSON.stringify(c)).toBe(snap);
    expect(r.content.sessionTemplates.find((t) => t.key === "M1")).toBeTruthy();
    expect(r.content.sessionTemplates[1].items[0].rx).toBe("plain");
  });
});

describe("applyAdjustment dispatch", () => {
  it("routes repeat-week, mapping the wire field `sessions` to keys", () => {
    const r = applyAdjustment(base(), { action: "repeat-week", source: 2, sessions: ["A"] }, NOW);
    expect(r.lines[0]).toBe("New week 3 repeats just A from week 2.");
    expect(applyAdjustment(base(), { action: "repeat-week", source: 2 }, NOW).lines[0]).toBe("New week 3 repeats all of week 2 (A, B, T).");
  });
  it("prefers keys over sessions, and accepts keys directly", () => {
    const r = applyAdjustment(base(), { action: "repeat-week", source: 2, keys: ["B"], sessions: ["A"] }, NOW);
    expect(r.lines[0]).toBe("New week 3 repeats just B from week 2.");
  });
  it("routes copy-sessions", () => {
    const r = applyAdjustment(base(), { action: "copy-sessions", source: 1, sessions: ["A"], target: 3 }, NOW);
    expect(r.summary).toBe("Added week 1 1 session A to week 3 as AR");
  });
  it("routes pause", () => {
    expect(applyAdjustment(base(), { action: "pause", days: 2 }, NOW).summary).toContain("week 2 extended by 2 days");
  });
  it("routes skip-week", () => {
    expect(applyAdjustment(base(), { action: "skip-week", week: 4 }, NOW).summary).toMatch(/^Week 4 \(Build\) skipped/);
  });
  it("rejects unknown or missing actions with the action name", () => {
    expect(err(() => applyAdjustment(base(), { action: "explode" }, NOW)).message).toBe("Unknown action 'explode'.");
    expect(err(() => applyAdjustment(base(), undefined, NOW)).message).toBe("Unknown action 'undefined'.");
    expect(err(() => applyAdjustment(base(), { action: "explode" }, NOW))).toBeInstanceOf(RepeatError);
  });
});
