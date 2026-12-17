// Mutation-hardening tests for programValidator.js. These assert the exact
// error list for each rule (not just "invalid"), so a weakened condition,
// threshold or message path is caught.
import { afterEach, describe, expect, it, vi } from "vitest";
import { validateProgram } from "../functions/_lib/programValidator.js";

function base() {
  return {
    startDate: "2027-01-04",
    periods: [{ n: 1, phase: "Intro", lengthDays: 7 }],
    sessionTemplates: [{ key: "A", scope: { type: "period", n: 1 }, items: [{ name: "Squat", rx: "3x5" }] }],
  };
}
// Full-featured program so reference checks can pass.
function rich() {
  const p = base();
  p.testDefinitions = [{ key: "squat", label: "Squat", unit: "lb", kind: "max-load" }];
  p.videos = { v1: "https://example.com/a" };
  p.circuits = { c1: "circuit text" };
  p.activation = { g: "activate" };
  p.warmupTemplates = [{ key: "w1", ergName: "Bike", erg: [["5", "easy", "3"]], mobility: "m", activationGroup: "g" }];
  return p;
}
const errsOf = (p) => validateProgram(p).errors;
const withItem = (item, scope) => {
  const p = rich();
  if (scope) p.sessionTemplates[0].scope = scope;
  p.sessionTemplates[0].items = [item];
  return p;
};
const withOpts = (options, extra = {}) => withItem({ name: "X", rx: "1", options, ...extra });
const withSession = (s) => {
  const p = rich();
  Object.assign(p.sessionTemplates[0], s);
  return p;
};
const S = "sessionTemplates[A]";

afterEach(() => vi.useRealTimers());

describe("valid baselines", () => {
  it("base and rich are valid with no errors and an array of warnings", () => {
    const r = validateProgram(rich());
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
    expect(Array.isArray(r.warnings)).toBe(true);
  });
  it("invalid result carries valid:false", () => {
    const p = base();
    p.units = "stone";
    const r = validateProgram(p);
    expect(r.valid).toBe(false);
    expect(r.errors).toEqual(["units: must be 'lb' or 'kg'"]);
  });
});

describe("top-level shape", () => {
  it("rejects non-serializable content", () => {
    const a = {};
    a.self = a;
    expect(validateProgram(a)).toEqual({ valid: false, errors: ["content is not serializable to JSON"] });
  });
  it("size cap: at the limit ok, over it rejected with exact message", () => {
    const mk = (len) => {
      const p = base();
      p.sessionTemplates[0].items[0].rx = "1";
      p.pad = "x".repeat(len);
      return p;
    };
    const small = JSON.stringify(mk(0)).length;
    const exactly = mk(200_000 - small);
    expect(JSON.stringify(exactly).length).toBe(200_000);
    expect(validateProgram(exactly).valid).toBe(true);
    const over = mk(200_001 - small);
    expect(validateProgram(over)).toEqual({
      valid: false,
      errors: ["content is too large (200001 bytes, max 200000)"],
    });
  });
  it("rejects non-objects", () => {
    for (const v of [null, [], "str", 5]) {
      expect(validateProgram(v)).toEqual({ valid: false, errors: ["content must be a JSON object"] });
    }
  });
  it("reports each missing required field", () => {
    expect(errsOf({})).toEqual([
      "(root): missing required field 'startDate'",
      "(root): missing required field 'periods'",
      "(root): missing required field 'sessionTemplates'",
      "periods: must be a non-empty array",
      "sessionTemplates: must be a non-empty array",
    ]);
  });
  it("units accepts lb and kg only", () => {
    for (const u of ["lb", "kg"]) {
      const p = base();
      p.units = u;
      expect(errsOf(p)).toEqual([]);
    }
    const p = base();
    p.units = "";
    expect(errsOf(p)).toEqual(["units: must be 'lb' or 'kg'"]);
  });
  it("startDate format", () => {
    for (const d of ["2027-1-04", "27-01-04", "2027-01-04x", "x2027-01-04", "20270104", 5]) {
      const p = base();
      p.startDate = d;
      expect(errsOf(p)).toContain("startDate: must be an ISO date (YYYY-MM-DD)");
    }
  });
  it("displayName validated as single-line string up to 200", () => {
    const p = base();
    p.displayName = "x".repeat(200);
    expect(errsOf(p)).toEqual([]);
    p.displayName = "x".repeat(201);
    expect(errsOf(p)).toEqual(["displayName: exceeds max length of 200"]);
    p.displayName = "a\nb";
    expect(errsOf(p)).toEqual(["displayName: must not contain newlines"]);
    p.displayName = 3;
    expect(errsOf(p)).toEqual(["displayName: must be a string"]);
    p.displayName = "";
    expect(errsOf(p)).toEqual(["displayName: must not be empty"]);
  });
  it("optional collections must have the right type", () => {
    const cases = [
      ["testDefinitions", {}, "testDefinitions: must be an array"],
      ["warmupTemplates", {}, "warmupTemplates: must be an array"],
      ["videos", [], "videos: must be an object"],
      ["videos", null, "videos: must be an object"],
      ["videos", "s", "videos: must be an object"],
      ["circuits", [], "circuits: must be an object"],
      ["circuits", null, "circuits: must be an object"],
      ["activation", [], "activation: must be an object"],
      ["activation", null, "activation: must be an object"],
    ];
    for (const [k, v, msg] of cases) {
      const p = base();
      p[k] = v;
      expect(errsOf(p)).toEqual([msg]);
    }
  });
  it("periods/sessionTemplates must be non-empty arrays", () => {
    let p = base();
    p.periods = [];
    expect(errsOf(p)).toEqual(["periods: must be a non-empty array"]);
    p = base();
    p.periods = {};
    expect(errsOf(p)).toEqual(["periods: must be a non-empty array"]);
    p = base();
    p.sessionTemplates = [];
    expect(errsOf(p)).toEqual(["sessionTemplates: must be a non-empty array"]);
    p = base();
    p.sessionTemplates = {};
    expect(errsOf(p)).toEqual(["sessionTemplates: must be a non-empty array"]);
  });
  it("shape errors bail before deep checks", () => {
    const p = base();
    p.testDefinitions = {};
    p.periods = [{ n: "bad" }];
    expect(errsOf(p)).toEqual(["testDefinitions: must be an array"]);
  });
});

