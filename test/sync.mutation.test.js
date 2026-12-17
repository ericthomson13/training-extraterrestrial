// Extra behavior tests for public/sync.js, written to kill surviving Stryker
// mutants: queue ordering/retry, merge rules, stale-snapshot retry, status text,
// error flag and one-time migration. Same harness approach as sync.test.js:
// stub the browser globals, import a fresh copy of the IIFE, script fetch.
import { beforeEach, describe, expect, it, vi } from "vitest";

const LOG = "ssl:log", QUEUE = "ssl:queue", TESTS = "ssl:tests", MIGRATED = "ssl:migrated";

let store, calls, server, attrs, events, listeners, docListeners, statusEl, online;

function entry(id, over = {}) {
  return { id, date: "2026-09-28", sessionId: "w1-A", week: 1, key: "A", title: "Day A", notes: "", items: [], ...over };
}
const rd = (k) => JSON.parse(store.get(k) || "[]");
const json = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });
const statusText = () => statusEl.textContent;

async function load({ migrated = true, settle = true } = {}) {
  if (migrated) store.set(MIGRATED, "true");
  vi.resetModules();
  await import("../public/sync.js");
  const SYNC = globalThis.window.SYNC;
  if (settle) { await SYNC.ready; await SYNC.pull(); calls.length = 0; events.length = 0; }
  return SYNC;
}

beforeEach(() => {
  store = new Map();
  calls = []; attrs = new Set(); events = []; listeners = {}; docListeners = {}; online = true;
  server = { sessions: [], tests: [], postOk: true, postStatus: 500, onGetSessions: null, onPost: null, migrateStatus: null };
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
  };
  statusEl = { textContent: "", busy: [], toggleAttribute(a, on) { this.busy.push([a, on]); } };
  globalThis.document = {
    getElementById: (id) => (id === "syncStatus" ? statusEl : null),
    documentElement: {
      toggleAttribute: (a, on) => { on ? attrs.add(a) : attrs.delete(a); },
      hasAttribute: (a) => attrs.has(a),
    },
    addEventListener: (t, fn) => { docListeners[t] = fn; },
    visibilityState: "hidden",
  };
  globalThis.window = globalThis;
  globalThis.addEventListener = (t, fn) => { listeners[t] = fn; };
  globalThis.dispatchEvent = (e) => { events.push(e.type); return true; };
  Object.defineProperty(globalThis, "navigator", { get: () => ({ onLine: online }), configurable: true });
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const method = init.method || "GET";
    const c = { method, url: String(url), body: init.body ? JSON.parse(init.body) : null, headers: init.headers, signal: init.signal };
    calls.push(c);
    const bad = () => json({}, false, server.postStatus);
    if (method === "POST") {
      if (server.onPost) await server.onPost(c);
      if (server.migrateStatus === "throw") throw new Error("offline");
      if (!server.postOk) { if (server.postStatus === 0) throw new Error("offline"); return bad(); }
      return json({ ok: true });
    }
    if (method === "DELETE") {
      if (!server.postOk) { if (server.postStatus === 0) throw new Error("offline"); return bad(); }
      return json({ ok: true });
    }
    if (c.url === "/api/sessions") {
      const snapshot = JSON.parse(JSON.stringify(server.sessions));
      if (server.onGetSessions) { const h = server.onGetSessions; server.onGetSessions = null; await h(); }
      return json({ sessions: snapshot });
    }
    if (c.url === "/api/tests") return json({ tests: JSON.parse(JSON.stringify(server.tests)) });
    throw new Error("unexpected fetch " + url);
  });
});

describe("send: request shape", () => {
  it("POSTs an upsert as JSON to /api/sessions with a timeout signal", async () => {
    const SYNC = await load();
    const e = entry("a", { notes: "hi" });
    SYNC.queueUpsertSession(e);
    await SYNC.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe("/api/sessions");
    expect(calls[0].headers).toEqual({ "content-type": "application/json" });
    expect(calls[0].body).toEqual(e);
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
  });

  it("DELETEs with the id url-encoded", async () => {
    const SYNC = await load();
    SYNC.queueDeleteSession("a b/c");
    await SYNC.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("DELETE");
    expect(calls[0].url).toBe("/api/sessions/a%20b%2Fc");
  });

  it("POSTs a test record as JSON to /api/tests", async () => {
    const SYNC = await load();
    const rec = { date: "2026-09-28", v: { squat: 5 } };
    SYNC.queueUpsertTest(rec);
    await SYNC.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe("/api/tests");
    expect(calls[0].headers).toEqual({ "content-type": "application/json" });
    expect(calls[0].body).toEqual(rec);
    expect(readQueueOps()).toEqual([]);
  });

  it("treats a failed DELETE and a failed test POST as failures that stay queued", async () => {
    const SYNC = await load();
    server.postOk = false;
    SYNC.queueDeleteSession("x");
    await SYNC.flush();
    expect(rd(QUEUE)).toHaveLength(1);
    expect(attrs.has("data-sync-error")).toBe(true);
    store.set(QUEUE, "[]");
    SYNC.queueUpsertTest({ date: "d", v: {} });
    await SYNC.flush();
    expect(rd(QUEUE).map((o) => o.type)).toEqual(["upsertTest"]);
  });
});
const readQueueOps = () => rd(QUEUE);

