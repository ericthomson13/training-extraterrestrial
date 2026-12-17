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