describe("startDate warning window (fake clock)", () => {
  const warnFor = (offsetDays) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 5, 15, 0, 0, 0));
    const p = base();
    const d = new Date(2027, 5, 15 + offsetDays);
    p.startDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return { date: p.startDate, r: validateProgram(p) };
  };
  it("21 days either side is not unusual; 22 is", () => {
    expect(warnFor(21).r.warnings).toEqual([]);
    expect(warnFor(-21).r.warnings).toEqual([]);
    expect(warnFor(22).r.warnings).toHaveLength(1);
    expect(warnFor(-22).r.warnings).toHaveLength(1);
  });
  it("message names the date, the day count and the direction", () => {
    const f = warnFor(30);
    expect(f.r.warnings).toEqual([
      `startDate (${f.date}) is 30 days in the future from today -- double check this matches when training actually starts`,
    ]);
    const pst = warnFor(-40);
    expect(pst.r.warnings).toEqual([
      `startDate (${pst.date}) is 40 days in the past from today -- double check this matches when training actually starts`,
    ]);
  });
  it("a bad-format startDate does not also produce a warning", () => {
    const p = base();
    p.startDate = "nope";
    expect(validateProgram(p).errors).toEqual(["startDate: must be an ISO date (YYYY-MM-DD)"]);
  });
});

describe("periods", () => {
  it("non-object period", () => {
    const p = base();
    p.periods = [null];
    expect(errsOf(p)).toEqual([
      "periods[0]: must be an object",
      "periods: numbers must be 1..1 with no gaps, got []",
    ]);
    p.periods = ["x"];
    expect(errsOf(p)[0]).toBe("periods[0]: must be an object");
  });
  it("n must be a positive integer", () => {
    for (const n of [0, -1, 1.5, "1", undefined]) {
      const p = base();
      p.periods = [{ n, lengthDays: 7 }];
      expect(errsOf(p)).toEqual([
        "periods[0]: n must be a positive integer",
        "periods: numbers must be 1..1 with no gaps, got []",
      ]);
    }
  });
  it("lengthDays must be a positive integer", () => {
    for (const l of [0, -3, 2.5, "7", undefined]) {
      const p = base();
      p.periods = [{ n: 1, lengthDays: l }];
      expect(errsOf(p)).toEqual(["periods[0]: lengthDays must be a positive integer"]);
    }
    const p = base();
    p.periods = [{ n: 1, lengthDays: 1 }];
    expect(errsOf(p)).toEqual([]);
  });
  it("deload must be boolean when present", () => {
    const p = base();
    p.periods[0].deload = "yes";
    expect(errsOf(p)).toEqual(["periods[0]: deload must be a boolean"]);
    p.periods[0].deload = true;
    expect(errsOf(p)).toEqual([]);
    p.periods[0].deload = false;
    expect(errsOf(p)).toEqual([]);
  });
  it("phase is optional text allowing newlines, max 200", () => {
    const p = base();
    p.periods[0].phase = "";
    expect(errsOf(p)).toEqual([]);
    p.periods[0].phase = "a\nb";
    expect(errsOf(p)).toEqual([]);
    p.periods[0].phase = "x".repeat(201);
    expect(errsOf(p)).toEqual(["periods[0].phase: exceeds max length of 200"]);
    p.periods[0].phase = "a\x01b";
    expect(errsOf(p)).toEqual(["periods[0].phase: contains disallowed control characters"]);
  });
  it("numbers must be 1..N without gaps or duplicates", () => {
    const p = base();
    p.periods = [{ n: 1, lengthDays: 7 }, { n: 3, lengthDays: 7 }];
    expect(errsOf(p)).toEqual(["periods: numbers must be 1..2 with no gaps, got [1,3]"]);
    p.periods = [{ n: 2, lengthDays: 7 }, { n: 1, lengthDays: 7 }];
    expect(errsOf(p)).toEqual([]);
    p.periods = [{ n: 1, lengthDays: 7 }, { n: 1, lengthDays: 7 }];
    expect(errsOf(p)).toEqual(["periods: numbers must be 1..2 with no gaps, got [1]"]);
    p.periods = [{ n: 11, lengthDays: 7 }, { n: 2, lengthDays: 7 }];
    expect(errsOf(p)).toEqual(["periods: numbers must be 1..2 with no gaps, got [2,11]"]);
  });
  it("ongoingPeriod", () => {
    const p = base();
    p.ongoingPeriod = { phase: "In", startDate: "2027-02-01" };
    expect(errsOf(p)).toEqual([]);
    p.ongoingPeriod = "x";
    expect(errsOf(p)).toEqual(["ongoingPeriod: must be an object"]);
    p.ongoingPeriod = null;
    expect(errsOf(p)).toEqual(["ongoingPeriod: must be an object"]);
    p.ongoingPeriod = { phase: "In" };
    expect(errsOf(p)).toEqual(["ongoingPeriod.startDate: must be an ISO date"]);
    p.ongoingPeriod = { startDate: "2027-2-1" };
    expect(errsOf(p)).toEqual(["ongoingPeriod.startDate: must be an ISO date"]);
    p.ongoingPeriod = { startDate: "2027-02-01x" };
    expect(errsOf(p)).toEqual(["ongoingPeriod.startDate: must be an ISO date"]);
    p.ongoingPeriod = { startDate: "2027-02-01", phase: "x".repeat(201) };
    expect(errsOf(p)).toEqual(["ongoingPeriod.phase: exceeds max length of 200"]);
    p.ongoingPeriod = { startDate: "2027-02-01", phase: "a\nb" };
    expect(errsOf(p)).toEqual([]);
  });
});

