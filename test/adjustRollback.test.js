import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createProgram, listSessions, upsertSession } from "../functions/_lib/db.js";
import { onRequestPost } from "../functions/api/programs/[id]/adjust.js";

const EMAIL = "rollback@example.com";
const iso = (d) => { const x = new Date(); x.setDate(x.getDate() - d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
const program = () => ({
  displayName: "R", units: "lb", startDate: iso(8),
  periods: [1, 2, 3, 4].map((n) => ({ n, phase: `P${n}`, lengthDays: 7 })),
  testDefinitions: [], videos: {}, circuits: {}, activation: {}, warmupTemplates: [],
  sessionTemplates: [{ key: "A", title: "A", scope: { type: "periodRange", periods: [1, 2, 3, 4] }, items: [{ name: "Squat", rx: "3x5" }] }],
});

// A D1 stand-in that behaves normally except the program_version INSERT throws.
const failingVersionInsert = (db) => new Proxy(db, {
  get(t, p) {
    if (p === "prepare") return (sql) => { if (/INSERT INTO program_version/.test(sql)) throw new Error("boom"); return t.prepare(sql); };
    const v = t[p];
    return typeof v === "function" ? v.bind(t) : v;
  },
});
const call = (db, body, id) => onRequestPost({ params: { id }, data: { userEmail: EMAIL }, env: { DB: db }, request: new Request("http://x/", { method: "POST", body: JSON.stringify(body) }) });

describe("adjust rollback", () => {
  it("puts logged entries back when saving the new program version fails", async () => {
    const id = crypto.randomUUID();
    await createProgram(env.DB, EMAIL, { id, name: "R", sport: null, content: program() });
    await upsertSession(env.DB, EMAIL, { id: "ahead", date: iso(0), sessionId: "w3-A", week: 3, key: "A", title: "A", items: [] });

    const res = await call(failingVersionInsert(env.DB), { action: "repeat-week", source: 2 }, id);
    expect(res.status).toBe(500);
    const [e] = await listSessions(env.DB, EMAIL);
    expect(e).toMatchObject({ id: "ahead", week: 3, sessionId: "w3-A" });
  });

  it("shifts entries on success (control for the rollback test)", async () => {
    const id = crypto.randomUUID();
    const email = "rollback-ok@example.com";
    await createProgram(env.DB, email, { id, name: "R", sport: null, content: program() });
    await upsertSession(env.DB, email, { id: "ahead", date: iso(0), sessionId: "w3-A", week: 3, key: "A", title: "A", items: [] });
    const res = await onRequestPost({ params: { id }, data: { userEmail: email }, env: { DB: env.DB }, request: new Request("http://x/", { method: "POST", body: JSON.stringify({ action: "repeat-week", source: 2 }) }) });
    expect(res.status).toBe(201);
    expect((await res.json()).weekShift).toEqual({ after: 2, delta: 1 });
    const [e] = await listSessions(env.DB, email);
    expect(e).toMatchObject({ week: 4, sessionId: "w4-A" });
  });
});
