// Pure interpreter for the generalized program schema (see PLANNING.md).
// Takes `content` explicitly -- no globals, no DOM -- so the same module runs
// in the browser and in tests. Not wired into the live UI yet (see
// PLANNING.md Phase A2/B): this exists purely to be proven equivalent to the
// current ski-specific app.js logic before any real program data migrates.

export function parseISO(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

const MS_PER_DAY = 864e5;

// Cumulative walk over periods, since a period's lengthDays can vary --
// NOT the old fixed "divide by 7" math, which assumed every week was 7 days.
function periodOffsets(content) {
  let offset = 0;
  return content.periods.map((p) => {
    const dayOffsetStart = offset;
    offset += p.lengthDays;
    return { ...p, dayOffsetStart, dayOffsetEnd: offset };
  });
}

export function periodStart(content, n) {
  const p = periodOffsets(content).find((x) => x.n === n);
  if (!p) return null;
  const base = parseISO(content.startDate);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + p.dayOffsetStart);
}

export function periodEnd(content, n) {
  const p = periodOffsets(content).find((x) => x.n === n);
  if (!p) return null;
  const base = parseISO(content.startDate);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + p.dayOffsetEnd - 1);
}

// Returns a period number, or "ongoing" once every period has elapsed.
export function currentPeriod(content, now = new Date()) {
  const base = parseISO(content.startDate);
  // Whole calendar days between local dates. Raw millisecond math is off by an
  // hour either side of a DST change (a day is 23h or 25h), which flipped the
  // week early on the last night of a week.
  const days = Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(base.getFullYear(), base.getMonth(), base.getDate())) / MS_PER_DAY);
  if (days < 0) return content.periods[0]?.n ?? null;
  const hit = periodOffsets(content).find((p) => days >= p.dayOffsetStart && days < p.dayOffsetEnd);
  return hit ? hit.n : "ongoing";
}

// What to open on: the present (calendar) week, at its first unlogged session.
// Earlier weeks are never auto-selected (tap their chip to fill one in), and a
// session logged out of order (e.g. only the last one) doesn't hide the ones
// before it. If the present week is fully logged, move forward to the next
// period with something left; if everything ahead is done, stay on the present
// week's first session. `log` entries carry { week, key } where week may use
// the app's "S" sentinel for the ongoing phase. Returns the engine's period
// ("ongoing" for in-season) and a session key.
export function nextUp(content, log, now = new Date()) {
  const cp = currentPeriod(content, now);
  const hasOngoing = content.ongoingPeriod || content.sessionTemplates.some((t) => t.scope?.type === "ongoing");
  const order = content.periods.map((p) => p.n);
  if (hasOngoing) order.push("ongoing");
  if (!order.length) return { week: cp, key: null };
  const norm = (w) => (w === "S" ? "ongoing" : w);
  const done = (n) => new Set(log.filter((e) => norm(e.week) === n).map((e) => e.key));
  const start = Math.max(0, order.indexOf(cp));
  for (let i = start; i < order.length; i++) {
    const d = done(order[i]);
    // Daily sessions repeat all week, so they never decide what's "next".
    const key = sessionKeysFor(content, order[i]).find((k) => !d.has(k) && !content.sessionTemplates.some((t) => t.daily && t.key === k && templateAppliesTo(t, order[i])));
    if (key) return { week: order[i], key };
  }
  return { week: order[start], key: sessionKeysFor(content, order[start])[0] ?? null };
}

// The lift behind an exercise name, so "RFESS", "RFESS, 3 s lower" and
// "RFESS 8RM (lb per DB)" all count as the same movement when looking up what
// you lifted last time. Lowercases, drops parentheticals and anything after a
// comma, and removes "8RM"-style test markers.
export function baseExerciseName(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .split(",")[0]
    .replace(/\b\d+\s*rm\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Most recent logged set for an exercise (heaviest set of its latest session).
// Matches the exact name first, then the base name -- so pairing an exercise
// into a superset or a program renaming a variant doesn't lose its history.
// (Not the video key: different movements share a video.)
// Returns { date, set, name } or null.
export function findLastLogged(log, name, excludeId = null) {
  const base = baseExerciseName(name);
  const rank = (it) => (it.name === name ? 2 : base && baseExerciseName(it.name) === base ? 1 : 0);
  for (let j = log.length - 1; j >= 0; j--) {
    const e = log[j];
    if (e.id === excludeId) continue;
    let best = null;
    for (const it of e.items) {
      const r = rank(it);
      if (!r || (best && best.r >= r)) continue;
      const done = it.sets.filter((x) => x.load || x.reps);
      if (done.length) best = { r, it, done };
    }
    if (!best) continue;
    const top = best.done.reduce((a, b) => ((+b.load || 0) > (+a.load || 0) ? b : a));
    return { date: e.date, set: top, name: best.it.name };
  }
  return null;
}

export function periodMeta(content, n) {
  return content.periods.find((p) => p.n === n) || null;
}

export function periodLabel(n) {
  return n === "ongoing" ? "In-season" : `Week ${n}`;
}

export function periodPhase(content, n) {
  if (n === "ongoing") return content.ongoingPeriod?.phase || "";
  return periodMeta(content, n)?.phase || "";
}

function templateAppliesTo(template, n) {
  if (n === "ongoing") return template.scope.type === "ongoing";
  if (template.scope.type === "period") return template.scope.n === n;
  if (template.scope.type === "periodRange") return template.scope.periods.includes(n);
  return false;
}

export function sessionKeysFor(content, n) {
  return content.sessionTemplates.filter((t) => templateAppliesTo(t, n)).map((t) => t.key);
}

// rx is either a fixed string, or an object keyed by period number (as a
// string, since JSON object keys are always strings) for a recurring
// template's per-period variant. Returns null if this period is skipped.
function resolveRx(rx, n) {
  if (rx == null) return ""; // no prescription authored: still a loggable exercise
  if (typeof rx === "string") return rx;
  const v = rx[String(n)];
  return v === undefined ? null : v;
}

function parseRx(rx, o) {
  rx = rx || "";
  const r = { sets: 1, reps: "", pct: o.pct || null };
  let m;
  if ((m = rx.match(/^(\d+)\s*×\s*(\d+)/))) {
    r.sets = +m[1];
    r.reps = m[2];
  } else if ((m = rx.match(/^(\d+)\s*×/))) {
    r.sets = +m[1];
  } else if ((m = rx.match(/(\d+)\s*rounds?/))) {
    r.sets = +m[1];
  }
  if ((m = rx.match(/@\s*([\d.]+)%/))) r.pct = +m[1] / 100;
  return r;
}

export function getSession(content, n, key) {
  const template = content.sessionTemplates.find((t) => t.key === key && templateAppliesTo(t, n));
  if (!template) return null;
  const items = template.items
    .map(({ name, rx, options }) => [name, resolveRx(rx, n), options || {}])
    .filter(([, rx]) => rx != null)
    .map(([name, rx, o], i) => Object.assign({ i, name, rx }, o, parseRx(rx, o)));
  const deload = n !== "ongoing" && !!periodMeta(content, n)?.deload;
  return {
    id: `p${n}-${key}`,
    period: n,
    key,
    title: template.title || template.key,
    shortLabel: template.shortLabel || key,
    items,
    isTest: !!template.isTest,
    daily: !!template.daily,
    noWarmupSpikes: !!template.noWarmupSpikes || deload,
    warmupTemplate: template.warmupTemplate ?? null,
    testDayNote: template.testDayNote ?? null,
  };
}