describe("testDefinitions", () => {
  const td = (t) => {
    const p = base();
    p.testDefinitions = [t];
    return p;
  };
  it("accepts every kind", () => {
    for (const kind of ["load-reps-e1rm", "max-load", "max-value"]) {
      expect(errsOf(td({ key: "k", kind }))).toEqual([]);
    }
  });
  it("rejects bad kinds", () => {
    expect(errsOf(td({ key: "k", kind: "other" }))).toEqual([
      "testDefinitions[0]: kind must be one of load-reps-e1rm, max-load, max-value",
    ]);
    expect(errsOf(td({ key: "k" }))).toHaveLength(1);
  });
  it("non-object entry", () => {
    expect(errsOf(td(null))).toEqual(["testDefinitions[0]: must be an object"]);
    expect(errsOf(td("s"))).toEqual(["testDefinitions[0]: must be an object"]);
  });
  it("key identifier rules", () => {
    const msg = "testDefinitions[0].key: must be a short identifier -- letters, numbers, underscore, starting with a letter (max 50 chars)";
    for (const k of ["", "1a", "_a", "a-b", "a b", "a.b", "a".repeat(51), 5, undefined, "ab\n"]) {
      expect(errsOf(td({ key: k, kind: "max-load" }))).toEqual([msg]);
    }
    for (const k of ["a", "A1_b", "a".repeat(50)]) expect(errsOf(td({ key: k, kind: "max-load" }))).toEqual([]);
  });
  it("label and unit are optional with length caps", () => {
    expect(errsOf(td({ key: "k", kind: "max-load", label: "", unit: "" }))).toEqual([]);
    expect(errsOf(td({ key: "k", kind: "max-load", label: "x".repeat(200), unit: "x".repeat(20) }))).toEqual([]);
    expect(errsOf(td({ key: "k", kind: "max-load", label: "x".repeat(201) }))).toEqual([
      "testDefinitions[0].label: exceeds max length of 200",
    ]);
    expect(errsOf(td({ key: "k", kind: "max-load", unit: "x".repeat(21) }))).toEqual([
      "testDefinitions[0].unit: exceeds max length of 20",
    ]);
    expect(errsOf(td({ key: "k", kind: "max-load", label: "a\nb" }))).toEqual([
      "testDefinitions[0].label: must not contain newlines",
    ]);
  });
});

describe("videos, circuits, activation", () => {
  it("video URL scheme allowlist", () => {
    for (const ok of ["http://a.com/x", "https://a.com/x"]) {
      const p = base();
      p.videos = { v: ok };
      expect(errsOf(p)).toEqual([]);
    }
    for (const bad of ["javascript:alert(1)", "ftp://a.com", "data:text/html,hi", "not a url", "//a.com"]) {
      const p = base();
      p.videos = { v: bad };
      expect(errsOf(p)).toEqual(["videos.v: must be an http:// or https:// URL"]);
    }
  });
  it("video value type and length", () => {
    const p = base();
    p.videos = { v: 5 };
    expect(errsOf(p)).toEqual(["videos.v: must be a string"]);
    p.videos = { v: "" };
    expect(errsOf(p)).toEqual(["videos.v: must not be empty", "videos.v: must be an http:// or https:// URL"]);
    p.videos = { v: "https://a.com/" + "x".repeat(2000) };
    expect(errsOf(p)).toEqual(["videos.v: exceeds max length of 2000"]);
    p.videos = { v: "https://a.com/\nx" };
    expect(errsOf(p)).toContain("videos.v: must not contain newlines");
  });
  it("circuits and activation are multiline strings up to 2000", () => {
    for (const k of ["circuits", "activation"]) {
      const p = base();
      p[k] = { a: "line1\nline2" };
      expect(errsOf(p)).toEqual([]);
      p[k] = { a: "x".repeat(2000) };
      expect(errsOf(p)).toEqual([]);
      p[k] = { a: "x".repeat(2001) };
      expect(errsOf(p)).toEqual([`${k}.a: exceeds max length of 2000`]);
      p[k] = { a: 5 };
      expect(errsOf(p)).toEqual([`${k}.a: must be a string`]);
      p[k] = { a: "a\x07b" };
      expect(errsOf(p)).toEqual([`${k}.a: contains disallowed control characters`]);
    }
  });
});