describe("flush: ordering, retry and status text", () => {
  it("sends ops strictly in order and stops at the first failure", async () => {
    const SYNC = await load();
    let n = 0;
    server.onPost = async () => { if (++n === 2) server.postOk = false; };
    SYNC.queueUpsertSession(entry("one"));
    SYNC.queueUpsertSession(entry("two"));
    SYNC.queueUpsertSession(entry("three"));
    // queue() kicks flush itself; wait for it to settle
    await SYNC.flush();
    await new Promise((r) => setTimeout(r, 0));
    const sentIds = calls.filter((c) => c.method === "POST").map((c) => c.body.id);
    expect(sentIds.slice(0, 2)).toEqual(["one", "two"]);
    expect(sentIds).not.toContain("three");
    expect(rd(QUEUE).map((o) => o.entry.id)).toEqual(["two", "three"]);
  });

  it("retries the same head op on the next flush, then drains the rest in order", async () => {
    const SYNC = await load();
    server.postOk = false;
    SYNC.queueUpsertSession(entry("one"));
    SYNC.queueDeleteSession("two");
    await SYNC.flush();
    calls.length = 0;
    server.postOk = true;
    await SYNC.flush();
    expect(calls.map((c) => c.method + " " + c.url)).toEqual(["POST /api/sessions", "DELETE /api/sessions/two"]);
    expect(rd(QUEUE)).toEqual([]);
  });

  it("only drops the op that succeeded", async () => {
    const SYNC = await load();
    server.postOk = false;
    SYNC.queueUpsertSession(entry("one"));
    SYNC.queueUpsertSession(entry("two"));
    await SYNC.flush();
    let n = 0;
    server.onPost = async () => { if (++n === 2) server.postOk = false; };
    server.postOk = true;
    await SYNC.flush();
    // first POST succeeds (hook flips after), second fails
    expect(rd(QUEUE).map((o) => o.entry.id)).toEqual(["two"]);
  });

  it("says Synced and clears the error flag when the queue drains", async () => {
    const SYNC = await load();
    SYNC.queueUpsertSession(entry("a"));
    await SYNC.flush();
    expect(statusText()).toBe("Synced");
    expect(attrs.has("data-sync-error")).toBe(false);
  });

  it("says Synced for an empty queue", async () => {
    const SYNC = await load();
    statusEl.textContent = "x";
    await SYNC.flush();
    expect(statusText()).toBe("Synced");
  });

  it("reports 'Sync error — retrying' when online and the server fails", async () => {
    const SYNC = await load();
    server.postOk = false;
    SYNC.queueUpsertSession(entry("a"));
    await SYNC.flush();
    expect(statusText()).toBe("Sync error — retrying");
  });

  it("reports 'Offline — queued' when the device is offline", async () => {
    const SYNC = await load();
    online = false;
    server.postOk = false; server.postStatus = 0;
    SYNC.queueUpsertSession(entry("a"));
    await SYNC.flush();
    expect(statusText()).toBe("Offline — queued");
    expect(attrs.has("data-sync-error")).toBe(true);
  });

  it("reports 'Signed out' on a 401 even when online, and keeps the op", async () => {
    const SYNC = await load();
    server.postOk = false; server.postStatus = 401;
    SYNC.queueUpsertSession(entry("a"));
    await SYNC.flush();
    expect(statusText()).toBe("Signed out");
    expect(rd(QUEUE)).toHaveLength(1);
    expect(attrs.has("data-sync-error")).toBe(true);
  });

  it("a 401 while offline still says Signed out; a non-401 status while offline says Offline", async () => {
    const SYNC = await load();
    online = false;
    server.postOk = false; server.postStatus = 401;
    SYNC.queueUpsertSession(entry("a"));
    await SYNC.flush();
    expect(statusText()).toBe("Signed out");
    server.postStatus = 500;
    await SYNC.flush();
    expect(statusText()).toBe("Offline — queued");
  });

  it("flush() returns the same in-flight promise and runs only one drain", async () => {
    const SYNC = await load();
    server.postOk = false;
    SYNC.queueUpsertSession(entry("a"));
    await SYNC.flush();
    calls.length = 0;
    const p1 = SYNC.flush(), p2 = SYNC.flush();
    expect(p1).toBe(p2);
    await p1;
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    // and a fresh run is allowed afterwards
    const p3 = SYNC.flush();
    expect(p3).not.toBe(p1);
    await p3;
  });

  it("queue() appends to existing queued ops rather than replacing them", async () => {
    const SYNC = await load();
    store.set(QUEUE, JSON.stringify([{ type: "deleteSession", id: "old" }]));
    server.postOk = false;
    SYNC.queueUpsertSession(entry("new"));
    await SYNC.flush();
    expect(rd(QUEUE)).toEqual([{ type: "deleteSession", id: "old" }, { type: "upsertSession", entry: entry("new") }]);
  });

  it("treats a corrupt queue as empty instead of throwing", async () => {
    const SYNC = await load();
    store.set(QUEUE, "{not json");
    await SYNC.flush();
    expect(statusText()).toBe("Synced");
    expect(calls).toHaveLength(0);
  });
});

