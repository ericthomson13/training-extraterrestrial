// Pure program-content edits that the UI offers as one-tap actions (see
// "Adjust my schedule" on the Start tab). Same shape as programEngine.js:
// content in, content out, no globals -- the browser uses it to preview and
// the server (functions/api/programs/[id]/adjust.js) uses the very same
// code to produce the authoritative result, so the two can't disagree.
import { currentPeriod, periodEnd, periodMeta } from "./programEngine.js";

export class RepeatError extends Error {}

const pad = (n) => String(n).padStart(2, "0");
const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (iso, days) => {
  const [y, m, d] = iso.split("-").map(Number);
  return isoOf(new Date(y, m - 1, d + days));
};
const clone = (x) => JSON.parse(JSON.stringify(x));

function appliesTo(t, n) {
  if (t.scope.type === "period") return t.scope.n === n;
  if (t.scope.type === "periodRange") return t.scope.periods.includes(n);
  return false;
}

// Move every per-period reference past the insertion point up by one.
const bump = (n, after) => (n > after ? n + 1 : n);

function bumpRx(rx, after) {
  if (!rx || typeof rx !== "object") return rx;
  const out = {};
  for (const [k, v] of Object.entries(rx)) out[String(bump(Number(k), after))] = v;
  return out;
}

// The rx a period-scoped copy needs: a recurring template's per-period map
// collapses to the one string that applied in the source period.
function resolveRx(rx, n) {
  if (rx == null || typeof rx === "string") return rx;
  const v = rx[String(n)];
  return v === undefined ? null : v;
}

/**
 * What the schedule-adjust actions can work with right now. `current` is the
 * week happening now. Everything before it is locked history (updates can't
 * touch it), everything after is open. Repeats go right after `current`.
 */
export function repeatOptions(content, now = new Date()) {
  const cp = currentPeriod(content, now);
  if (cp === "ongoing") return { ok: false, reason: "Every numbered week of this program has already happened, so there's nothing left to adjust." };
  const sources = content.periods
    .filter((p) => p.n <= cp)
    .map((p) => ({
      n: p.n,
      phase: p.phase,
      sessions: content.sessionTemplates.filter((t) => !t.daily && appliesTo(t, p.n)).map((t) => ({ key: t.key, title: t.title || t.key })),
    }))
    .filter((s) => s.sessions.length);
  // Weeks a session can be copied into: this one and every later one.
  const targets = content.periods.filter((p) => p.n >= cp).map((p) => ({ n: p.n, phase: p.phase }));
  const upcoming = content.periods.filter((p) => p.n > cp).map((p) => ({ n: p.n, phase: p.phase }));
  const next = upcoming.length ? upcoming[0].n : null;
  return { ok: true, current: cp, next, sources, targets, upcoming };
}

function pickSource(content, cp, source, keys) {
  if (!Number.isInteger(source) || !periodMeta(content, source)) throw new RepeatError(`Week ${source} doesn't exist in this program.`);
  if (source > cp) throw new RepeatError(`Week ${source} hasn't started yet, so it can't be missed or repeated.`);
  // Daily sessions can't be "missed", so they're never repeated or made up.
  const srcTemplates = content.sessionTemplates.filter((t) => !t.daily && appliesTo(t, source));
  if (keys != null) {
    const missing = keys.filter((k) => !srcTemplates.some((t) => t.key === k));
    if (missing.length) throw new RepeatError(`Week ${source} has no session ${missing.join(", ")}.`);
  }
  const wanted = keys == null ? srcTemplates : srcTemplates.filter((t) => keys.includes(t.key));
  if (!wanted.length) throw new RepeatError(`Week ${source} has no sessions to copy.`);
  return { srcTemplates, wanted };
}

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

/**
 * Insert a copy of `source` (all of it, or just `keys`) as a new week right
 * after the current one. Every later week, session range and the in-season
 * start move back by the new week's length.
 */