describe("string sanitization", () => {
  it("tab and newline are allowed in multiline; other controls never", () => {
    const p = base();
    p.circuits = { a: "a\tb\nc" };
    expect(errsOf(p)).toEqual([]);
    for (const ch of ["\x00", "\x08", "\x0B", "\x0C", "\x0E", "\x1F", "\x7F"]) {
      p.circuits = { a: `a${ch}b` };
      expect(errsOf(p)).toEqual(["circuits.a: contains disallowed control characters"]);
    }
    p.circuits = { a: "a\rb" };
    expect(errsOf(p)).toEqual([]);
  });
  it("single-line fields reject \\r and \\n but also \\t is a control-char-allowed char", () => {
    const p = base();
    p.displayName = "a\rb";
    expect(errsOf(p)).toEqual(["displayName: must not contain newlines"]);
    p.displayName = "a\tb";
    expect(errsOf(p)).toEqual([]);
  });
});

describe("seedMaxes", () => {
  it("accepts numbers and null for defined tests", () => {
    const p = rich();
    p.seedMaxes = { squat: 100 };
    expect(errsOf(p)).toEqual([]);
    p.seedMaxes = { squat: null };
    expect(errsOf(p)).toEqual([]);
    p.seedMaxes = { squat: 0 };
    expect(errsOf(p)).toEqual([]);
  });
  it("rejects non-number values and unknown keys", () => {
    const p = rich();
    p.seedMaxes = { squat: "100" };
    expect(errsOf(p)).toEqual(["seedMaxes.squat: must be a number or null (no seed yet)"]);
    p.seedMaxes = { ghost: 1 };
    expect(errsOf(p)).toEqual(["seedMaxes: key 'ghost' has no matching testDefinitions entry"]);
    p.seedMaxes = { squat: undefined };
    expect(errsOf(p)).toEqual(["seedMaxes.squat: must be a number or null (no seed yet)"]);
  });
  it("rejects non-objects", () => {
    for (const v of [[], null, "s", 3]) {
      const p = rich();
      p.seedMaxes = v;
      expect(errsOf(p)).toEqual(["seedMaxes: must be an object"]);
    }
  });
});

describe("warmupTemplates", () => {
  const wt = (w) => {
    const p = rich();
    p.warmupTemplates = [w];
    return p;
  };
  it("minimal template is just a key", () => {
    expect(errsOf(wt({ key: "w" }))).toEqual([]);
  });
  it("non-object", () => {
    expect(errsOf(wt(null))).toEqual(["warmupTemplates[0]: must be an object"]);
    expect(errsOf(wt("s"))).toEqual(["warmupTemplates[0]: must be an object"]);
  });
  it("bad key", () => {
    expect(errsOf(wt({ key: "1x" }))).toEqual([
      "warmupTemplates[0].key: must be a short identifier -- letters, numbers, underscore, starting with a letter (max 50 chars)",
    ]);
  });
  it("ergName optional with 100 cap", () => {
    expect(errsOf(wt({ key: "w", ergName: "" }))).toEqual([]);
    expect(errsOf(wt({ key: "w", ergName: "x".repeat(100) }))).toEqual([]);
    expect(errsOf(wt({ key: "w", ergName: "x".repeat(101) }))).toEqual(["warmupTemplates[0].ergName: exceeds max length of 100"]);
    expect(errsOf(wt({ key: "w", ergName: "a\nb" }))).toEqual(["warmupTemplates[0].ergName: must not contain newlines"]);
  });
  it("erg must be an array of 3-element rows of strings", () => {
    expect(errsOf(wt({ key: "w", erg: "x" }))).toEqual(["warmupTemplates[0]: erg must be an array"]);
    expect(errsOf(wt({ key: "w", erg: {} }))).toEqual(["warmupTemplates[0]: erg must be an array"]);
    expect(errsOf(wt({ key: "w", erg: [] }))).toEqual([]);
    expect(errsOf(wt({ key: "w", erg: [["a", "b"]] }))).toEqual(["warmupTemplates[0].erg[0]: must be a 3-element array"]);
    expect(errsOf(wt({ key: "w", erg: [["a", "b", "c", "d"]] }))).toEqual(["warmupTemplates[0].erg[0]: must be a 3-element array"]);
    expect(errsOf(wt({ key: "w", erg: ["abc"] }))).toEqual(["warmupTemplates[0].erg[0]: must be a 3-element array"]);
    expect(errsOf(wt({ key: "w", erg: [["a", "b", "c"], ["a", 2, "c"]] }))).toEqual(["warmupTemplates[0].erg[1][1]: must be a string"]);
    expect(errsOf(wt({ key: "w", erg: [["a", "", "c"]] }))).toEqual(["warmupTemplates[0].erg[0][1]: must not be empty"]);
    expect(errsOf(wt({ key: "w", erg: [["a", "x".repeat(201), "c"]] }))).toEqual(["warmupTemplates[0].erg[0][1]: exceeds max length of 200"]);
    expect(errsOf(wt({ key: "w", erg: [["a", "x".repeat(200), "c"]] }))).toEqual([]);
  });
  it("mobility optional multiline up to 1000", () => {
    expect(errsOf(wt({ key: "w", mobility: "a\nb" }))).toEqual([]);
    expect(errsOf(wt({ key: "w", mobility: "x".repeat(1000) }))).toEqual([]);
    expect(errsOf(wt({ key: "w", mobility: "x".repeat(1001) }))).toEqual(["warmupTemplates[0].mobility: exceeds max length of 1000"]);
    expect(errsOf(wt({ key: "w", mobility: "" }))).toEqual([]);
  });
  it("activationGroup must reference activation", () => {
    expect(errsOf(wt({ key: "w", activationGroup: "g" }))).toEqual([]);
    expect(errsOf(wt({ key: "w", activationGroup: "zzz" }))).toEqual([
      "warmupTemplates[0]: activationGroup 'zzz' not found in activation",
    ]);
  });
});