describe("error flag + sync-state events", () => {
  it("only dispatches ssl:sync-state when the flag actually changes", async () => {
    const SYNC = await load();
    server.postOk = false;
    SYNC.queueUpsertSession(entry("a"));
    await SYNC.flush();
    events.length = 0;
    await SYNC.flush(); // still failing: flag already on
    expect(events).not.toContain("ssl:sync-state");
    server.postOk = true;
    await SYNC.flush(); // flips off
    expect(events.filter((t) => t === "ssl:sync-state")).toHaveLength(1);
    events.length = 0;
    await SYNC.flush(); // already off
    expect(events).not.toContain("ssl:sync-state");
  });

  it("toggles the exact data-sync-error attribute", async () => {
    const SYNC = await load();
    server.postOk = false;
    SYNC.queueUpsertSession(entry("a"));
    await SYNC.flush();
    expect([...attrs]).toEqual(["data-sync-error"]);
  });
});

describe("pull: server responses", () => {
  it("requests both endpoints with timeout signals", async () => {
    const SYNC = await load();
    await SYNC.pull();
    const gets = calls.filter((c) => c.method === "GET");
    expect(gets.map((c) => c.url).sort()).toEqual(["/api/sessions", "/api/tests"]);
    gets.forEach((c) => expect(c.signal).toBeInstanceOf(AbortSignal));
  });

  it("signed out (401 on sessions): no merge, flag raised, status text", async () => {
    const SYNC = await load();
    store.set(LOG, JSON.stringify([entry("local")]));
    const real = globalThis.fetch.getMockImplementation();
    globalThis.fetch.mockImplementation(async (u, i) => (String(u) === "/api/sessions" && !i?.method ? json({}, false, 401) : real(u, i)));
    await SYNC.pull();
    expect(statusText()).toBe("Signed out");
    expect(attrs.has("data-sync-error")).toBe(true);
    expect(attrs.has("data-syncing")).toBe(false);
    expect(events).not.toContain("ssl:data-updated");
    expect(rd(LOG).map((e) => e.id)).toEqual(["local"]);
  });

  it("signed out (401 on tests only) is also treated as signed out", async () => {
    const SYNC = await load();
    const real = globalThis.fetch.getMockImplementation();
    globalThis.fetch.mockImplementation(async (u, i) => (String(u) === "/api/tests" ? json({}, false, 401) : real(u, i)));
    await SYNC.pull();
    expect(statusText()).toBe("Signed out");
    expect(attrs.has("data-sync-error")).toBe(true);
    expect(events).not.toContain("ssl:data-updated");
  });

  it("a non-ok tests response (sessions fine) is 'Sync error' and merges nothing", async () => {
    const SYNC = await load();
    server.sessions = [entry("remote")];
    const real = globalThis.fetch.getMockImplementation();
    globalThis.fetch.mockImplementation(async (u, i) => (String(u) === "/api/tests" ? json({}, false, 500) : real(u, i)));
    await SYNC.pull();
    expect(statusText()).toBe("Sync error");
    expect(attrs.has("data-sync-error")).toBe(true);
    expect(rd(LOG)).toEqual([]);
  });

  it("a non-ok sessions response (tests fine) is 'Sync error' and merges nothing", async () => {
    const SYNC = await load();
    const real = globalThis.fetch.getMockImplementation();
    globalThis.fetch.mockImplementation(async (u, i) => (String(u) === "/api/sessions" && !i?.method ? json({}, false, 500) : real(u, i)));
    await SYNC.pull();
    expect(statusText()).toBe("Sync error");
    expect(events).not.toContain("ssl:data-updated");
  });

  it("a thrown network error says 'Sync error' online and 'Offline' offline", async () => {
    const SYNC = await load();
    globalThis.fetch.mockImplementationOnce(async () => { throw new Error("net"); });
    await SYNC.pull();
    expect(statusText()).toBe("Sync error");
    expect(attrs.has("data-sync-error")).toBe(true);
    online = false;
    globalThis.fetch.mockImplementationOnce(async () => { throw new Error("net"); });
    await SYNC.pull();
    expect(statusText()).toBe("Offline");
  });

  it("success: merges, says Synced, dispatches data-updated and clears syncing", async () => {
    const SYNC = await load();
    server.sessions = [entry("r")];
    server.tests = [{ date: "2026-10-01", v: { a: 1 } }];
    await SYNC.pull();
    expect(rd(LOG).map((e) => e.id)).toEqual(["r"]);
    expect(rd(TESTS)).toEqual([{ date: "2026-10-01", v: { a: 1 } }]);
    expect(statusText()).toBe("Synced");
    expect(events).toContain("ssl:data-updated");
    expect(events.filter((t) => t === "ssl:sync-state").length).toBeGreaterThanOrEqual(2);
    expect(attrs.has("data-syncing")).toBe(false);
    expect(statusEl.busy[statusEl.busy.length - 1]).toEqual(["data-busy", false]);
    expect(statusEl.busy).toContainEqual(["data-busy", true]);
  });

  it("shows 'Syncing…' with the busy attribute while the snapshot is in flight", async () => {
    const SYNC = await load();
    let during;
    server.onGetSessions = async () => { during = { text: statusText(), syncing: attrs.has("data-syncing") }; };
    await SYNC.pull();
    expect(during).toEqual({ text: "Syncing…", syncing: true });
  });

  it("a good pull clears a previous error flag when the queue is empty", async () => {
    const SYNC = await load();
    attrs.add("data-sync-error");
    await SYNC.pull();
    expect(attrs.has("data-sync-error")).toBe(false);
  });

  it("a pull whose own push fails still leaves the op queued and the flag raised", async () => {
    const SYNC = await load();
    server.postOk = false;
    SYNC.queueUpsertSession(entry("a"));
    await SYNC.pull();
    expect(rd(QUEUE)).toHaveLength(1);
    expect(attrs.has("data-sync-error")).toBe(true);
    expect(statusText()).toBe("Synced"); // pull itself succeeded
  });

  it("pull() returns one shared promise and allows a new run afterwards", async () => {
    const SYNC = await load();
    const p1 = SYNC.pull(), p2 = SYNC.pull();
    expect(p1).toBe(p2);
    await p1;
    const p3 = SYNC.pull();
    expect(p3).not.toBe(p1);
    await p3;
  });
});

