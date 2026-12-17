// Behavior tests for transformLegacyProgram (used by app.js's static-program
// fallback and scripts/transform-program.mjs). Uses a small hand-built legacy
// program so each conversion rule is asserted precisely.
import { describe, expect, it } from "vitest";
import { transformLegacyProgram } from "../public/legacyProgramAdapter.js";
import { currentPeriod, getSession, sessionKeysFor } from "../public/programEngine.js";
import legacyFixture from "./fixtures/legacy.json";
import contentFixture from "./fixtures/content.json";

function legacy() {
  return {
    season: {
      start: "2026-09-28",
      inSeasonStart: "2026-12-14",
      weeks: [
        { n: 1, phase: "Test" },
        { n: 2, phase: "Build", deload: false },
        { n: 3, phase: "Deload", deload: true },
      ],
    },
    maxes: { squat: 240, deadlift: null },
    videos: { hpc: "https://x/1" },
    meCircuit: "circuit text",
    warmup: {
      act: { A: "act A", B: "act B", C: "act C" },
      erg: [["5 min", "easy", "RPE 3"], ["2 min", "hard", "RPE 7"]],
      mobility: "mobility text",
    },
    singles: [
      { week: 1, key: "A", type: "A", title: "Test A", test: true, items: [["Squat", "3×5 @ 80%", { lift: "squat" }], ["Plank", "2 min"]] },
      { week: 1, key: "B", type: "B", title: "Test B", noWarmup: true, items: [["Row", "3×8"]] },
      { week: "S", key: "M1", type: "A", title: "In-season M1", me: true, items: [["Circuit", "3 rounds", { circuit: true }]] },
      { week: "S", key: "C", type: "C", title: "In-season C", items: [["Ski", "10 min"]] },
    ],
    blocks: [
      {
        weeks: [2, 3],
        sessions: {
          A: { title: "Heavy", items: [["Deadlift", ["3×5", "4×3"], { lift: "deadlift" }], ["Skipped", ["—", "2×2"]], ["Short", ["1×1"]], ["Fixed", "3×10"]] },
          B: { title: "Single leg", me: true, items: [["Split", ["2×8", "2×10"]]] },
          C: { title: "Ski", items: [["Skate", ["5 min", "6 min"]]] },
        },
      },
    ],
  };
}

describe("top-level shape", () => {
  const out = transformLegacyProgram(legacy(), "My Program");
  it("carries identifying fields", () => {
    expect(out.displayName).toBe("My Program");
    expect(out.units).toBe("lb");
    expect(out.startDate).toBe("2026-09-28");
    expect(out.ongoingPeriod).toEqual({ phase: "In-season", startDate: "2026-12-14" });
  });
  it("copies maxes, videos and circuit (not aliasing the input)", () => {
    const P = legacy();
    const o = transformLegacyProgram(P, "x");
    expect(o.seedMaxes).toEqual({ squat: 240, deadlift: null });
    expect(o.seedMaxes).not.toBe(P.maxes);
    expect(o.videos).toEqual({ hpc: "https://x/1" });
    expect(o.videos).not.toBe(P.videos);
    expect(o.activation).toEqual({ A: "act A", B: "act B", C: "act C" });
    expect(o.activation).not.toBe(P.warmup.act);
    expect(o.circuits).toEqual({ meCircuit: "circuit text" });
  });
  it("converts weeks into 7-day periods with a boolean deload", () => {
    expect(out.periods).toEqual([
      { n: 1, phase: "Test", lengthDays: 7, deload: false },
      { n: 2, phase: "Build", lengthDays: 7, deload: false },
      { n: 3, phase: "Deload", lengthDays: 7, deload: true },
    ]);
  });
  it("emits the full test definition list with kinds", () => {
    expect(out.testDefinitions).toHaveLength(22);
    expect(out.testDefinitions[0]).toEqual({ key: "squat", label: "Back squat", unit: "lb × reps", kind: "load-reps-e1rm" });
    expect(out.testDefinitions[1]).toEqual({ key: "deadlift", label: "Deadlift", unit: "lb × reps", kind: "load-reps-e1rm" });
    expect(out.testDefinitions[2]).toEqual({ key: "rfess", label: "RFESS 8RM", unit: "lb/DB", kind: "max-load" });
    expect(out.testDefinitions[5]).toEqual({ key: "pullup", label: "Pull-up max", unit: "reps", kind: "max-value" });
    expect(out.testDefinitions[21]).toEqual({ key: "bw", label: "Body weight", unit: "lb", kind: "max-value" });
    expect(out.testDefinitions.map((t) => t.key)).toEqual([
      "squat", "deadlift", "rfess", "bench", "row", "pullup", "broad", "hopL", "hopR", "lathops", "wallsit",
      "k2wL", "k2wR", "stanceL", "stanceR", "cphL", "cphR", "sideL", "sideR", "tib", "aet", "bw",
    ]);
    const kinds = Object.fromEntries(out.testDefinitions.map((t) => [t.key, t.kind]));
    expect(kinds.bench).toBe("max-load");
    expect(kinds.row).toBe("max-load");
    expect(kinds.broad).toBe("max-value");
    for (const t of out.testDefinitions) {
      expect(t.label).toBeTruthy();
      expect(t.unit).toBeTruthy();
    }
  });
  it("builds one warm-up template per activation group", () => {
    expect(out.warmupTemplates.map((w) => w.key)).toEqual(["ergA", "ergB", "ergC"]);
    expect(out.warmupTemplates.map((w) => w.ergName)).toEqual(["Assault bike", "SkiErg", "Assault bike"]);
    expect(out.warmupTemplates.map((w) => w.activationGroup)).toEqual(["A", "B", "C"]);
    for (const w of out.warmupTemplates) {
      expect(w.erg).toEqual([["5 min", "easy", "RPE 3"], ["2 min", "hard", "RPE 7"]]);
      expect(w.mobility).toBe("mobility text");
    }
  });
  it("erg rows are copies, not shared references", () => {
    const P = legacy();
    const o = transformLegacyProgram(P, "x");
    expect(o.warmupTemplates[0].erg[0]).not.toBe(P.warmup.erg[0]);
    expect(o.warmupTemplates[0].erg).not.toBe(o.warmupTemplates[1].erg);
  });
});