describe("sessionTemplates: header fields", () => {
  it("non-object session", () => {
    const p = rich();
    p.sessionTemplates = [null];
    expect(errsOf(p)).toEqual(["sessionTemplates[0]: must be an object"]);
  });
  it("bad key uses #index label", () => {
    const p = rich();
    p.sessionTemplates[0].key = "1bad";
    expect(errsOf(p)).toEqual([
      "sessionTemplates[#0].key: must be a short identifier -- letters, numbers, underscore, starting with a letter (max 50 chars)",
    ]);
    p.sessionTemplates[0].key = undefined;
    expect(errsOf(p)[0]).toMatch(/^sessionTemplates\[#0\]\.key:/);
  });
  it("title optional, max 200, single line", () => {
    expect(errsOf(withSession({ title: "" }))).toEqual([]);
    expect(errsOf(withSession({ title: "x".repeat(200) }))).toEqual([]);
    expect(errsOf(withSession({ title: "x".repeat(201) }))).toEqual([`${S}.title: exceeds max length of 200`]);
    expect(errsOf(withSession({ title: "a\nb" }))).toEqual([`${S}.title: must not contain newlines`]);
  });
  it("shortLabel max 50, not allowed empty when present", () => {
    expect(errsOf(withSession({ shortLabel: "x".repeat(50) }))).toEqual([]);
    expect(errsOf(withSession({ shortLabel: "x".repeat(51) }))).toEqual([`${S}.shortLabel: exceeds max length of 50`]);
    expect(errsOf(withSession({ shortLabel: "" }))).toEqual([`${S}.shortLabel: must not be empty`]);
    expect(errsOf(withSession({ shortLabel: 4 }))).toEqual([`${S}.shortLabel: must be a string`]);
  });
  it("scope is required and typed", () => {
    expect(errsOf(withSession({ scope: undefined }))).toEqual([`${S}: scope is required`]);
    expect(errsOf(withSession({ scope: null }))).toEqual([`${S}: scope is required`]);
    expect(errsOf(withSession({ scope: "period" }))).toEqual([`${S}: scope is required`]);
    expect(errsOf(withSession({ scope: { type: "weird" } }))).toEqual([
      `${S}.scope: type must be 'period', 'periodRange', or 'ongoing'`,
    ]);
    expect(errsOf(withSession({ scope: { type: "ongoing" } }))).toEqual([]);
    expect(errsOf(withSession({ scope: { type: "period", n: "1" } }))).toEqual([`${S}.scope: n must be an integer`]);
    expect(errsOf(withSession({ scope: { type: "periodRange", periods: [] } }))).toEqual([
      `${S}.scope: periods must be a non-empty array`,
    ]);
    expect(errsOf(withSession({ scope: { type: "periodRange", periods: "1" } }))).toEqual([
      `${S}.scope: periods must be a non-empty array`,
    ]);
    expect(errsOf(withSession({ scope: { type: "periodRange" } }))).toEqual([
      `${S}.scope: periods must be a non-empty array`,
    ]);
    expect(errsOf(withSession({ scope: { type: "periodRange", periods: [1] } }))).toEqual([]);
  });
  it("warmupTemplate reference", () => {
    expect(errsOf(withSession({ warmupTemplate: "w1" }))).toEqual([]);
    expect(errsOf(withSession({ warmupTemplate: null }))).toEqual([]);
    expect(errsOf(withSession({ warmupTemplate: "nope" }))).toEqual([
      `${S}: warmupTemplate 'nope' not found in warmupTemplates`,
    ]);
    expect(errsOf(withSession({ warmupTemplate: "" }))).toEqual([`${S}: warmupTemplate '' not found in warmupTemplates`]);
  });
  it("boolean flags", () => {
    expect(errsOf(withSession({ noWarmupSpikes: "x" }))).toEqual([`${S}: noWarmupSpikes must be a boolean`]);
    expect(errsOf(withSession({ noWarmupSpikes: true, isTest: false }))).toEqual([]);
    expect(errsOf(withSession({ noWarmupSpikes: false, isTest: true }))).toEqual([]);
    expect(errsOf(withSession({ isTest: 1 }))).toEqual([`${S}: isTest must be a boolean`]);
  });
  it("testDayNote nullable, multiline, max 500", () => {
    expect(errsOf(withSession({ testDayNote: null }))).toEqual([]);
    expect(errsOf(withSession({ testDayNote: "a\nb" }))).toEqual([]);
    expect(errsOf(withSession({ testDayNote: "x".repeat(500) }))).toEqual([]);
    expect(errsOf(withSession({ testDayNote: "x".repeat(501) }))).toEqual([`${S}.testDayNote: exceeds max length of 500`]);
    expect(errsOf(withSession({ testDayNote: "" }))).toEqual([`${S}.testDayNote: must not be empty`]);
  });
  it("items must be a non-empty array, and stops there", () => {
    const msg = `${S}: items must be a non-empty array`;
    expect(errsOf(withSession({ items: [] }))).toEqual([msg]);
    expect(errsOf(withSession({ items: undefined }))).toEqual([msg]);
    expect(errsOf(withSession({ items: {} }))).toEqual([msg]);
  });
  it("later sessions are still checked after an items failure", () => {
    const p = rich();
    p.sessionTemplates[0].items = [];
    p.sessionTemplates.push({ key: "B", scope: { type: "ongoing" }, items: [{ name: "" }] });
    expect(errsOf(p)).toEqual([`${S}: items must be a non-empty array`, "sessionTemplates[B].items[0].name: must not be empty"]);
  });
});

describe("sessionTemplates: items", () => {
  it("non-object item", () => {
    expect(errsOf(withItem(null))).toEqual([`${S}.items[0]: must be an object`]);
    expect(errsOf(withItem("s"))).toEqual([`${S}.items[0]: must be an object`]);
  });
  it("name rules and path naming", () => {
    expect(errsOf(withItem({ name: "x".repeat(200) }))).toEqual([]);
    expect(errsOf(withItem({ name: "Sq", rx: undefined }))).toEqual([]);
    expect(errsOf(withItem({ name: "x".repeat(201) }))).toEqual([`${S}.${"x".repeat(201)}.name: exceeds max length of 200`]);
    expect(errsOf(withItem({ name: "" }))).toEqual([`${S}.items[0].name: must not be empty`]);
    expect(errsOf(withItem({ name: 5 }))).toEqual([`${S}.items[0].name: must be a string`]);
    expect(errsOf(withItem({}))).toEqual([`${S}.items[0].name: must be a string`]);
  });
  it("string rx", () => {
    expect(errsOf(withItem({ name: "X", rx: "x".repeat(200) }))).toEqual([]);
    expect(errsOf(withItem({ name: "X", rx: "x".repeat(201) }))).toEqual([`${S}.X.rx: exceeds max length of 200`]);
    expect(errsOf(withItem({ name: "X", rx: "" }))).toEqual([`${S}.X.rx: must not be empty`]);
    expect(errsOf(withItem({ name: "X", rx: "a\nb" }))).toEqual([`${S}.X.rx: must not contain newlines`]);
  });
  it("rx of wrong type", () => {
    const msg = `${S}.X: rx must be a string or an object keyed by period number`;
    for (const rx of [5, true, null, [], ["a"]]) expect(errsOf(withItem({ name: "X", rx }))).toEqual([msg]);
  });
  it("object rx keyed by period number", () => {
    const scope = { type: "periodRange", periods: [1, 2] };
    expect(errsOf(withItem({ name: "X", rx: { 1: "a", 2: "b" } }, scope))).toEqual([]);
    expect(errsOf(withItem({ name: "X", rx: { a: "a" } }, scope))).toEqual([
      `${S}.X.rx: key 'a' must be a period number`,
    ]);
    expect(errsOf(withItem({ name: "X", rx: { "1a": "a" } }, scope))).toEqual([`${S}.X.rx: key '1a' must be a period number`]);
    expect(errsOf(withItem({ name: "X", rx: { "a1": "a" } }, scope))).toEqual([`${S}.X.rx: key 'a1' must be a period number`]);
    expect(errsOf(withItem({ name: "X", rx: { "": "a" } }, scope))).toEqual([
      `${S}.X.rx: key '' must be a period number`,
    ]);
    expect(errsOf(withItem({ name: "X", rx: { 1: 5 } }, scope))).toEqual([`${S}.X.rx.1: must be a string`]);
    expect(errsOf(withItem({ name: "X", rx: { 1: "" } }, scope))).toEqual([`${S}.X.rx.1: must not be empty`]);
    expect(errsOf(withItem({ name: "X", rx: { 1: "a\nb" } }, scope))).toEqual([`${S}.X.rx.1: must not contain newlines`]);
    expect(errsOf(withItem({ name: "X", rx: { 1: "x".repeat(201) } }, scope))).toEqual([`${S}.X.rx.1: exceeds max length of 200`]);
  });
  it("rx periods must lie inside the session scope", () => {
    expect(errsOf(withItem({ name: "X", rx: { 1: "a", 2: "b", 3: "c" } }, { type: "periodRange", periods: [1, 2] }))).toEqual([
      `${S}.X: rx has periods [3] outside this session's scope`,
    ]);
    expect(errsOf(withItem({ name: "X", rx: { 2: "a", 3: "c", 1: "x" } }, { type: "period", n: 1 }))).toEqual([
      `${S}.X: rx has periods [2,3] outside this session's scope`,
    ]);
    // ongoing scope has no period set to compare against
    expect(errsOf(withItem({ name: "X", rx: { 9: "a" } }, { type: "ongoing" }))).toEqual([]);
    // string rx is never compared
    expect(errsOf(withItem({ name: "X", rx: "a" }, { type: "period", n: 5 }))).toEqual([]);
  });
});

describe("sessionTemplates: item options", () => {
  const ok = (o) => expect(errsOf(withOpts(o))).toEqual([]);
  const bad = (o, msg) => expect(errsOf(withOpts(o))).toEqual([`${S}.X: ${msg}`]);
  const has = (o, path, msg) => expect(errsOf(withOpts(o))).toContain(`${S}.X.${path}: ${msg}`);
  const badPath = (o, path, msg) => expect(errsOf(withOpts(o))).toEqual([`${S}.X.${path}: ${msg}`]);

  it("options must be a plain object", () => {
    for (const o of [null, [], "s", 3]) bad(o, "options must be an object");
    ok(undefined);
    ok({});
  });
  it("bw and norpe must be exactly 1", () => {
    ok({ bw: 1, norpe: 1 });
    for (const v of [0, 2, true, "1"]) {
      bad({ bw: v }, "bw must be 1 if set");
      bad({ norpe: v }, "norpe must be 1 if set");
    }
  });
  it("u: max 20", () => {
    ok({ u: "x".repeat(20) });
    badPath({ u: "x".repeat(21) }, "u", "exceeds max length of 20");
    badPath({ u: "" }, "u", "must not be empty");
    badPath({ u: 4 }, "u", "must be a string");
  });
  it("lift must reference a test", () => {
    ok({ lift: "squat" });
    bad({ lift: "ghost" }, "lift 'ghost' not found in testDefinitions");
    has({ lift: "x".repeat(101) }, "lift", "exceeds max length of 100");
    const r = errsOf(withOpts({ lift: 5 }));
    expect(r).toEqual([`${S}.X.lift: must be a string`]);
  });
  it("t must reference a test", () => {
    ok({ t: "squat" });
    bad({ t: "ghost" }, "t 'ghost' not found in testDefinitions");
    has({ t: "x".repeat(101) }, "t", "exceeds max length of 100");
    badPath({ t: 5 }, "t", "must be a string");
  });
  it("v must reference a video", () => {
    ok({ v: "v1" });
    bad({ v: "ghost" }, "v 'ghost' not found in videos");
    has({ v: "x".repeat(101) }, "v", "exceeds max length of 100");
    badPath({ v: 5 }, "v", "must be a string");
  });
  it("circuit must reference a circuit", () => {
    ok({ circuit: "c1" });
    bad({ circuit: "ghost" }, "circuit 'ghost' not found in circuits");
    has({ circuit: "x".repeat(101) }, "circuit", "exceeds max length of 100");
    badPath({ circuit: 5 }, "circuit", "must be a string");
  });
  it("pct requires a number in (0,3] and a lift", () => {
    ok({ pct: 0.8, lift: "squat" });
    ok({ pct: 3, lift: "squat" });
    ok({ pct: 0.01, lift: "squat" });
    bad({ pct: 3.01, lift: "squat" }, "pct must be a number between 0 and 3");
    bad({ pct: 0, lift: "squat" }, "pct must be a number between 0 and 3");
    bad({ pct: -1, lift: "squat" }, "pct must be a number between 0 and 3");
    bad({ pct: "0.8", lift: "squat" }, "pct must be a number between 0 and 3");
    bad({ pct: 0.8 }, "pct set without a lift");
    expect(errsOf(withOpts({ pct: 0.8, lift: "" }))).toEqual([
      `${S}.X.lift: must not be empty`,
      `${S}.X: lift '' not found in testDefinitions`,
      `${S}.X: pct set without a lift`,
    ]);
    expect(errsOf(withOpts({ pct: 0 }))).toEqual([
      `${S}.X: pct must be a number between 0 and 3`,
      `${S}.X: pct set without a lift`,
    ]);
  });
  it("n and desc are multiline, n max 1000, desc max 1000", () => {
    for (const k of ["n", "desc"]) {
      ok({ [k]: "a\nb" });
      ok({ [k]: "x".repeat(1000) });
      badPath({ [k]: "x".repeat(1001) }, k, "exceeds max length of 1000");
      badPath({ [k]: "" }, k, "must not be empty");
      badPath({ [k]: 3 }, k, "must be a string");
    }
  });
  it("group is a single-line string up to 50", () => {
    ok({ group: "x".repeat(50) });
    badPath({ group: "x".repeat(51) }, "group", "exceeds max length of 50");
    badPath({ group: "a\nb" }, "group", "must not contain newlines");
    badPath({ group: "" }, "group", "must not be empty");
  });
  it("unknown options are ignored", () => {
    ok({ whatever: { deeply: 1 } });
  });
});

describe("group adjacency", () => {
  const items = (...groups) => groups.map((g, i) => ({ name: `i${i}`, rx: "1", options: g === undefined ? undefined : g === null ? {} : { group: g } }));
  const run = (...groups) => {
    const p = rich();
    p.sessionTemplates[0].items = items(...groups);
    return errsOf(p);
  };
  it("adjacent repeats are fine", () => {
    expect(run("a", "a", "a")).toEqual([]);
    expect(run("a", "a", "b", "b")).toEqual([]);
  });
  it("non-adjacent repeat is reported with both positions", () => {
    expect(run("a", "b", "a")).toEqual([
      `${S}: group 'a' appears at non-adjacent items (position 0 and 2) -- move them next to each other in items`,
    ]);
  });
  it("an item with no options or no group in between breaks adjacency", () => {
    expect(run("a", undefined, "a")).toHaveLength(1);
    expect(run("a", null, "a")).toHaveLength(1);
  });
  it("position reports the most recent occurrence", () => {
    expect(run("a", "a", "b", "a")).toEqual([
      `${S}: group 'a' appears at non-adjacent items (position 1 and 3) -- move them next to each other in items`,
    ]);
  });
  it("invalid options (array/null) also reset adjacency without crashing", () => {
    const p = rich();
    p.sessionTemplates[0].items = [
      { name: "a", rx: "1", options: { group: "g" } },
      { name: "b", rx: "1", options: [] },
      { name: "c", rx: "1", options: { group: "g" } },
    ];
    expect(errsOf(p)).toEqual([
      `${S}.b: options must be an object`,
      `${S}: group 'g' appears at non-adjacent items (position 0 and 2) -- move them next to each other in items`,
    ]);
  });
  it("non-string/empty group values do not participate", () => {
    expect(run("", "", "")).toEqual([
      expect.stringContaining("must not be empty"),
      expect.stringContaining("must not be empty"),
      expect.stringContaining("must not be empty"),
    ]);
  });
  it("group tracking is per session", () => {
    const p = rich();
    p.sessionTemplates = [
      { key: "A", scope: { type: "ongoing" }, items: items("a") },
      { key: "B", scope: { type: "ongoing" }, items: items("b", "a") },
    ];
    expect(errsOf(p)).toEqual([]);
  });
});

describe("collects every error rather than stopping", () => {
  it("reports multiple independent problems", () => {
    const p = rich();
    p.periods[0].lengthDays = 0;
    p.videos = { v1: "ftp://x" };
    p.sessionTemplates[0].items = [{ name: "", rx: 5 }];
    const e = errsOf(p);
    expect(e).toContain("periods[0]: lengthDays must be a positive integer");
    expect(e).toContain("videos.v1: must be an http:// or https:// URL");
    expect(e).toContain(`${S}.items[0].name: must not be empty`);
    expect(e).toContain(`${S}.items[0]: rx must be a string or an object keyed by period number`);
  });
});

describe("additional single-line / reference edge cases", () => {
  const S2 = "sessionTemplates[A]";
  it("single-line option strings reject newlines", () => {
    for (const k of ["u", "lift", "t", "v", "circuit"]) {
      const e = errsOf(withOpts({ [k]: "a\nb" }));
      expect(e).toContain(`${S2}.X.${k}: must not contain newlines`);
    }
  });
  it("single-line template fields reject newlines", () => {
    const p = rich();
    p.testDefinitions[0].unit = "a\nb";
    expect(errsOf(p)).toEqual(["testDefinitions[0].unit: must not contain newlines"]);
    const q = rich();
    q.warmupTemplates[0].erg = [["a", "b\nc", "d"]];
    expect(errsOf(q)).toEqual(["warmupTemplates[0].erg[0][1]: must not contain newlines"]);
    expect(errsOf(withSession({ shortLabel: "a\nb" }))).toEqual([`${S2}.shortLabel: must not contain newlines`]);
  });
  it("string session entries are rejected as non-objects", () => {
    const p = rich();
    p.sessionTemplates = ["x"];
    expect(errsOf(p)).toEqual(["sessionTemplates[0]: must be an object"]);
  });
  it("activation/circuits non-object primitives are rejected", () => {
    for (const k of ["activation", "circuits", "videos"]) {
      const p = base();
      p[k] = "str";
      expect(errsOf(p)).toEqual([`${k}: must be an object`]);
      p[k] = 5;
      expect(errsOf(p)).toEqual([`${k}: must be an object`]);
    }
  });
  it("ongoingPeriod.startDate is anchored at both ends", () => {
    const p = base();
    for (const d of ["x2027-02-01", "2027-02-01 ", 20270201, null]) {
      p.ongoingPeriod = { startDate: d };
      expect(errsOf(p)).toEqual(["ongoingPeriod.startDate: must be an ISO date"]);
    }
  });
  it("an invalid test/warm-up key is reported but not usable as a reference", () => {
    const p = rich();
    p.testDefinitions = [{ key: "1a", kind: "max-load" }];
    p.seedMaxes = { "1a": 5 };
    p.sessionTemplates[0].items = [{ name: "X", rx: "1", options: { lift: "1a" } }];
    expect(errsOf(p)).toEqual([
      "testDefinitions[0].key: must be a short identifier -- letters, numbers, underscore, starting with a letter (max 50 chars)",
      "seedMaxes: key '1a' has no matching testDefinitions entry",
      `${S2}.X: lift '1a' not found in testDefinitions`,
    ]);
    const q = rich();
    q.warmupTemplates = [{ key: "1w" }];
    q.sessionTemplates[0].warmupTemplate = "1w";
    expect(errsOf(q)).toEqual([
      "warmupTemplates[0].key: must be a short identifier -- letters, numbers, underscore, starting with a letter (max 50 chars)",
      `${S2}: warmupTemplate '1w' not found in warmupTemplates`,
    ]);
  });
  it("items without a group never trigger the adjacency error", () => {
    const p = rich();
    p.sessionTemplates[0].items = [
      { name: "a", rx: "1" },
      { name: "b", rx: "1", options: { group: "g" } },
      { name: "c", rx: "1" },
    ];
    expect(errsOf(p)).toEqual([]);
  });
  it("non-string group values are type errors only, never adjacency errors", () => {
    const p = rich();
    p.sessionTemplates[0].items = [
      { name: "a", rx: "1", options: { group: 5 } },
      { name: "b", rx: "1", options: { group: 6 } },
      { name: "c", rx: "1", options: { group: 5 } },
    ];
    expect(errsOf(p)).toEqual([
      `${S2}.a.group: must be a string`,
      `${S2}.b.group: must be a string`,
      `${S2}.c.group: must be a string`,
    ]);
  });
});