describe("stale snapshot retry", () => {
  const bumpOnce = (SYNC, id, fn) => async () => { fn(); SYNC.queueUpsertSession(entry(id, { notes: "edited" })); };

  it("does not dispatch data-updated nor merge the stale snapshot, and retries up to 3 GETs", async () => {
    const SYNC = await load();
    store.set(LOG, JSON.stringify([entry("a", { notes: "local" })]));
    server.sessions = [entry("a", { notes: "STALE" })];
    server.postOk = false; // keep the edit queued so remote can't overwrite it
    let n = 0;
    const hook = async () => { n++; SYNC.queueUpsertSession(entry("a", { notes: "local" })); server.onGetSessions = hook; };
    server.onGetSessions = hook;
    await SYNC.pull();
    expect(n).toBe(3);
    expect(calls.filter((c) => c.method === "GET" && c.url === "/api/sessions")).toHaveLength(3);
    expect(rd(LOG)[0].notes).toBe("local");
    expect(events).not.toContain("ssl:data-updated");
    expect(statusText()).toBe("Will retry sync");
    expect(attrs.has("data-syncing")).toBe(false);
  });

  it("keeps syncing locked across a retry and unlocks once at the end", async () => {
    const SYNC = await load();
    const seen = [];
    let first = true;
    server.onGetSessions = async () => { seen.push(attrs.has("data-syncing")); if (first) { first = false; SYNC.queueUpsertSession(entry("a")); } };
    const orig = globalThis.fetch.getMockImplementation();
    await SYNC.pull();
    void orig;
    expect(seen[0]).toBe(true);
    expect(attrs.has("data-syncing")).toBe(false);
    // between attempts the lock was never dropped
    const syncStates = events.filter((t) => t === "ssl:sync-state").length;
    expect(syncStates).toBeGreaterThanOrEqual(2);
    expect(statusText()).toBe("Synced");
  });

  it("a delete made mid-flight also invalidates the snapshot", async () => {
    const SYNC = await load();
    store.set(LOG, JSON.stringify([entry("a")]));
    server.sessions = [entry("a")];
    server.onGetSessions = async () => {
      store.set(LOG, "[]");
      server.sessions = [];
      SYNC.queueDeleteSession("a");
    };
    await SYNC.pull();
    expect(rd(LOG)).toEqual([]);
    expect(calls.filter((c) => c.method === "GET" && c.url === "/api/sessions")).toHaveLength(2);
  });

  it("an edit to a test record mid-flight also invalidates the snapshot", async () => {
    const SYNC = await load();
    server.onGetSessions = async () => { SYNC.queueUpsertTest({ date: "2026-10-01", v: { a: 1 } }); };
    await SYNC.pull();
    expect(calls.filter((c) => c.method === "GET" && c.url === "/api/sessions")).toHaveLength(2);
  });

  it("a retry that succeeds on attempt 3 still merges", async () => {
    const SYNC = await load();
    server.sessions = [entry("r")];
    let n = 0;
    const hook = async () => { if (++n <= 2) { SYNC.queueUpsertTest({ date: "d" + n, v: {} }); server.onGetSessions = hook; } };
    server.onGetSessions = hook;
    await SYNC.pull();
    expect(calls.filter((c) => c.method === "GET" && c.url === "/api/sessions")).toHaveLength(3);
    expect(rd(LOG).map((e) => e.id)).toEqual(["r"]);
    expect(statusText()).toBe("Synced");
  });

  void bumpOnce;
});