export function repeatWeek(content, { source, keys = null, now = new Date() } = {}) {
  const opts = repeatOptions(content, now);
  if (!opts.ok) throw new RepeatError(opts.reason);
  const cp = opts.current;
  const { srcTemplates, wanted } = pickSource(content, cp, source, keys);
  const names = wanted.map((t) => t.key).join(", ");
  const out = clone(content);

  const at = cp + 1;
  const srcMeta = periodMeta(content, source);
  const newMeta = { ...clone(srcMeta), n: at };
  out.periods = [...out.periods.map((p) => ({ ...p, n: bump(p.n, cp) })), newMeta].sort((a, b) => a.n - b.n);
  if (out.ongoingPeriod?.startDate) out.ongoingPeriod.startDate = addDays(out.ongoingPeriod.startDate, newMeta.lengthDays);

  const wantedSet = new Set(wanted);
  const next = [];
  content.sessionTemplates.forEach((orig, i) => {
    const t = out.sessionTemplates[i];
    if (t.scope.type === "period") t.scope.n = bump(t.scope.n, cp);
    else if (t.scope.type === "periodRange") {
      t.scope.periods = t.scope.periods.map((n) => bump(n, cp));
      t.items.forEach((it) => { if (it.rx && typeof it.rx === "object") it.rx = bumpRx(it.rx, cp); });
    }
    next.push(t);
    // The new week also carries on whatever is being done daily right now.
    if (!wantedSet.has(orig) && !(orig.daily && appliesTo(orig, cp))) return;
    if (orig.scope.type === "period") {
      const copy = clone(orig);
      copy.scope = { type: "period", n: at };
      next.push(copy);
    } else {
      // Recurring template: the new week joins its range and borrows the
      // source week's per-week prescription.
      t.scope.periods = [...t.scope.periods, at].sort((a, b) => a - b);
      t.items.forEach((it) => {
        if (it.rx && typeof it.rx === "object") {
          const v = it.rx[String(source)];
          if (v !== undefined) it.rx[String(at)] = v;
        }
      });
    }
  });
  out.sessionTemplates = next;

  const partial = keys != null && wanted.length < srcTemplates.length;
  const moved = out.periods.filter((p) => p.n > at).length;
  const shift = newMeta.lengthDays;
  const lines = [
    partial ? `New week ${at} repeats just ${names} from week ${source}.` : `New week ${at} repeats all of week ${source} (${names}).`,
    moved ? `Weeks ${at + 1}–${at + moved} are the old weeks ${at}–${at + moved - 1}, ${shift} days later.` : "No later numbered weeks to move.",
  ];
  if (out.ongoingPeriod?.startDate) lines.push(`In-season now starts ${out.ongoingPeriod.startDate} (was ${content.ongoingPeriod.startDate}).`);
  return {
    content: out,
    summary: partial
      ? `Week ${source} sessions ${names} repeated as new week ${at}; later weeks and in-season start pushed back ${shift} days`
      : `Week ${source} repeated as new week ${at}; later weeks and in-season start pushed back ${shift} days`,
    lines,
  };
}

/**
 * Make-up sessions: copy `keys` from `source` into an open week (this one or
 * any later one) as extra sessions. Nothing else moves, the original stays
 * where it was.
 */
export function copySessions(content, { source, keys, target, now = new Date() } = {}) {
  const opts = repeatOptions(content, now);
  if (!opts.ok) throw new RepeatError(opts.reason);
  if (!Array.isArray(keys) || !keys.length) throw new RepeatError("Pick at least one session to copy.");
  const { wanted } = pickSource(content, opts.current, source, keys);
  if (!opts.targets.some((t) => t.n === target)) throw new RepeatError(`Week ${target} isn't open to changes. Pick this week or a later one.`);
  if (target === source) throw new RepeatError("Pick a different week to add these to.");
  const out = clone(content);
  const taken = new Set(out.sessionTemplates.filter((t) => appliesTo(t, target)).map((t) => t.key));
  const added = [];
  for (const t of wanted) {
    let key = `${t.key}R`;
    for (let i = 2; taken.has(key); i++) key = `${t.key}R${i}`;
    taken.add(key);
    const copy = clone(t);
    copy.key = key;
    copy.title = `${t.title || t.key} (repeat of week ${source})`;
    copy.shortLabel = `${t.shortLabel || t.key} repeat`;
    copy.scope = { type: "period", n: target };
    copy.items = copy.items.map((it) => ({ ...it, rx: resolveRx(it.rx, source) })).filter((it) => it.rx !== null);
    out.sessionTemplates.push(copy);
    added.push(key);
  }
  const names = wanted.map((t) => t.key).join(", ");
  return {
    content: out,
    summary: `Added week ${source} ${plural(wanted.length, "session")} ${names} to week ${target} as ${added.join(", ")}`,
    lines: [`Week ${target} gains ${plural(added.length, "extra session")}: ${added.join(", ")} (copies of week ${source} ${names}).`, "Nothing else moves."],
  };
}

/**
 * Pause: stretch the current week by `days`, so every later week and the
 * in-season start move back that many days. (An empty "rest week" would
 * break the session view, and a longer current week means the same thing:
 * you have longer to get this week's work done before the plan moves on.)
 */