describe("single sessions", () => {
  const out = transformLegacyProgram(legacy(), "x");
  const find = (key, scopeType) => out.sessionTemplates.find((t) => t.key === key && (!scopeType || t.scope.type === scopeType));
  it("week singles have a single-period scope", () => {
    expect(find("A", "period")).toMatchObject({
      key: "A", title: "Test A", shortLabel: "A · Heavy", scope: { type: "period", n: 1 },
      warmupTemplate: "ergA", noWarmupSpikes: false, isTest: true,
      testDayNote: "Test day: add a second block of 3 spikes and one extra ramp set.",
    });
    expect(find("A", "period").items).toEqual([
      { name: "Squat", rx: "3×5 @ 80%", options: { lift: "squat" } },
      { name: "Plank", rx: "2 min", options: {} },
    ]);
  });
  it("noWarmup singles have a null warm-up template; non-test has null note and isTest false", () => {
    const b = out.sessionTemplates[1];
    expect(b.key).toBe("B");
    expect(b.warmupTemplate).toBeNull();
    expect(b.testDayNote).toBeNull();
    expect(b.isTest).toBe(false);
    expect(b.shortLabel).toBe("B · Single-leg");
  });
  it("'S' singles are ongoing; ME and type C suppress warm-up spikes", () => {
    const m1 = find("M1");
    expect(m1.scope).toEqual({ type: "ongoing" });
    expect(m1.noWarmupSpikes).toBe(true);
    expect(m1.shortLabel).toBe("M1 Strength");
    expect(m1.warmupTemplate).toBe("ergA");
    expect(m1.isTest).toBe(false);
    const c = out.sessionTemplates.find((t) => t.key === "C" && t.scope.type === "ongoing");
    expect(c.noWarmupSpikes).toBe(true);
    expect(c.warmupTemplate).toBe("ergC");
    expect(c.shortLabel).toBe("C · Ski-specific");
  });
  it("circuit option is renamed to the shared circuit key; other options untouched", () => {
    expect(find("M1").items[0]).toEqual({ name: "Circuit", rx: "3 rounds", options: { circuit: "meCircuit" } });
  });
  it("single-ongoing items keep a string rx", () => {
    expect(find("C", "ongoing").items[0].rx).toBe("10 min");
  });
  it("an ongoing single with an array rx has no periods to key by, so rx is an empty map", () => {
    const P = legacy();
    P.singles = [{ week: "S", key: "M1", type: "A", title: "t", items: [["x", ["a", "b"]]] }];
    const o = transformLegacyProgram(P, "x");
    expect(o.sessionTemplates[0].items[0].rx).toStrictEqual({});
  });
  it("a week-numbered single with an array rx keys it by that week", () => {
    const P = legacy();
    P.singles = [{ week: 2, key: "A", type: "A", title: "t", items: [["x", ["a", "b"]]] }];
    const o = transformLegacyProgram(P, "x");
    expect(o.sessionTemplates[0].items[0].rx).toStrictEqual({ 2: "a" });
  });
  it("falls back to the key as shortLabel when unknown, and maps type B to ergB", () => {
    const P = legacy();
    P.singles = [{ week: 2, key: "Z9", type: "B", title: "Odd", items: [["x", "1"]] }];
    const o = transformLegacyProgram(P, "x");
    expect(o.sessionTemplates[0].shortLabel).toBe("Z9");
    expect(o.sessionTemplates[0].warmupTemplate).toBe("ergB");
  });
  it("singles of an unrecognised type default to ergA", () => {
    const P = legacy();
    P.singles = [{ week: 2, key: "Q", type: "D1", title: "t", items: [] }];
    expect(transformLegacyProgram(P, "x").sessionTemplates[0].warmupTemplate).toBe("ergA");
  });
});