describe("mergeSessions rules (via pull)", () => {
  it("remote wins for an id on both sides, replacing the whole entry", async () => {
    const SYNC = await load();
    store.set(LOG, JSON.stringify([entry("a", { notes: "local", extra: 1 })]));
    server.sessions = [entry("a", { notes: "remote" })];
    await SYNC.pull();
    expect(rd(LOG)).toEqual([entry("a", { notes: "remote" })]);
  });

  it("adds remote-only entries and keeps local-only ones, sorted by date", async () => {
    const SYNC = await load();
    store.set(LOG, JSON.stringify([entry("l1", { date: "2026-10-05" }), entry("l2", { date: "2026-09-01" })]));
    server.sessions = [entry("r1", { date: "2026-10-01" }), entry("r2", { date: "2026-11-01" })];
    await SYNC.pull();
    expect(rd(LOG).map((e) => e.id)).toEqual(["l2", "r1", "l1", "r2"]);
  });

  it("sorts strictly by date string (earlier first, later last)", async () => {
    const SYNC = await load();
    server.sessions = [entry("c", { date: "2026-03-01" }), entry("a", { date: "2026-01-01" }), entry("b", { date: "2026-02-01" })];
    await SYNC.pull();
    expect(rd(LOG).map((e) => e.id)).toEqual(["a", "b", "c"]);
    server.sessions = [entry("a", { date: "2026-01-01" }), entry("b", { date: "2026-02-01" }), entry("c", { date: "2026-03-01" })];
    await SYNC.pull();
    expect(rd(LOG).map((e) => e.id)).toEqual(["a", "b", "c"]);
  });

  it("keeps same-date entries in their existing relative order", async () => {
    const SYNC = await load();
    store.set(LOG, JSON.stringify([entry("x"), entry("y"), entry("z")]));
    server.sessions = [];
    await SYNC.pull();
    expect(rd(LOG).map((e) => e.id)).toEqual(["x", "y", "z"]);
  });

  it("a queued upsert protects only its own id; other remote entries still apply", async () => {
    const SYNC = await load();
    store.set(LOG, JSON.stringify([entry("a", { notes: "mine" }), entry("b", { notes: "old" })]));
    server.sessions = [entry("a", { notes: "theirs" }), entry("b", { notes: "new" })];
    server.postOk = false;
    SYNC.queueUpsertSession(entry("a", { notes: "mine" }));
    await SYNC.pull();
    const log = rd(LOG);
    expect(log.find((e) => e.id === "a").notes).toBe("mine");
    expect(log.find((e) => e.id === "b").notes).toBe("new");
  });

  it("a queued delete protects only its own id; a different remote entry still arrives", async () => {
    const SYNC = await load();
    server.sessions = [entry("gone"), entry("other", { date: "2026-10-02" })];
    server.postOk = false;
    SYNC.queueDeleteSession("gone");
    await SYNC.pull();
    expect(rd(LOG).map((e) => e.id)).toEqual(["other"]);
  });

  it("a queued test upsert does not shield sessions", async () => {
    const SYNC = await load();
    store.set(LOG, JSON.stringify([entry("a", { notes: "old" })]));
    server.sessions = [entry("a", { notes: "new" })];
    server.postOk = false;
    SYNC.queueUpsertTest({ date: "2026-10-01", v: {} });
    await SYNC.pull();
    expect(rd(LOG)[0].notes).toBe("new");
  });

  it("a queued delete for an id that also has a local copy removes nothing extra but blocks remote", async () => {
    const SYNC = await load();
    store.set(LOG, JSON.stringify([entry("a")]));
    server.sessions = [entry("a", { notes: "remote" })];
    server.postOk = false;
    SYNC.queueDeleteSession("a");
    await SYNC.pull();
    // remote must not overwrite while the delete is pending
    expect(rd(LOG)[0].notes).toBe("");
  });

  it("uses an empty local log when the stored value is corrupt", async () => {
    const SYNC = await load();
    store.set(LOG, "garbage{");
    server.sessions = [entry("r")];
    await SYNC.pull();
    expect(rd(LOG).map((e) => e.id)).toEqual(["r"]);
  });
});