export function pauseSchedule(content, { days, now = new Date() } = {}) {
  const opts = repeatOptions(content, now);
  if (!opts.ok) throw new RepeatError(opts.reason);
  if (!Number.isInteger(days) || days < 1 || days > 60) throw new RepeatError("Pause for between 1 and 60 days.");
  const cp = opts.current;
  const out = clone(content);
  const p = out.periods.find((x) => x.n === cp);
  p.lengthDays += days;
  if (out.ongoingPeriod?.startDate) out.ongoingPeriod.startDate = addDays(out.ongoingPeriod.startDate, days);
  const later = out.periods.filter((x) => x.n > cp).length;
  const lines = [
    `Week ${cp} now runs ${p.lengthDays} days instead of ${p.lengthDays - days} (until ${isoOf(periodEnd(out, cp))}).`,
    later ? `Weeks ${cp + 1}–${cp + later} start ${days} days later; their sessions don't change.` : "No later numbered weeks to move.",
  ];
  if (out.ongoingPeriod?.startDate) lines.push(`In-season now starts ${out.ongoingPeriod.startDate} (was ${content.ongoingPeriod.startDate}).`);
  return { content: out, summary: `Schedule paused: week ${cp} extended by ${plural(days, "day")}; later weeks and in-season start pushed back`, lines };
}

/**
 * Skip an upcoming week (e.g. travel, or an unneeded deload): remove it and
 * pull every later week, session range and the in-season start forward.
 */
export function skipWeek(content, { week, now = new Date() } = {}) {
  const opts = repeatOptions(content, now);
  if (!opts.ok) throw new RepeatError(opts.reason);
  if (!opts.upcoming.some((u) => u.n === week)) throw new RepeatError(`Week ${week} can't be skipped. Only weeks that haven't started yet can be.`);
  const out = clone(content);
  const gone = periodMeta(content, week);
  const down = (n) => (n > week ? n - 1 : n);
  out.periods = out.periods.filter((p) => p.n !== week).map((p) => ({ ...p, n: down(p.n) }));
  if (out.ongoingPeriod?.startDate) out.ongoingPeriod.startDate = addDays(out.ongoingPeriod.startDate, -gone.lengthDays);
  const kept = [];
  for (const t of out.sessionTemplates) {
    if (t.scope.type === "period") {
      if (t.scope.n === week) continue;
      t.scope.n = down(t.scope.n);
    } else if (t.scope.type === "periodRange") {
      t.scope.periods = t.scope.periods.filter((n) => n !== week).map(down);
      if (!t.scope.periods.length) continue;
      t.items.forEach((it) => {
        if (it.rx && typeof it.rx === "object") {
          const o = {};
          for (const [k, v] of Object.entries(it.rx)) if (Number(k) !== week) o[String(down(Number(k)))] = v;
          it.rx = o;
        }
      });
    }
    kept.push(t);
  }
  out.sessionTemplates = kept;
  const after = out.periods.filter((p) => p.n >= week).length;
  const lines = [
    `Week ${week} (${gone.phase}) is removed from the plan.`,
    after ? `Weeks ${week + 1}–${week + after} become ${week}–${week + after - 1}, ${gone.lengthDays} days earlier.` : "No later numbered weeks to move.",
  ];
  if (out.ongoingPeriod?.startDate) lines.push(`In-season now starts ${out.ongoingPeriod.startDate} (was ${content.ongoingPeriod.startDate}).`);
  return { content: out, summary: `Week ${week} (${gone.phase}) skipped; later weeks and in-season start pulled forward ${gone.lengthDays} days`, lines };
}

export const ACTIONS = ["repeat-week", "copy-sessions", "pause", "skip-week"];

// Single entry point shared by the browser preview and the server endpoint.
export function applyAdjustment(content, { action, ...params } = {}, now = new Date()) {
  // The wire format says `sessions`; the functions say `keys`.
  const { sessions, ...rest } = params;
  const p = { ...rest, keys: rest.keys ?? sessions ?? null, now };
  switch (action) {
    case "repeat-week": return repeatWeek(content, p);
    case "copy-sessions": return copySessions(content, p);
    case "pause": return pauseSchedule(content, p);
    case "skip-week": return skipWeek(content, p);
    default: throw new RepeatError(`Unknown action '${action}'.`);
  }
}

/**
 * Drafts (in-progress, unsaved sessions) live in localStorage under
 * `ssl:draft:w<week>-<key>`. When weeks renumber, move them with their week so
 * an old week's half-finished draft never shows up as progress in a repeated
 * week. `shift` is { after, delta }: weeks > after move by delta (a skipped
 * week itself, when delta < 0, has its draft dropped: new === null).
 * Returns [[oldKey, newKey|null]] for the keys that change.
 */
export function shiftDraftKeys(keys, shift) {
  if (!shift) return [];
  const out = [];
  for (const k of keys) {
    const m = /^ssl:draft:w(\d+)-(.+)$/.exec(k);
    if (!m) continue;
    const w = Number(m[1]);
    if (shift.delta < 0 && w === shift.after) out.push([k, null]);
    else if (w > shift.after) out.push([k, `ssl:draft:w${w + shift.delta}-${m[2]}`]);
  }
  return out;
}
