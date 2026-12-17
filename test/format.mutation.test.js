import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatExportText } from "../functions/_lib/format.js";

// Behavior-pinning tests for the export text (what the user pastes into Claude).
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-17T15:30:00Z"));
});
afterEach(() => vi.useRealTimers());

const session = (over = {}) => ({ date: "2026-10-01", week: 3, key: "A", title: "Heavy", items: [], ...over });

describe("formatExportText header", () => {
  it("starts with the export date and shows dashes when there are no e1RMs", () => {
    expect(formatExportText([], [])).toBe(
      ["SKI STRENGTH LOG — exported 2026-12-17", "Current e1RM: squat — lb · deadlift — lb", "", "SESSIONS"].join("\n"),
    );
  });
});

describe("current e1RM", () => {
  const sq = (date, e1rm) => ({ date, v: { squat: { load: 100, reps: 5, e1rm } } });

  it("uses the most recent test regardless of input order", () => {
    for (const tests of [[sq("2026-01-01", 200), sq("2026-06-01", 250)], [sq("2026-06-01", 250), sq("2026-01-01", 200)]]) {
      expect(formatExportText([], tests)).toContain("Current e1RM: squat 250 lb · deadlift — lb");
    }
  });

  it("skips tests that don't include the lift and reports deadlift independently", () => {
    const tests = [
      { date: "2026-01-01", v: { squat: { load: 1, reps: 1, e1rm: 111 }, deadlift: { load: 1, reps: 1, e1rm: 300 } } },
      { date: "2026-09-01", v: { bw: 200 } },
    ];
    expect(formatExportText([], tests)).toContain("Current e1RM: squat 111 lb · deadlift 300 lb");
  });

  it("falls back to a dash when the newest value has no e1rm", () => {
    const tests = [{ date: "2026-01-01", v: { squat: 225 } }];
    expect(formatExportText([], tests)).toContain("Current e1RM: squat — lb");
  });
});

describe("TESTS section", () => {
  it("is omitted with no tests and lists tests oldest first when present", () => {
    expect(formatExportText([], [])).not.toContain("TESTS\n");
    const tests = [
      { date: "2026-09-01", v: { bw: 200 } },
      { date: "2026-01-01", v: { bw: 190 } },
      { date: "2026-05-01", v: { bw: 195 } },
    ];
    const lines = formatExportText([], tests).split("\n");
    const i = lines.indexOf("TESTS");
    expect(i).toBeGreaterThan(0);
    expect(lines[i - 1]).toBe("");
    expect(lines.slice(i + 1, i + 4)).toEqual(["2026-01-01: Body weight 190 lb", "2026-05-01: Body weight 195 lb", "2026-09-01: Body weight 200 lb"]);
  });

  it("labels every default field with its unit, joined by '; ' in definition order", () => {
    const v = {
      aet: 140, bw: 200, bench: 50, broad: 90, cphL: 30, cphR: 31, deadlift: 5, hopL: 60, hopR: 61, k2wL: 10, k2wR: 11,
      lathops: 25, pullup: 8, rfess: 40, row: 70, sideL: 40, sideR: 41, squat: 1, stanceL: 20, stanceR: 21, tib: 30, wallsit: 60,
    };
    const out = formatExportText([], [{ date: "2026-01-01", v }]).split("\n");
    expect(out.find((l) => l.startsWith("2026-01-01:"))).toBe(
      "2026-01-01: Back squat 1 lb × reps; Deadlift 5 lb × reps; RFESS 8RM 40 lb/DB; DB bench 8RM 50 lb/DB; Single-arm row 8RM 70 lb; " +
        "Pull-up max 8 reps; Broad jump 90 in; SL hop L 60 in; SL hop R 61 in; Lateral hops 25 /30 s; Wall sit 90° 60 s; " +
        "Knee-to-wall L 10 cm; Knee-to-wall R 11 cm; SL stance L 20 s; SL stance R 21 s; Copenhagen L 30 s; Copenhagen R 31 s; " +
        "Side plank L 40 s; Side plank R 41 s; Tib raises 30 reps; AeT heart rate 140 bpm; Body weight 200 lb",
    );
  });

  it("renders load×reps → e1rm for lift objects with no unit suffix", () => {
    const tests = [{ date: "2026-01-01", v: { squat: { load: 225, reps: 5, e1rm: 262 } } }];
    expect(formatExportText([], tests)).toContain("\n2026-01-01: Back squat 225×5 → 262\n");
  });

  it("uses the program's own testDefinitions when given, and ignores keys they don't define", () => {
    const defs = [{ key: "vert", label: "Vertical", unit: "cm" }];
    const tests = [{ date: "2026-01-01", v: { vert: 55, bw: 200 } }];
    const text = formatExportText([], tests, defs);
    expect(text).toContain("\n2026-01-01: Vertical 55 cm\n");
    expect(text).not.toContain("Body weight");
  });

  it("treats a 0 value as present", () => {
    const tests = [{ date: "2026-01-01", v: { pullup: 0 } }];
    expect(formatExportText([], tests)).toContain("2026-01-01: Pull-up max 0 reps");
  });
});