describe("mergeTests rules (via pull)", () => {
  it("remote values overwrite same-key values but local-only keys survive", async () => {
    const SYNC = await load();
    store.set(TESTS, JSON.stringify([{ date: "2026-10-01", v: { a: 1, b: 2 } }]));
    server.tests = [{ date: "2026-10-01", v: { a: 9, c: 3 } }];
    await SYNC.pull();
    expect(rd(TESTS)).toEqual([{ date: "2026-10-01", v: { a: 9, b: 2, c: 3 } }]);
  });

  it("adds remote-only dates, keeps local-only dates, sorts by date", async () => {
    const SYNC = await load();
    store.set(TESTS, JSON.stringify([{ date: "2026-12-01", v: { a: 1 } }, { date: "2026-08-01", v: { a: 2 } }]));
    server.tests = [{ date: "2026-10-01", v: { a: 3 } }, { date: "2027-01-01", v: { a: 4 } }];
    await SYNC.pull();
    expect(rd(TESTS).map((t) => t.date)).toEqual(["2026-08-01", "2026-10-01", "2026-12-01", "2027-01-01"]);
  });

  it("sorts correctly when the input is in descending order too", async () => {
    const SYNC = await load();
    server.tests = [{ date: "2026-03-01", v: {} }, { date: "2026-02-01", v: {} }, { date: "2026-01-01", v: {} }];
    await SYNC.pull();
    expect(rd(TESTS).map((t) => t.date)).toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);
  });
});

