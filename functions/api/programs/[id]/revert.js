import { addProgramVersion, getProgramOwner, listSessions } from "../../../_lib/db.js";
import { getLatestVersion } from "../../../_lib/db.js";
import { loggedAheadMessage, loggedAheadWeeks, renumbers } from "../../../_lib/logGuard.js";
import { findUpdateViolations } from "../../../_lib/programLock.js";

// Restores an earlier version's content as a NEW latest version (history is
// never rewritten). The same "can't change weeks that already happened" lock
// applies, so an undo only works while the change is still ahead of you.
export async function onRequestPost(context) {
  const programId = context.params.id;
  const owner = await getProgramOwner(context.env.DB, programId);
  if (owner !== context.data.userEmail) return Response.json({ error: "Program not found" }, { status: 404 });

  let body;
  try { body = await context.request.json(); } catch (e) { return Response.json({ error: "Invalid JSON body" }, { status: 400 }); }
  const toVersion = body && body.toVersion;
  if (!Number.isInteger(toVersion)) return Response.json({ error: "toVersion must be a version number" }, { status: 400 });

  const row = await context.env.DB
    .prepare(`SELECT content FROM program_version WHERE program_id = ? AND version_no = ?`)
    .bind(programId, toVersion)
    .first();
  if (!row) return Response.json({ error: "That version doesn't exist" }, { status: 404 });

  const content = JSON.parse(row.content);
  const latest = await getLatestVersion(context.env.DB, programId);
  const lockErrors = findUpdateViolations(latest, content);
  if (lockErrors.length) {
    return Response.json({ error: "Can't undo: it would change weeks that already happened", details: lockErrors }, { status: 422 });
  }
  if (renumbers(latest, content)) {
    const ahead = loggedAheadWeeks(latest, await listSessions(context.env.DB, context.data.userEmail));
    if (ahead.length) return Response.json({ error: loggedAheadMessage(ahead) }, { status: 422 });
  }
  const saved = await addProgramVersion(context.env.DB, programId, { content, changeSummary: `Restored version ${toVersion}` });
  return Response.json({ ok: true, ...saved }, { status: 201 });
}
