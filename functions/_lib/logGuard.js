import { currentPeriod } from "../../public/programEngine.js";

// Logged entries are keyed by the week NUMBER they were logged under (and
// sessionId `w<n>-<key>`). Repeating or skipping a week renumbers every later
// week, but never the log, so an entry logged ahead of the calendar would
// silently end up pointing at a different week. Until entries can be
// renumbered, those edits are refused when any exist.
// Returns the sorted numeric weeks after the current one that already have entries.
export function loggedAheadWeeks(content, log, now = new Date()) {
  const cp = currentPeriod(content, now);
  if (cp === "ongoing" || cp == null) return [];
  return [...new Set(log.map((e) => e.week).filter((w) => Number.isInteger(w) && w > cp))].sort((a, b) => a - b);
}

export function loggedAheadMessage(weeks) {
  const list = weeks.length === 1 ? `week ${weeks[0]}` : `weeks ${weeks.join(", ")}`;
  return `You've already logged sessions in ${list}, which is ahead of the calendar. Changing the number of weeks would point those entries at the wrong week, so delete them first (or adjust after the calendar catches up).`;
}

// Edits that insert/remove a numbered week renumber later weeks.
export const RENUMBERING_ACTIONS = ["repeat-week", "skip-week"];
export const renumbers = (a, b) => a.periods.length !== b.periods.length;

// Re-point already-logged entries at the week they now belong to when an edit
// renumbers weeks, so a session logged ahead of the calendar stays attached to
// its own session instead of whatever lands on that number.
//   repeat-week: every numbered week after the current one moves up 1.
//   skip-week W: weeks after W move down 1; entries IN W have nowhere to go,
//                so the skip is refused (`blocked`).
// Returns { blocked: string|null, updates: [{ id, week, sessionId, from }] }.
// `from` carries the old week/sessionId so a failed save can be rolled back.
export function planLogRemap(action, content, log, { week } = {}, now = new Date()) {
  const cp = currentPeriod(content, now);
  const none = { blocked: null, updates: [] };
  if (cp === "ongoing" || cp == null) return none;
  let shift;
  if (action === "repeat-week") shift = (w) => (w > cp ? w + 1 : w);
  else if (action === "skip-week") {
    if (log.some((e) => e.week === week)) return { blocked: `You've already logged sessions in week ${week}, so it can't be skipped. To redo that week, use Repeat a week instead.`, updates: [] };
    shift = (w) => (w > week ? w - 1 : w);
  } else return none;
  const shift_ = action === "repeat-week" ? { after: cp, delta: 1 } : { after: week, delta: -1 };
  const updates = [];
  for (const e of log) {
    if (!Number.isInteger(e.week)) continue;
    const next = shift(e.week);
    if (next === e.week) continue;
    updates.push({
      id: e.id,
      week: next,
      sessionId: typeof e.sessionId === "string" ? e.sessionId.replace(/^w\d+-/, `w${next}-`) : undefined,
      from: { week: e.week, sessionId: e.sessionId },
    });
  }
  return { blocked: null, updates, shift: shift_ };
}