describe("block sessions", () => {
  const out = transformLegacyProgram(legacy(), "x");
  const blockSessions = out.sessionTemplates.slice(4);
  it("emit one template per block session with a periodRange scope", () => {
    expect(blockSessions.map((t) => t.key)).toEqual(["A", "B", "C"]);
    for (const t of blockSessions) expect(t.scope).toEqual({ type: "periodRange", periods: [2, 3] });
  });
  it("a one-week block uses a period scope", () => {
    const P = legacy();
    P.blocks = [{ weeks: [2], sessions: { A: { title: "t", items: [["x", ["1×1"]]] } } }];
    P.singles = [];
    const o = transformLegacyProgram(P, "x");
    expect(o.sessionTemplates[0].scope).toEqual({ type: "period", n: 2 });
    expect(o.sessionTemplates[0].items[0].rx).toEqual({ 2: "1×1" });
  });
  it("sets titles, labels, warm-up templates, flags", () => {
    const [a, b, c] = blockSessions;
    expect(a).toMatchObject({ title: "Heavy", shortLabel: "A · Heavy", warmupTemplate: "ergA", noWarmupSpikes: false, testDayNote: null, isTest: false });
    expect(b).toMatchObject({ title: "Single leg", shortLabel: "B · Single-leg", warmupTemplate: "ergB", noWarmupSpikes: true });
    expect(c).toMatchObject({ title: "Ski", shortLabel: "C · Ski-specific", warmupTemplate: "ergC", noWarmupSpikes: true });
  });
  it("array rx becomes a per-period map, dropping em-dash and missing entries", () => {
    const [a] = blockSessions;
    expect(a.items[0].rx).toEqual({ 2: "3×5", 3: "4×3" });
    expect(a.items[1].rx).toEqual({ 3: "2×2" });
    expect(a.items[2].rx).toStrictEqual({ 2: "1×1" });
    expect(Object.keys(a.items[2].rx)).toEqual(["2"]);
    expect(a.items[3].rx).toBe("3×10");
  });
  it("preserves options and item order", () => {
    const [a] = blockSessions;
    expect(a.items.map((i) => i.name)).toEqual(["Deadlift", "Skipped", "Short", "Fixed"]);
    expect(a.items[0].options).toEqual({ lift: "deadlift" });
    expect(a.items[1].options).toEqual({});
  });
  it("block session keys of other names (D1, PR, MD) get their labels", () => {
    const P = legacy();
    P.singles = [];
    P.blocks = [{ weeks: [1], sessions: { D1: { title: "d", items: [] }, PR: { title: "p", items: [] }, MD: { title: "m", items: [] }, D2: { title: "", items: [] }, D3: { title: "", items: [] }, M2: { title: "", items: [] } } }];
    const o = transformLegacyProgram(P, "x");
    expect(o.sessionTemplates.map((t) => t.shortLabel)).toEqual(["Day 1", "Primer", "Micro-dose", "Day 2", "Day 3", "M2 Endurance"]);
    expect(o.sessionTemplates.every((t) => t.warmupTemplate === "ergA")).toBe(true);
  });
});

describe("end-to-end with the engine", () => {
  const out = transformLegacyProgram(legacy(), "x");
  it("period resolution and keys", () => {
    expect(currentPeriod(out, new Date(2026, 8, 28))).toBe(1);
    expect(currentPeriod(out, new Date(2026, 9, 10))).toBe(2);
    expect(currentPeriod(out, new Date(2026, 9, 30))).toBe("ongoing");
    expect(sessionKeysFor(out, 1)).toEqual(["A", "B"]);
    expect(sessionKeysFor(out, 2)).toEqual(["A", "B", "C"]);
    expect(sessionKeysFor(out, "ongoing")).toEqual(["M1", "C"]);
  });
  it("sessions render per-period prescriptions", () => {
    expect(getSession(out, 2, "A").items.map((i) => [i.name, i.rx])).toEqual([["Deadlift", "3×5"], ["Short", "1×1"], ["Fixed", "3×10"]]);
    expect(getSession(out, 3, "A").items.map((i) => [i.name, i.rx])).toEqual([["Deadlift", "4×3"], ["Skipped", "2×2"], ["Fixed", "3×10"]]);
    expect(getSession(out, 3, "A").noWarmupSpikes).toBe(true); // deload week
  });
});

describe("real legacy fixture", () => {
  const out = transformLegacyProgram(legacyFixture, "Fixture");
  it("reproduces the frozen content fixture for the structural fields", () => {
    expect(out.periods).toEqual(contentFixture.periods);
    expect(out.sessionTemplates).toEqual(contentFixture.sessionTemplates);
    expect(out.warmupTemplates).toEqual(contentFixture.warmupTemplates);
    expect(out.testDefinitions).toEqual(contentFixture.testDefinitions);
    expect(out.seedMaxes).toEqual(contentFixture.seedMaxes);
    expect(out.circuits).toEqual(contentFixture.circuits);
    expect(out.activation).toEqual(contentFixture.activation);
    expect(out.videos).toEqual(contentFixture.videos);
  });
});