describe("migration of pre-sync local data", () => {
  it("uploads local sessions and tests once, then marks migrated", async () => {
    store.set(LOG, JSON.stringify([entry("a"), entry("b")]));
    store.set(TESTS, JSON.stringify([{ date: "2026-10-01", v: { a: 1 } }]));
    const SYNC = await load({ migrated: false, settle: false });
    await SYNC.ready;
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts[0].url).toBe("/api/sessions");
    expect(posts[0].headers).toEqual({ "content-type": "application/json" });
    expect(posts[0].body).toEqual({ entries: [entry("a"), entry("b")] });
    expect(posts[1].url).toBe("/api/tests");
    expect(posts[1].headers).toEqual({ "content-type": "application/json" });
    expect(posts[1].body).toEqual({ records: [{ date: "2026-10-01", v: { a: 1 } }] });
    expect(store.get(MIGRATED)).toBe("true");
    // upload happens before the first pull's GET
    const firstGet = calls.findIndex((c) => c.method === "GET");
    expect(calls.findIndex((c) => c.method === "POST")).toBeLessThan(firstGet);
  });

  it("skips the uploads (but still marks migrated) when there is nothing local", async () => {
    const SYNC = await load({ migrated: false, settle: false });
    await SYNC.ready;
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(store.get(MIGRATED)).toBe("true");
  });

  it("only uploads sessions when there are no tests, and vice versa", async () => {
    store.set(LOG, JSON.stringify([entry("a")]));
    let SYNC = await load({ migrated: false, settle: false });
    await SYNC.ready;
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual(["/api/sessions"]);
    store.clear(); calls.length = 0;
    store.set(TESTS, JSON.stringify([{ date: "d", v: {} }]));
    SYNC = await load({ migrated: false, settle: false });
    await SYNC.ready;
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual(["/api/tests"]);
  });

  it("does nothing when already migrated", async () => {
    store.set(LOG, JSON.stringify([entry("a")]));
    const SYNC = await load({ migrated: true, settle: false });
    await SYNC.ready;
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("does not mark migrated if the sessions upload is rejected, and skips the tests upload", async () => {
    store.set(LOG, JSON.stringify([entry("a")]));
    store.set(TESTS, JSON.stringify([{ date: "d", v: {} }]));
    server.postOk = false;
    const SYNC = await load({ migrated: false, settle: false });
    await SYNC.ready;
    expect(store.has(MIGRATED)).toBe(false);
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual(["/api/sessions"]);
  });

  it("does not mark migrated if the tests upload is rejected", async () => {
    store.set(TESTS, JSON.stringify([{ date: "d", v: {} }]));
    server.postOk = false;
    const SYNC = await load({ migrated: false, settle: false });
    await SYNC.ready;
    expect(store.has(MIGRATED)).toBe(false);
  });

  it("does not mark migrated when the network throws, and still completes startup", async () => {
    store.set(LOG, JSON.stringify([entry("a")]));
    server.postOk = false; server.postStatus = 0;
    const SYNC = await load({ migrated: false, settle: false });
    await expect(SYNC.ready).resolves.toBeUndefined();
    expect(store.has(MIGRATED)).toBe(false);
    // local data is untouched
    expect(rd(LOG).map((e) => e.id)).toEqual(["a"]);
  });

  it("retries the migration on the next load", async () => {
    store.set(LOG, JSON.stringify([entry("a")]));
    server.postOk = false;
    let SYNC = await load({ migrated: false, settle: false });
    await SYNC.ready;
    expect(store.has(MIGRATED)).toBe(false);
    server.postOk = true; calls.length = 0;
    SYNC = await load({ migrated: false, settle: false });
    await SYNC.ready;
    expect(store.get(MIGRATED)).toBe("true");
    expect(calls.some((c) => c.method === "POST" && c.body.entries)).toBe(true);
  });

  it("startup runs a pull after migration (data arrives, status Synced)", async () => {
    server.sessions = [entry("r")];
    const SYNC = await load({ migrated: true, settle: false });
    await SYNC.ready;
    expect(rd(LOG).map((e) => e.id)).toEqual(["r"]);
    expect(statusText()).toBe("Synced");
  });

  it("startup flushes a queue left over from a previous session", async () => {
    store.set(QUEUE, JSON.stringify([{ type: "upsertSession", entry: entry("left") }]));
    const SYNC = await load({ migrated: true, settle: false });
    await SYNC.ready;
    expect(calls.some((c) => c.method === "POST" && c.body.id === "left")).toBe(true);
    expect(rd(QUEUE)).toEqual([]);
  });
});

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("lifecycle triggers", () => {
  it("the online event pushes the queue and pulls", async () => {
    await load();
    store.set(QUEUE, JSON.stringify([{ type: "deleteSession", id: "q" }]));
    listeners.online();
    await tick();
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
    expect(calls.some((c) => c.method === "GET" && c.url === "/api/sessions")).toBe(true);
    expect(rd(QUEUE)).toEqual([]);
  });

  it("becoming visible pushes the queue and pulls", async () => {
    await load();
    store.set(QUEUE, JSON.stringify([{ type: "deleteSession", id: "q" }]));
    globalThis.document.visibilityState = "visible";
    docListeners.visibilitychange();
    await tick();
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
    expect(calls.some((c) => c.method === "GET" && c.url === "/api/sessions")).toBe(true);
  });

  it("going hidden does nothing", async () => {
    await load();
    globalThis.document.visibilityState = "hidden";
    docListeners.visibilitychange();
    await tick();
    expect(calls).toHaveLength(0);
  });

  it("works without a #syncStatus element", async () => {
    globalThis.document.getElementById = () => null;
    const SYNC = await load();
    server.sessions = [entry("r")];
    await SYNC.pull();
    expect(rd(LOG).map((e) => e.id)).toEqual(["r"]);
  });
});

describe("misc behavior", () => {
  it("a queued op is sent without anyone calling flush()", async () => {
    const SYNC = await load();
    SYNC.queueUpsertSession(entry("auto"));
    await tick();
    expect(calls.some((c) => c.method === "POST" && c.body.id === "auto")).toBe(true);
    expect(rd(QUEUE)).toEqual([]);
  });

  it("with no stored queue the queue becomes exactly the new op", async () => {
    const SYNC = await load();
    store.delete(QUEUE);
    server.postOk = false;
    SYNC.queueDeleteSession("x");
    await SYNC.flush();
    expect(rd(QUEUE)).toEqual([{ type: "deleteSession", id: "x" }]);
  });

  it("with no stored queue flush sends nothing and writes nothing", async () => {
    const SYNC = await load();
    store.delete(QUEUE);
    await SYNC.flush();
    expect(calls).toHaveLength(0);
    expect(store.has(QUEUE)).toBe(false);
  });

  it("an unknown op type is dropped without any request", async () => {
    const SYNC = await load();
    store.set(QUEUE, JSON.stringify([{ type: "mystery" }]));
    await SYNC.flush();
    expect(calls).toHaveLength(0);
    expect(rd(QUEUE)).toEqual([]);
  });

  it("the status already reads 'Syncing…' while a pull's own push is in flight", async () => {
    const SYNC = await load();
    SYNC.queueUpsertSession(entry("a"));
    await SYNC.flush();
    store.set(QUEUE, JSON.stringify([{ type: "upsertSession", entry: entry("b") }]));
    let seen;
    server.onPost = async () => { seen = statusText(); };
    await SYNC.pull();
    expect(seen).toBe("Syncing…");
  });

  it("a 401 on DELETE or test POST reads 'Signed out'", async () => {
    const SYNC = await load();
    server.postOk = false; server.postStatus = 401;
    store.set(QUEUE, JSON.stringify([{ type: "deleteSession", id: "x" }]));
    await SYNC.flush();
    expect(statusText()).toBe("Signed out");
    statusEl.textContent = "";
    store.set(QUEUE, JSON.stringify([{ type: "upsertTest", record: { date: "d", v: {} } }]));
    await SYNC.flush();
    expect(statusText()).toBe("Signed out");
  });

  it("a stale-retry pull releases the sync lock exactly once (no extra sync-state event)", async () => {
    const SYNC = await load();
    let first = true;
    server.onGetSessions = async () => { if (first) { first = false; SYNC.queueUpsertTest({ date: "d", v: {} }); } };
    await SYNC.pull();
    // lock on (attempt 1), lock on (retry), lock off (end); the queued op's flush
    // succeeds without touching the error flag.
    expect(events.filter((t) => t === "ssl:sync-state")).toHaveLength(3);
  });

  it("does not throw when localStorage rejects writes (quota)", async () => {
    const SYNC = await load();
    globalThis.localStorage.setItem = () => { throw new Error("QuotaExceeded"); };
    expect(() => SYNC.queueUpsertSession(entry("a"))).not.toThrow();
    await SYNC.flush();
    server.sessions = [entry("r")];
    await expect(SYNC.pull()).resolves.toBeUndefined();
  });

  it("session merge ordering is stable and correct for every permutation of duplicate dates", async () => {
    const SYNC = await load();
    const base = [
      entry("a", { date: "2026-01-01" }), entry("b", { date: "2026-01-02" }),
      entry("c", { date: "2026-01-02" }), entry("d", { date: "2026-01-03" }), entry("e", { date: "2026-01-01" }),
    ];
    const perms = (arr) => (arr.length < 2 ? [arr] : arr.flatMap((x, i) => perms([...arr.slice(0, i), ...arr.slice(i + 1)]).map((p) => [x, ...p])));
    for (const p of perms(base)) {
      store.set(LOG, JSON.stringify(p));
      server.sessions = [];
      await SYNC.pull();
      const expected = p.map((e, i) => [e, i]).sort((x, y) => (x[0].date < y[0].date ? -1 : x[0].date > y[0].date ? 1 : x[1] - y[1])).map((x) => x[0].id);
      expect(rd(LOG).map((e) => e.id)).toEqual(expected);
    }
  });
});
