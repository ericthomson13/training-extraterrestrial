import { describe, expect, it } from "vitest";
import { baseExerciseName, findLastLogged } from "../public/programEngine.js";

const entry = (id, date, ...items) => ({ id, date, items });
const it_ = (name, ...sets) => ({ name, sets: sets.map(([load, reps]) => ({ load, reps })) });

describe("baseExerciseName", () => {
  it("collapses variants of the same lift", () => {
    expect(baseExerciseName("RFESS")).toBe("rfess");
    expect(baseExerciseName("RFESS, 3 s lower")).toBe("rfess");
    expect(baseExerciseName("RFESS 8RM (lb per DB)")).toBe("rfess");
    expect(baseExerciseName("  Back  Squat ")).toBe("back squat");
  });
  it("keeps different movements apart and tolerates junk", () => {
    expect(baseExerciseName("Skater hop to stick")).not.toBe(baseExerciseName("Lateral bound to stick"));
    expect(baseExerciseName(null)).toBe("");
    expect(baseExerciseName(undefined)).toBe("");
  });
});

describe("findLastLogged", () => {
  const log = [
    entry("1", "2026-11-01", it_("RFESS 8RM (lb per DB)", ["40", "8"], ["45", "8"])),
    entry("2", "2026-11-08", it_("RFESS, 3 s lower", ["35", "8"]), it_("Skater hop to stick", ["", "3"])),
  ];
  it("finds the latest session by base name when the program renamed the exercise", () => {
    expect(findLastLogged(log, "RFESS")).toEqual({ date: "2026-11-08", set: { load: "35", reps: "8" }, name: "RFESS, 3 s lower" });
  });
  it("prefers the exact name within a session, and the heaviest set", () => {
    const l = [entry("1", "d", it_("RFESS, 3 s lower", ["50", "5"]), it_("RFESS", ["30", "8"], ["32", "8"]))];
    expect(findLastLogged(l, "RFESS")).toMatchObject({ name: "RFESS", set: { load: "32" } });
  });
  it("skips the excluded entry and sessions with nothing filled in", () => {
    expect(findLastLogged(log, "RFESS", "2")).toMatchObject({ date: "2026-11-01", set: { load: "45" } });
    expect(findLastLogged([entry("1", "d", it_("RFESS", ["", ""]))], "RFESS")).toBeNull();
  });
  it("does not match a different exercise", () => {
    expect(findLastLogged(log, "Lateral bound to stick")).toBeNull();
    expect(findLastLogged(log, "")).toBeNull();
  });
});
