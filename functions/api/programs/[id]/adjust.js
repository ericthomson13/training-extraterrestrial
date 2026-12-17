import { addProgramVersion, getLatestVersion, getProgramOwner, listSessions, remapSessionWeeks } from "../../../_lib/db.js";
import { validateProgram } from "../../../_lib/programValidator.js";
import { findUpdateViolations } from "../../../_lib/programLock.js";
import { planLogRemap } from "../../../_lib/logGuard.js";
import { ACTIONS, RepeatError, applyAdjustment } from "../../../../public/programEdit.js";

// Schedule adjustments (repeat a week, copy make-up sessions, pause, skip a
// week): derives a new program version from the latest one
// (see public/programEdit.js) rather than accepting client-built content, so
// the client can only ask for this one well-defined edit. Always appends a
// version -- nothing is overwritten -- so it can be reverted (revert.js).
export async function onRequestPost(context) {
  const programId = context.params.id;
  const owner = await getProgramOwner(context.env.DB, programId);
  if (owner !== context.data.userEmail) return Response.json({ error: "Program not found" }, { status: 404 });

  let body;
  try { body = await context.request.json(); } catch (e) { return Response.json({ error: "Invalid JSON body" }, { status: 400 }); }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return Response.json({ error: "Request body must be a JSON object" }, { status: 400 });
  if (!ACTIONS.includes(body.action)) return Response.json({ error: `action must be one of ${ACTIONS.join(", ")}` }, { status: 400 });
  const { action, source, sessions, target, days, week } = body;
  const ints = { source, target, days, week };
  for (const [k, v] of Object.entries(ints)) if (v !== undefined && !Number.isInteger(v)) return Response.json({ error: `${k} must be a whole number` }, { status: 400 });
  if (sessions != null && (!Array.isArray(sessions) || !sessions.length || sessions.some((k) => typeof k !== "string"))) {
    return Response.json({ error: "sessions must be a non-empty array of session keys, or omitted for the whole week" }, { status: 400 });
  }

  const previous = await getLatestVersion(context.env.DB, programId);
  if (!previous) return Response.json({ error: "Program not found" }, { status: 404 });

  let result;
  try {
    result = applyAdjustment(previous, { action, source, keys: sessions ?? null, target, days, week });
  } catch (e) {
    if (e instanceof RepeatError) return Response.json({ error: e.message }, { status: 422 });
    throw e;
  }

  // Belt and braces: the edit must itself be a valid program and must not
  // touch weeks that already happened.
  const { errors } = validateProgram(result.content);
  const lockErrors = findUpdateViolations(previous, result.content);
  if (errors.length || lockErrors.length) {
    return Response.json({ error: "That change would produce an invalid program", details: [...errors, ...lockErrors] }, { status: 422 });
  }

  // Keep logged entries attached to their own sessions when weeks renumber.
  const plan = planLogRemap(action, previous, await listSessions(context.env.DB, context.data.userEmail), { week });
  if (plan.blocked) return Response.json({ error: plan.blocked }, { status: 422 });
  try {
    await remapSessionWeeks(context.env.DB, context.data.userEmail, plan.updates);
  } catch (e) {
    return Response.json({ error: "Could not save the change" }, { status: 500 });
  }

  try {
    const saved = await addProgramVersion(context.env.DB, programId, { content: result.content, changeSummary: result.summary });
    return Response.json({ ok: true, ...saved, summary: result.summary, lines: result.lines, weekShift: plan.shift ?? null }, { status: 201 });
  } catch (e) {
    // Roll the log back so it still matches the (unchanged) program.
    try {
      await remapSessionWeeks(context.env.DB, context.data.userEmail, plan.updates.map((u) => ({ id: u.id, week: u.from.week, sessionId: u.from.sessionId })));
    } catch (e2) { /* nothing more to do; surfaced below */ }
    return Response.json({ error: "Could not save the change" }, { status: 500 });
  }
}