describe("session headings", () => {
  const head = (s) => formatExportText([s], []).split("\n").find((l) => l.startsWith("## "));

  it("shows week number, key and title", () => {
    expect(head(session())).toBe("## 2026-10-01 · Week 3 A · Heavy");
  });
  it("labels the in-season week", () => {
    expect(head(session({ week: "S", key: "M1", title: "Maint" }))).toBe("## 2026-10-01 · In-season M1 · Maint");
  });
  it("appends body weight, soreness, or both", () => {
    expect(head(session({ bw: "205" }))).toBe("## 2026-10-01 · Week 3 A · Heavy · BW 205");
    expect(head(session({ sore: 4 }))).toBe("## 2026-10-01 · Week 3 A · Heavy · soreness 4/5");
    expect(head(session({ bw: "205", sore: 2 }))).toBe("## 2026-10-01 · Week 3 A · Heavy · BW 205 · soreness 2/5");
  });
  it("shows a soreness of 0 but omits a missing or null one and an empty bw", () => {
    expect(head(session({ sore: 0 }))).toBe("## 2026-10-01 · Week 3 A · Heavy · soreness 0/5");
    expect(head(session({ sore: null, bw: "" }))).toBe("## 2026-10-01 · Week 3 A · Heavy");
  });
  it("separates sessions with a blank line and lists them in the order given", () => {
    const text = formatExportText([session({ date: "2026-10-02", title: "Two" }), session({ date: "2026-10-01", title: "One" })], []);
    expect(text.endsWith("SESSIONS\n\n## 2026-10-02 · Week 3 A · Two\n\n## 2026-10-01 · Week 3 A · One")).toBe(true);
  });
});

describe("session items", () => {
  const body = (s) => formatExportText([s], []).split("\n").slice(-0 || undefined).filter((l) => l.startsWith("- ") || l.startsWith("Notes:"));
  const item = (over) => ({ name: "Squat", rx: "3x5", target: null, u: "", note: "", sets: [], ...over });

  it("formats load×reps@rpe per set, comma separated", () => {
    const it = item({ sets: [{ load: "135", reps: "5", rpe: "6" }, { load: "145", reps: "5", rpe: "7" }] });
    expect(body(session({ items: [it] }))).toEqual(["- Squat [3x5]: 135×5@6, 145×5@7"]);
  });
  it("appends the rep unit to reps only", () => {
    const it = item({ name: "Plank", rx: "3x30s", u: "s", sets: [{ load: "", reps: "30", rpe: "" }, { load: "10", reps: "20", rpe: "" }] });
    expect(body(session({ items: [it] }))).toEqual(["- Plank [3x30s]: 30s, 10×20s"]);
  });
  it("handles a set with only a load, or only an rpe", () => {
    const it = item({ sets: [{ load: "100", reps: "", rpe: "" }, { load: "", reps: "", rpe: "8" }] });
    expect(body(session({ items: [it] }))).toEqual(["- Squat [3x5]: 100, @8"]);
  });
  it("includes the target in the bracket when there is one", () => {
    const it = item({ target: "RPE 7", sets: [{ load: "1", reps: "1", rpe: "" }] });
    expect(body(session({ items: [it] }))).toEqual(["- Squat [3x5, target RPE 7]: 1×1"]);
  });
  it("says 'done' for a note-only item and appends the note after an em dash", () => {
    expect(body(session({ items: [item({ note: "knee tweaky" })] }))).toEqual(["- Squat [3x5]: done — knee tweaky"]);
    const it = item({ note: "fast", sets: [{ load: "1", reps: "2", rpe: "" }] });
    expect(body(session({ items: [it] }))).toEqual(["- Squat [3x5]: 1×2 — fast"]);
  });
  it("skips items with no sets and no note", () => {
    expect(body(session({ items: [item()] }))).toEqual([]);
  });
  it("appends session notes after the items, and none when absent", () => {
    const s = session({ notes: "tired", items: [item({ sets: [{ load: "1", reps: "1", rpe: "" }] })] });
    const lines = formatExportText([s], []).split("\n");
    expect(lines.slice(-2)).toEqual(["- Squat [3x5]: 1×1", "Notes: tired"]);
    expect(formatExportText([session({ notes: "" })], [])).not.toContain("Notes:");
  });
  it("tolerates a session with no items array", () => {
    const { items, ...s } = session();
    expect(formatExportText([s], []).split("\n").pop()).toBe("## 2026-10-01 · Week 3 A · Heavy");
  });
});
