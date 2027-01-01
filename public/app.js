/* Training Log — offline gym logger, program content is user-uploaded and
   generic (see PLANNING.md), not tied to any one sport. Data lives in this
   browser (localStorage); Export sends it to Claude, who updates the program,
   which lives in D1, with the static program.js kept only as an offline/
   emergency-rollback fallback for the original ski program. */
import { currentPeriod, findLastLogged, getSession as engineGetSession, nextUp as engineNextUp, periodEnd, periodPhase, periodStart, sessionKeysFor } from "./programEngine.js";
import { RepeatError, applyAdjustment, repeatOptions, shiftDraftKeys } from "./programEdit.js";
import { transformLegacyProgram } from "./legacyProgramAdapter.js";

// Feature flag: which program source to read from. Revertible without a
// redeploy -- flip via ?src=static / ?src=api in the URL (persists to
// localStorage), or clear localStorage's ssl:programSource key directly.
// Defaults to "api" now that Phase B/C/D are live -- "static" (the bundled,
// Eric-specific ski program) is an explicit emergency override only, never a
// silent fallback for another user's failed/empty fetch (see resolveProgram).
function resolveProgramSourceFlag() {
  const qp = new URLSearchParams(location.search).get("src");
  if (qp === "api" || qp === "static") {
    try { localStorage.setItem("ssl:programSource", qp); } catch (e) {}
    return qp;
  }
  try { return localStorage.getItem("ssl:programSource") || "api"; } catch (e) { return "api"; }
}

// Returns { content, meta }. `content` is null when there's genuinely no
// program to show -- a brand-new user with zero programs, an unauthenticated
// request, or an unrecoverable fetch error with no cached copy. It must NEVER
// silently substitute a different program (e.g. the bundled static ski file)
// in place of "this user has none yet" -- that was a real bug: every path
// used to fall through to `window.PROGRAM` regardless of why the fetch came
// back empty, so a second user with no program of their own silently saw
// Eric's ski program instead of an empty state.
async function resolveProgram() {
  if (window.DEMO || resolveProgramSourceFlag() === "static") {
    return { content: transformLegacyProgram(window.PROGRAM, "Ski Strength"), meta: { source: "static" } };
  }
  try {
    const res = await fetch("/api/programs/current");
    if (res.ok) {
      const { program } = await res.json();
      if (program && program.content) {
        try { localStorage.setItem("ssl:program:lastGood", JSON.stringify(program.content)); } catch (e) {}
        return { content: program.content, meta: { source: "api", programId: program.programId, versionNo: program.versionNo } };
      }
      return { content: null, meta: { source: "none" } }; // authenticated, just no current program yet
    }
    if (res.status === 401) return { content: null, meta: { source: "unauthorized" } };
  } catch (e) { /* network error -- fall through to this device's own cache below */ }
  try {
    const cached = localStorage.getItem("ssl:program:lastGood");
    if (cached) return { content: JSON.parse(cached), meta: { source: "api-cache" } };
  } catch (e) { /* fall through to the error state */ }
  return { content: null, meta: { source: "error" } };
}

(async function () {
  "use strict";
  // Wire the nav buttons BEFORE awaiting the program fetch: a tap during that
  // window used to hit a button with no handler and was silently dropped. Until
  // the app has booted we only record the latest tapped view; the first render
  // applies it, and `onNav` (set below) takes over for later taps.
  let navIntent = null, onNav = null;
  document.querySelectorAll(".nav button").forEach(b => b.onclick = () => {
    if (onNav) onNav(b.dataset.view); else navIntent = b.dataset.view;
  });
  const { content: rawProgram, meta: programMeta } = await resolveProgram();
  // Optional sections default to empty so the rest of the app can index into
  // them unconditionally (see program.schema.json's required list).
  const P = rawProgram && { testDefinitions: [], videos: {}, circuits: {}, activation: {}, warmupTemplates: [], ...rawProgram };
  const $ = (s, el = document) => el.querySelector(s);
  const app = $("#app");
  // Branding is entirely program-driven, never a hardcoded sport/program name
  // in the markup -- this runs unconditionally (not just when a program
  // loads) so a brand-new user with no program yet, or a program missing
  // displayName, gets this generic fallback instead of stale HTML defaults
  // or a blank brand.
  const DEFAULT_APP_NAME = "Training Log";
  document.title = (P && P.displayName) || DEFAULT_APP_NAME;
  const brandEl = $(".brand");
  if (brandEl && brandEl.firstChild) brandEl.firstChild.textContent = (P && P.displayName) || DEFAULT_APP_NAME;
  const UNIT = P?.units || "lb";
  // Plate/increment granularity for %-of-max target rounding depends on the
  // unit -- nearest-5kg is a huge jump (11 lb), nearest-2.5kg is the sane
  // equivalent of the old fixed nearest-5lb rounding.
  const ROUND_TO = UNIT === "kg" ? 2.5 : 5;

  /* ---------- storage ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  const LOG = "ssl:log", TESTS = "ssl:tests", THEME = "ssl:theme";
  const getLog = () => store.get(LOG, []);
  const getTests = () => store.get(TESTS, []);

  /* ---------- dates ---------- */
  const pad = n => String(n).padStart(2, "0");
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseISO = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const fmt = d => `${MON[d.getMonth()]} ${d.getDate()}`;

  // Program-shape access goes through programEngine.js's generic interpreter
  // (see PLANNING.md) -- app.js keeps its own "S" sentinel for in-season
  // internally (draft keys, logged-session ids, and UI comparisons throughout
  // this file already assume it), translating to/from the engine's "ongoing"
  // sentinel only at these boundary functions.
  const toEnginePeriod = w => w === "S" ? "ongoing" : w;
  const currentWeek = () => { if (!P) return 1; const p = currentPeriod(P, new Date()); return p === "ongoing" ? "S" : p; };
  const PHASE = w => periodPhase(P, toEnginePeriod(w));
  const weekLabel = w => w === "S" ? "In-season" : `Week ${w}`;
  const weekDates = w => {
    if (w === "S") return `From ${fmt(parseISO(P.ongoingPeriod.startDate))}`;
    return `${fmt(periodStart(P, w))} – ${fmt(periodEnd(P, w))}`;
  };

  /* ---------- program model ---------- */
  const WEEKS = P ? P.periods.map(p => p.n).concat("S") : [];
  function sessionKeys(w) {
    return sessionKeysFor(P, toEnginePeriod(w));
  }
  // Legacy id convention (`w${w}-${key}`, `w` can be a number or "S")
  // preserved exactly -- localStorage draft keys and every already-logged
  // session's `sessionId` field depend on this exact format.
  function getSession(w, key) {
    const s = engineGetSession(P, toEnginePeriod(w), key);
    if (!s) return null;
    const id = `w${w}-${key}`;
    // A daily session starts blank each day, so its draft is keyed by date too.
    return { ...s, id, draftId: s.daily ? `${id}@${iso(new Date())}` : id, week: w, key };
  }

  /* ---------- maxes + targets ---------- */
  const e1rm = (load, reps) => Math.round(load * (1 + reps / 30));
  const r5 = x => Math.round(x / ROUND_TO) * ROUND_TO;
  function latestTest(key) {
    const t = getTests().filter(r => r.v && r.v[key] != null).sort((a, b) => a.date < b.date ? 1 : -1)[0];
    return t ? { date: t.date, val: t.v[key] } : null;
  }
  function getMax(lift) {
    const t = latestTest(lift);
    if (t && t.val && t.val.e1rm) return { v: t.val.e1rm, src: `tested ${t.date}` };
    if (P.seedMaxes && P.seedMaxes[lift]) return { v: P.seedMaxes[lift], src: "program" };
    return null;
  }
  function targetLoad(it) {
    if (!it.lift || !it.pct) return null;
    const m = getMax(it.lift);
    return m ? r5(m.v * it.pct) : null;
  }
  const lastFor = (name, excludeId) => findLastLogged(getLog(), name, excludeId);
  const num = v => { const n = parseFloat(v); return isFinite(n) ? n : null; };

  /* ---------- progress + PRs ---------- */
  // A given exercise's PR metric is heaviest load ever logged (any rep count)
  // for loaded exercises, or highest reps/seconds/distance for bodyweight
  // ones -- inferred from the data itself (does any set for this name have a
  // load value?) rather than needing extra metadata on the logged entry.
  function exerciseUsesLoad(name, entries) {
    return entries.some(e => (e.items.find(x => x.name === name) || {}).sets?.some(s => num(s.load) != null));
  }
  function bestValue(sets, useLoad) {
    let best = null;
    sets.forEach(s => { const v = num(useLoad ? s.load : s.reps); if (v != null && (best == null || v > best)) best = v; });
    return best;
  }
  // Full-history time series for one exercise: one point per session where it
  // was logged, using that session's own best set. Used by both the save-time
  // PR toast and the Progress tab's chart.
  function exerciseHistory(name) {
    const log = getLog();
    const useLoad = exerciseUsesLoad(name, log);
    let unit = useLoad ? UNIT : "reps";
    const points = [];
    log.forEach(e => {
      const it = e.items.find(x => x.name === name);
      if (!it || !it.sets.length) return;
      const v = bestValue(it.sets, useLoad);
      if (v != null) { points.push({ date: e.date, value: v }); if (!useLoad && it.u) unit = it.u; }
    });
    points.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    return { useLoad, unit, points };
  }
  // Compares the just-logged entry's items against every OTHER session's
  // history (priorLog should be captured before the new entry is added) and
  // returns the exercises where this entry set a new all-time best. The very
  // first time an exercise is ever logged is a baseline, not a PR.
  function detectPRs(entry, priorLog) {
    const prior = priorLog.filter(e => e.id !== entry.id);
    const prs = [];
    entry.items.forEach(it => {
      if (!it.sets.length) return;
      const historicalSets = prior.flatMap(e => (e.items.find(x => x.name === it.name) || {}).sets || []);
      if (!historicalSets.length) return;
      const useLoad = historicalSets.some(s => num(s.load) != null) || it.sets.some(s => num(s.load) != null);
      const priorBest = bestValue(historicalSets, useLoad);
      const newBest = bestValue(it.sets, useLoad);
      if (priorBest != null && newBest != null && newBest > priorBest) {
        prs.push({ name: it.name, value: newBest, unit: useLoad ? UNIT : (it.u || "reps") });
      }
    });
    return prs;
  }
  // Small hand-built line chart -- no charting library, consistent with the
  // app's dependency-light approach. A single point renders as a lone dot.
  function renderSparkline(points, unit) {
    const W = 280, H = 80, PAD = 10;
    if (!points.length) return "";
    const values = points.map(p => p.value);
    const min = Math.min(...values), max = Math.max(...values);
    const x = i => points.length === 1 ? W / 2 : PAD + (i / (points.length - 1)) * (W - 2 * PAD);
    const y = v => H - PAD - (max === min ? 0.5 : (v - min) / (max - min)) * (H - 2 * PAD);
    const coords = points.map((p, i) => [x(i), y(p.value)]);
    const line = coords.map(([cx, cy]) => `${cx.toFixed(1)},${cy.toFixed(1)}`).join(" ");
    const dots = coords.map(([cx, cy]) => `<circle class="spark-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3"></circle>`).join("");
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="${points[0].value}${unit} to ${points[points.length - 1].value}${unit} over ${points.length} sessions">
      ${points.length > 1 ? `<polyline class="spark-line" points="${line}"></polyline>` : ""}
      ${dots}
      <text class="spark-label" x="${PAD}" y="${H - 2}">${esc(fmt(parseISO(points[0].date)))}</text>
      <text class="spark-label" x="${W - PAD}" y="${H - 2}" text-anchor="end">${esc(fmt(parseISO(points[points.length - 1].date)))}</text>
    </svg>`;
  }

  /* ---------- UI state ---------- */
  let view = navIntent || (P ? "session" : "start"); // navIntent: a nav tap made while the program was loading
  let selKey = null;
  // Saved entries that make this session "already done": for a daily session
  // only today's count, otherwise any save this week (a repeat is a separate entry).
  const entriesFor = s => getLog().filter(e => e.sessionId === s.id && (!s.daily || e.date === iso(new Date())));
  // Matches by the week the entry was actually logged under (stored directly
  // on the entry at save time -- see saveSession's `week: s.week`), not by
  // comparing the entry's calendar date against a recomputed period date
  // window. Those two can disagree whenever a session is logged ahead of or
  // behind the calendar-implied week (e.g. doing "week 2" a few days before
  // the calendar considers week 2 to have started) -- which is exactly what
  // caused a real already-completed session to keep showing as "next up"
  // because its date fell in the wrong period's window.
  function loggedKeysInWeek(w) {
    return new Set(getLog().filter(e => e.week === w).map(e => e.key));
  }
  // Daily sessions don't count toward finishing a week.
  const weeklyKeys = w => sessionKeys(w).filter(k => !getSession(w, k)?.daily);
  function defaultKey(w) {
    const done = loggedKeysInWeek(w);
    return weeklyKeys(w).find(k => !done.has(k)) || sessionKeys(w)[0];
  }
  // A past week is "hit" once every one of its planned sessions has a logged
  // entry dated inside that week; "S" (in-season) never resolves to hit/miss
  // since it isn't a fixed 7-day block.
  function isWeekHit(w) {
    const done = loggedKeysInWeek(w);
    return weeklyKeys(w).every(k => done.has(k));
  }
  // Opens on the present calendar week at its first unlogged session (see
  // engineNextUp). Earlier weeks stay "missed" in the strip but are never
  // auto-selected.
  function nextUpWeek() { return nextUp().week; }
  function nextUp() {
    if (!P) return { week: 1, key: null };
    const r = engineNextUp(P, getLog(), new Date());
    return { week: r.week === "ongoing" ? "S" : r.week, key: r.key };
  }
  const initialNext = nextUp();
  let selWeek = initialNext.week;
  selKey = initialNext.key;
  function weekStatus(w) {
    const cw = currentWeek();
    if (w === "S") return cw === "S" ? "current" : "upcoming";
    if (cw === "S" || w < cw) return isWeekHit(w) ? "hit" : "miss";
    return w === cw ? "current" : "upcoming";
  }
  const draftKey = id => "ssl:draft:" + id;
  const emptyDraftItem = it => ({ name: it.name, sets: Array.from({ length: it.sets }, () => ({ done: false, load: "", reps: "", rpe: "" })), note: "" });
  const emptyDraft = s => ({ items: s.items.map(emptyDraftItem), bw: "", sore: null, notes: "" });
  // A program update can add, drop or reorder exercises under a half-filled
  // draft, so draft items follow their exercise by name, not position.
  // Drafts saved before items carried names are left as they are.
  function alignDraft(s, d) {
    if (!d.items.every(x => x.name)) return d;
    const left = d.items.slice();
    d.items = s.items.map(it => {
      const i = left.findIndex(x => x.name === it.name);
      return i < 0 ? emptyDraftItem(it) : left.splice(i, 1)[0];
    });
    return d;
  }
  // Reconstructs a draft-shaped object from an already-saved log entry --
  // every saved set renders as done (save-time already folded "filled in but
  // never tapped done" into "done" -- see saveSession's filter -- so that
  // distinction isn't preserved to reconstruct here, nor does it need to be).
  // Matches items by name, not index, since that's how the rest of the app
  // already correlates logged history to the current program.
  function draftFromLoggedEntry(s, entry) {
    return {
      bw: entry.bw || "", sore: entry.sore ?? null, notes: entry.notes || "",
      items: s.items.map(it => {
        const logged = entry.items.find(x => x.name === it.name);
        const sets = (logged ? logged.sets : []).map(x => ({ done: true, load: x.load || "", reps: x.reps || "", rpe: x.rpe || "" }));
        while (sets.length < it.sets) sets.push({ done: false, load: "", reps: "", rpe: "" });
        return { name: it.name, sets, note: (logged && logged.note) || "" };
      }),
    };
  }
  // No in-progress draft (saveSession deletes it right after saving) doesn't
  // mean "never done" -- if this exact session was already logged, show what
  // was actually recorded instead of a blank form that looks identical to a
  // fresh day. This is what let an already-finished session get logged a
  // second time by mistake: there was no visible difference from a new one.
  function getDraft(s) {
    const d = store.get(draftKey(s.draftId), null);
    if (d) return alignDraft(s, d);
    const priorEntries = entriesFor(s);
    if (priorEntries.length) return draftFromLoggedEntry(s, priorEntries[priorEntries.length - 1]);
    return emptyDraft(s);
  }
  let saveTimer = null;
  function saveDraft(s, d) { clearTimeout(saveTimer); saveTimer = setTimeout(() => store.set(draftKey(s.draftId), d), 250); }

  function toast(msg, opts = {}) {
    const t = $("#toast"); t.textContent = msg; t.hidden = false;
    t.classList.toggle("pr", !!opts.pr);
    t.classList.toggle("err", !!opts.err);
    clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, opts.err ? 5000 : opts.pr || opts.long ? 4200 : 2600);
  }
  // Red banner in the form + a red toast, so a failed upload/validation is
  // noticed even when the banner is scrolled out of view. `summary` is the
  // short toast text; `text` is the full message shown in the banner.
  function showFormError(box, text, summary) {
    box.hidden = false;
    box.textContent = text;
    box.scrollIntoView({ block: "nearest", behavior: "smooth" });
    toast(summary || text.split("\n")[0], { err: true });
  }
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // Native scrollIntoView({block:"start"}) aligns an element's top with the
  // viewport's top -- but `.top` is position:sticky, so that lands the next
  // card's title/video-link UNDER the sticky header rather than below it,
  // especially right after scrolling with the on-screen keyboard open.
  // Measuring the header's real rendered height (safe-area-inset, font
  // scaling) instead of guessing a fixed offset in CSS.
  function scrollCardIntoView(el) {
    const header = $(".top");
    const offset = (header ? header.offsetHeight : 0) + 8;
    const y = el.getBoundingClientRect().top + window.scrollY - offset;
    window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
  }

  /* ---------- render: session ---------- */
  function renderSession() {
    if (!selKey || !sessionKeys(selWeek).includes(selKey)) selKey = defaultKey(selWeek);
    const s = getSession(selWeek, selKey);
    const d = getDraft(s);
    // guard against a program change altering item counts
    while (d.items.length < s.items.length) d.items.push({ sets: [], note: "" });
    s.items.forEach((it, i) => { while (d.items[i].sets.length < it.sets) d.items[i].sets.push({ done: false, load: "", reps: "", rpe: "" }); });

    const priorEntries = entriesFor(s);
    $("#phaseLine").textContent = [weekLabel(selWeek), PHASE(selWeek)].filter(Boolean).join(" · ");
    const warmupTpl = s.warmupTemplate ? P.warmupTemplates.find(t => t.key === s.warmupTemplate) : null;
    const noSpikes = s.noWarmupSpikes;

    app.innerHTML = `
      <div class="weeks-row">
        <button type="button" class="weeks-nav" id="weeksPrev" aria-label="Scroll weeks left">‹</button>
        <div class="weeks" role="group" aria-label="Week" id="weeksScroll">
          ${WEEKS.map(w => {
            const status = weekStatus(w);
            const label = w === "S" ? "In-season" : "Wk " + w;
            // status conveyed by more than color alone (WCAG 1.4.1): a glyph in
            // the label plus a fuller aria-label for screen readers
            const glyph = status === "hit" ? " ✓" : status === "miss" ? " ✕" : "";
            const statusWord = { hit: "completed", miss: "missed", current: "current week", upcoming: "upcoming" }[status];
            const dateInfo = w === "S" ? "" : `, ${weekDates(w)}`;
            return `<button type="button" class="chip status-${status}" data-week="${w}" aria-pressed="${w === selWeek}" aria-label="${esc(label)}${esc(dateInfo)}, ${statusWord}">${esc(label)}${glyph}</button>`;
          }).join("")}
        </div>
        <button type="button" class="weeks-nav" id="weeksNext" aria-label="Scroll weeks right">›</button>
      </div>
      <div class="sessions" role="group" aria-label="Session">
        ${sessionKeys(selWeek).map(k => {
          const seg = getSession(selWeek, k);
          const label = seg.shortLabel || k;
          const n = entriesFor(seg).length;
          return `<button type="button" class="seg" data-key="${k}" aria-pressed="${k === selKey}">${esc(label)}${n ? `<span class="tick" aria-label="logged${n > 1 ? ` ${n} times` : ""}">●${n > 1 ? n : ""}</span>` : ""}</button>`;
        }).join("")}
      </div>
      <div class="head">
        <div class="eyebrow">${esc([weekLabel(selWeek), weekDates(selWeek), PHASE(selWeek)].filter(Boolean).join(" · "))}</div>
        <h1>${esc(s.title)}</h1>
        ${priorEntries.length ? `<p class="note-muted">✓ Already logged${priorEntries.length > 1 ? ` ${priorEntries.length} times, most recently` : ""} on ${esc(fmt(parseISO(priorEntries[priorEntries.length - 1].date)))}. Saving again adds another entry — it won't overwrite.</p>` : ""}
        <div class="progress" id="prog"></div>
      </div>
      ${warmupTpl ? (() => {
        const act = warmupTpl.activationGroup && P.activation[warmupTpl.activationGroup];
        const parts = [warmupTpl.erg && "erg", warmupTpl.mobility && "mobility", act && "activation"].filter(Boolean);
        return `
      <details class="panel" id="warm"${d.warmDone ? "" : " open"}>
        <summary><span><h2>Warm-up${warmupTpl.ergName ? ` · ${esc(warmupTpl.ergName)}` : ""}</h2>${parts.length ? `<span class="progress">${parts.join(" · ")}</span>` : ""}</span></summary>
        <div class="panel-body">
          ${warmupTpl.erg && warmupTpl.erg.length ? `<table class="erg"><tbody>${warmupTpl.erg.map((r, i) => `<tr${i === 2 && noSpikes ? ' style="opacity:.45"' : ""}><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join("")}</tbody></table>` : ""}
          ${noSpikes ? '<p class="note-muted">Skip the spikes today (ME, deload or ski-specific day).</p>' : ""}
          ${s.testDayNote ? `<p class="note-muted">${esc(s.testDayNote)}</p>` : ""}
          ${warmupTpl.mobility ? `<p class="kv"><b>Mobility</b>${esc(warmupTpl.mobility)}</p>` : ""}
          ${act ? `<p class="kv"><b>Activation</b>${esc(act)}</p>` : ""}
          <p class="kv"><b>Then</b>2–4 ramp sets to the first working weight.</p>
          <button type="button" class="ex-next" id="warmDone">✓ Done — start workout</button>
        </div>
      </details>`;
      })() : ""}
      <div id="items"></div>
      <section class="finish" aria-label="Finish session">
        <div class="grid2">
          <div><label class="lab" for="bw">Body weight</label><div class="field"><input id="bw" inputmode="decimal" value="${esc(d.bw)}" placeholder="210"><span>${UNIT}</span></div></div>
          <div><label class="lab">Soreness today</label><div class="soreness" id="sore">${[0, 1, 2, 3, 4, 5].map(n => `<button type="button" data-s="${n}" aria-pressed="${d.sore === n}">${n}</button>`).join("")}</div></div>
        </div>
        <label class="lab" for="snotes" style="margin-top:12px">Session notes</label>
        <textarea id="snotes" placeholder="Sleep, energy, anything that felt off or great">${esc(d.notes)}</textarea>
        <button type="button" class="primary" id="saveBtn">Save to log</button>
        <button type="button" class="link-btn" id="retrySync" hidden>Sync failed — retry now</button>
        <div class="btns"><button type="button" class="secondary" id="clearBtn">Clear this session</button></div>
      </section>`;

    const wrap = $("#items");
    groupSessionItems(s.items).forEach(({ items, indices }) => {
      wrap.appendChild(items.length > 1 ? renderItemGroup(s, items, indices, d) : renderItem(s, items[0], d, indices[0]));
    });
    updateProgress(s, d);

    // Resuming a session (reload, or back from another tab): the warm-up is
    // already collapsed when d.warmDone, so open the first unfinished exercise
    // instead of leaving every card closed. No scroll -- the page is just
    // loading, and jumping would fight the browser's own scroll restoration.
    if (d.warmDone) {
      const first = Array.from(wrap.children).find(c => c.tagName === "DETAILS" && !c.classList.contains("done"));
      if (first) first.open = true;
    }

    const warmDone = $("#warmDone");
    if (warmDone) warmDone.onclick = () => {
      $("#warm").open = false;
      d.warmDone = true; store.set(draftKey(s.draftId), d);
      const first = Array.from(wrap.children).find(c => !c.classList.contains("done")) || wrap.firstElementChild;
      if (first) { first.open = true; scrollCardIntoView(first); }
    };

    app.querySelectorAll("[data-week]").forEach(b => b.onclick = () => { selWeek = b.dataset.week === "S" ? "S" : +b.dataset.week; selKey = null; render(); window.scrollTo(0, 0); });
    app.querySelectorAll("[data-key]").forEach(b => b.onclick = () => { selKey = b.dataset.key; render(); });
    $("#bw").oninput = e => { d.bw = e.target.value; saveDraft(s, d); };
    $("#snotes").oninput = e => { d.notes = e.target.value; saveDraft(s, d); };
    $("#sore").querySelectorAll("button").forEach(b => b.onclick = () => {
      d.sore = +b.dataset.s; saveDraft(s, d);
      $("#sore").querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", x === b));
    });
    const saveBtn = $("#saveBtn");
    $("#retrySync").onclick = () => { if (window.SYNC) window.SYNC.pull(); };
    saveBtn.onclick = () => {
      const prior = entriesFor(s);
      if (prior.length && !saveBtn.dataset.armed) {
        saveBtn.dataset.armed = "1";
        saveBtn.textContent = `Already logged ${fmt(parseISO(prior[prior.length - 1].date))}. Tap again to save a repeat`;
        return;
      }
      saveSession(s, d);
    };
    const clr = $("#clearBtn");
    clr.onclick = () => {
      if (clr.dataset.armed) { store.del(draftKey(s.draftId)); toast("Cleared"); render(); return; }
      clr.dataset.armed = "1"; clr.textContent = "Tap again to clear"; clr.classList.add("danger");
      setTimeout(() => { if (clr.isConnected) { delete clr.dataset.armed; clr.textContent = "Clear this session"; clr.classList.remove("danger"); } }, 3000);
    };
    const pressed = app.querySelector('.chip[aria-pressed="true"]');
    if (pressed) pressed.scrollIntoView({ block: "nearest", inline: "center" });

    const scroller = $("#weeksScroll"), prevBtn = $("#weeksPrev"), nextBtn = $("#weeksNext");
    const updateNav = () => {
      prevBtn.disabled = scroller.scrollLeft <= 0;
      nextBtn.disabled = scroller.scrollLeft >= scroller.scrollWidth - scroller.clientWidth - 1;
    };
    prevBtn.onclick = () => scroller.scrollBy({ left: -160, behavior: "smooth" });
    nextBtn.onclick = () => scroller.scrollBy({ left: 160, behavior: "smooth" });
    scroller.onscroll = updateNav;
    updateNav();
  }

  // Groups consecutive items sharing the same options.group value into one
  // block (a superset/paired exercise); ungrouped items, or a lone item that
  // happens to carry a group value by itself, render as normal singles.
  function groupSessionItems(items) {
    const groups = [];
    let i = 0;
    while (i < items.length) {
      const g = items[i].group;
      const groupItems = [items[i]], indices = [i];
      let j = i + 1;
      if (g) while (j < items.length && items[j].group === g) { groupItems.push(items[j]); indices.push(j); j++; }
      groups.push({ items: groupItems, indices });
      i = j;
    }
    return groups;
  }

  function renderItem(s, it, d, i, open) {
    const el = document.createElement("details");
    const di = d.items[i];
    const tgt = targetLoad(it);
    const last = lastFor(it.name, null);
    const url = it.v && P.videos[it.v];
    const unit = it.u || "reps";
    const cls = `set${it.bw ? " nl" : ""}${it.norpe ? " nr" : ""}`;
    const loadPh = tgt ? String(tgt) : last && last.set.load ? String(last.set.load) : "";
    const repsPh = it.reps || "";
    const maxInfo = it.lift && it.pct ? getMax(it.lift) : null;
    const isLast = i === s.items.length - 1;
    el.className = "ex";
    if (open) el.open = true;
    el.innerHTML = `
      <summary>
        <div class="ex-top">
          <div class="ex-name">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(it.name)}</a>` : esc(it.name)}${it.desc ? `<button type="button" class="ex-info" aria-expanded="false" aria-controls="desc-${s.id}-${i}" aria-label="What is ${esc(it.name)}?">ⓘ</button>` : ""}</div>
          <div class="ex-actions">
            <span class="ex-done-badge" hidden>✓ Done</span>
            ${url ? `<a class="vid" href="${esc(url)}" target="_blank" rel="noopener">Video ↗</a>` : ""}
            <span class="disclosure" aria-hidden="true"></span>
          </div>
        </div>
        ${it.desc ? `<p class="ex-desc" id="desc-${s.id}-${i}" hidden>${esc(it.desc)}</p>` : ""}
        ${it.rx ? `<div class="rx">${esc(it.rx)}</div>` : ""}
        <div class="meta">
          ${tgt ? `<span class="tag target">Target ${tgt} ${UNIT}</span>` : ""}
          ${it.lift && it.pct && !maxInfo ? `<span class="tag">Target appears after your Week 1 test</span>` : ""}
          ${last ? `<span class="tag">Last: ${esc([last.set.load && last.set.load + " " + UNIT, last.set.reps && last.set.reps + (it.u ? " " + it.u : ""), last.set.rpe && "@" + last.set.rpe].filter(Boolean).join(" × "))} · ${fmt(parseISO(last.date))}${last.name !== it.name ? ` (as ${esc(last.name)})` : ""}</span>` : ""}
        </div>
        ${it.n ? `<div class="cue">${esc(it.n)}</div>` : ""}
        ${it.circuit ? `<div class="cue">${esc(P.circuits[it.circuit])}</div>` : ""}
      </summary>
      <div class="ex-body">
        <div class="sets">
          <div class="sets-head ${cls}" aria-hidden="true"><span>Set</span>${it.bw ? "" : "<span>Load</span>"}<span>${esc(unit)}</span>${it.norpe ? "" : "<span>RPE</span>"}</div>
          ${di.sets.map((st, k) => `
            <div class="${cls}" data-k="${k}">
              <button type="button" class="n" aria-pressed="${st.done}" aria-label="Mark set ${k + 1} done">${st.done ? "✓" : k + 1}</button>
              ${it.bw ? "" : `<div class="field"><input id="l-${s.id}-${i}-${k}" data-f="load" inputmode="decimal" value="${esc(st.load)}" placeholder="${loadPh}" aria-label="Set ${k + 1} load"><span>${UNIT}</span></div>`}
              <div class="field"><input id="r-${s.id}-${i}-${k}" data-f="reps" inputmode="decimal" value="${esc(st.reps)}" placeholder="${esc(repsPh)}" aria-label="Set ${k + 1} ${esc(unit)}"><span>${esc(it.u || "")}</span></div>
              ${it.norpe ? "" : `<div class="field"><input id="p-${s.id}-${i}-${k}" data-f="rpe" inputmode="decimal" value="${esc(st.rpe)}" placeholder="RPE" aria-label="Set ${k + 1} RPE"></div>`}
            </div>`).join("")}
        </div>
        <div class="row-actions">
          <button type="button" class="link-btn" data-act="add">+ Set</button>
          <button type="button" class="link-btn" data-act="remove"${di.sets.length <= 1 ? " disabled" : ""}>− Set</button>
          <button type="button" class="link-btn" data-act="note">${di.note ? "Edit note" : "+ Note"}</button>
        </div>
        <textarea data-f="note" placeholder="How it felt, pain, form cues" ${di.note ? "" : "hidden"}>${esc(di.note)}</textarea>
        <button type="button" class="ex-next" data-act="next" aria-label="${isLast ? "Mark done" : "Mark done and go to next exercise"}">✓ Done${isLast ? "" : " — next exercise"}</button>
      </div>`;

    // Exercise-name clarification: hover or keyboard focus shows it (desktop);
    // a long-press shows it as a temporary peek (mobile); a quick tap/click or
    // Enter/Space pins it open until tapped again. stopPropagation keeps the
    // button from also toggling the enclosing <details> disclosure.
    const infoBtn = el.querySelector(".ex-info");
    if (infoBtn) {
      const descEl = el.querySelector(".ex-desc");
      let longPressTimer = null, longPressFired = false;
      const showDesc = () => { descEl.hidden = false; infoBtn.setAttribute("aria-expanded", "true"); };
      const hideDesc = () => { descEl.hidden = true; infoBtn.setAttribute("aria-expanded", "false"); };
      infoBtn.onclick = e => {
        e.preventDefault(); e.stopPropagation();
        if (longPressFired) { longPressFired = false; return; }
        descEl.hidden ? showDesc() : hideDesc();
      };
      infoBtn.onmouseenter = showDesc;
      infoBtn.onmouseleave = () => { if (document.activeElement !== infoBtn) hideDesc(); };
      infoBtn.onfocus = showDesc;
      infoBtn.onblur = hideDesc;
      infoBtn.ontouchstart = e => {
        e.stopPropagation();
        longPressFired = false;
        longPressTimer = setTimeout(() => { longPressFired = true; showDesc(); }, 450);
      };
      infoBtn.ontouchend = e => {
        e.stopPropagation();
        clearTimeout(longPressTimer);
        if (longPressFired) hideDesc();
      };
      infoBtn.ontouchcancel = () => { clearTimeout(longPressTimer); longPressFired = false; };
    }

    const doneBadge = el.querySelector(".ex-done-badge");
    // "done" isn't color-only (WCAG 1.4.1): the badge is real text, not a
    // CSS-generated glyph, so it's read by screen readers and visible
    // regardless of the green tint for colorblind users.
    const refreshDone = () => {
      const isDone = !!di.finished || (di.sets.length > 0 && di.sets.every(x => x.done));
      el.classList.toggle("done", isDone);
      doneBadge.hidden = !isDone;
    };
    refreshDone();
    el.querySelectorAll(".set[data-k]").forEach(row => {
      const k = +row.dataset.k, st = di.sets[k];
      row.querySelector(".n").onclick = e => {
        st.done = !st.done;
        if (!st.done) di.finished = false;
        if (st.done) {
          row.querySelectorAll("input").forEach(inp => {
            if (!inp.value && inp.placeholder && /^\d+(\.\d+)?$/.test(inp.placeholder)) { inp.value = inp.placeholder; st[inp.dataset.f] = inp.value; }
          });
        }
        e.currentTarget.setAttribute("aria-pressed", st.done); e.currentTarget.textContent = st.done ? "✓" : k + 1;
        refreshDone(); updateProgress(s, d); saveDraft(s, d);
      };
      row.querySelectorAll("input").forEach(inp => inp.oninput = () => {
        st[inp.dataset.f] = inp.value; saveDraft(s, d);
        // carry a typed load/RPE forward as the placeholder for later sets
        if (inp.dataset.f !== "reps") el.querySelectorAll(`.set[data-k] input[data-f="${inp.dataset.f}"]`).forEach(o => { if (+o.closest(".set").dataset.k > k && !o.value) o.placeholder = inp.value; });
      });
    });
    const ta = el.querySelector("textarea");
    ta.oninput = () => { di.note = ta.value; saveDraft(s, d); };
    el.querySelector('[data-act="note"]').onclick = () => { ta.hidden = false; ta.focus(); };
    el.querySelector('[data-act="add"]').onclick = () => {
      di.sets.push({ done: false, load: "", reps: "", rpe: "" }); store.set(draftKey(s.draftId), d);
      el.replaceWith(renderItem(s, it, d, i, el.open)); updateProgress(s, d);
    };
    el.querySelector('[data-act="remove"]').onclick = () => {
      if (di.sets.length <= 1) return;
      di.sets.pop(); store.set(draftKey(s.draftId), d);
      el.replaceWith(renderItem(s, it, d, i, el.open)); updateProgress(s, d);
    };
    el.querySelector('[data-act="next"]').onclick = () => { di.finished = true; refreshDone(); saveDraft(s, d); advanceFrom(el); };
    return el;
  }

  // A superset/paired block: one <details> card containing every exercise in
  // the group, each labeled A1/A2/... Each sub-exercise keeps its own name,
  // video, description, target, "last time", cue, and set-table -- only the
  // outer disclosure, done-badge, and "Done -> next" button are shared.
  function renderItemGroup(s, items, indices, d, open) {
    const el = document.createElement("details");
    el.className = "ex ex-group";
    if (open) el.open = true;
    const isLast = indices[indices.length - 1] === s.items.length - 1;
    const groupKey = items[0].group;

    const subHTML = items.map((it, gi) => {
      const i = indices[gi];
      const di = d.items[i];
      const tgt = targetLoad(it);
      const last = lastFor(it.name, null);
      const url = it.v && P.videos[it.v];
      const unit = it.u || "reps";
      const cls = `set${it.bw ? " nl" : ""}${it.norpe ? " nr" : ""}`;
      const loadPh = tgt ? String(tgt) : last && last.set.load ? String(last.set.load) : "";
      const repsPh = it.reps || "";
      const maxInfo = it.lift && it.pct ? getMax(it.lift) : null;
      return `
        <div class="ex-sub" data-i="${i}">
          <div class="ex-sub-label">${esc(groupKey)}${gi + 1}</div>
          <div class="ex-top">
            <div class="ex-name">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(it.name)}</a>` : esc(it.name)}${it.desc ? `<button type="button" class="ex-info" aria-expanded="false" aria-controls="desc-${s.id}-${i}" aria-label="What is ${esc(it.name)}?">ⓘ</button>` : ""}</div>
            ${url ? `<a class="vid" href="${esc(url)}" target="_blank" rel="noopener">Video ↗</a>` : ""}
          </div>
          ${it.desc ? `<p class="ex-desc" id="desc-${s.id}-${i}" hidden>${esc(it.desc)}</p>` : ""}
          ${it.rx ? `<div class="rx">${esc(it.rx)}</div>` : ""}
          <div class="meta">
            ${tgt ? `<span class="tag target">Target ${tgt} ${UNIT}</span>` : ""}
            ${it.lift && it.pct && !maxInfo ? `<span class="tag">Target appears after your Week 1 test</span>` : ""}
            ${last ? `<span class="tag">Last: ${esc([last.set.load && last.set.load + " " + UNIT, last.set.reps && last.set.reps + (it.u ? " " + it.u : ""), last.set.rpe && "@" + last.set.rpe].filter(Boolean).join(" × "))} · ${fmt(parseISO(last.date))}${last.name !== it.name ? ` (as ${esc(last.name)})` : ""}</span>` : ""}
          </div>
          ${it.n ? `<div class="cue">${esc(it.n)}</div>` : ""}
          ${it.circuit ? `<div class="cue">${esc(P.circuits[it.circuit])}</div>` : ""}
          <div class="sets">
            <div class="sets-head ${cls}" aria-hidden="true"><span>Set</span>${it.bw ? "" : "<span>Load</span>"}<span>${esc(unit)}</span>${it.norpe ? "" : "<span>RPE</span>"}</div>
            ${di.sets.map((st, k) => `
              <div class="${cls}" data-k="${k}">
                <button type="button" class="n" aria-pressed="${st.done}" aria-label="Mark set ${k + 1} done">${st.done ? "✓" : k + 1}</button>
                ${it.bw ? "" : `<div class="field"><input id="l-${s.id}-${i}-${k}" data-f="load" inputmode="decimal" value="${esc(st.load)}" placeholder="${loadPh}" aria-label="Set ${k + 1} load"><span>${UNIT}</span></div>`}
                <div class="field"><input id="r-${s.id}-${i}-${k}" data-f="reps" inputmode="decimal" value="${esc(st.reps)}" placeholder="${esc(repsPh)}" aria-label="Set ${k + 1} ${esc(unit)}"><span>${esc(it.u || "")}</span></div>
                ${it.norpe ? "" : `<div class="field"><input id="p-${s.id}-${i}-${k}" data-f="rpe" inputmode="decimal" value="${esc(st.rpe)}" placeholder="RPE" aria-label="Set ${k + 1} RPE"></div>`}
              </div>`).join("")}
          </div>
          <div class="row-actions">
            <button type="button" class="link-btn" data-act="add" data-i="${i}">+ Set</button>
            <button type="button" class="link-btn" data-act="remove" data-i="${i}"${di.sets.length <= 1 ? " disabled" : ""}>− Set</button>
            <button type="button" class="link-btn" data-act="note" data-i="${i}">${di.note ? "Edit note" : "+ Note"}</button>
          </div>
          <textarea data-f="note" data-i="${i}" placeholder="How it felt, pain, form cues" ${di.note ? "" : "hidden"}>${esc(di.note)}</textarea>
        </div>`;
    }).join(`<hr class="ex-sub-divider">`);

    el.innerHTML = `
      <summary>
        <div class="ex-top">
          <div class="ex-name">${esc(items.map(it => it.name).join(" + "))}</div>
          <div class="ex-actions">
            <span class="ex-done-badge" hidden>✓ Done</span>
            <span class="tag">Superset</span>
            <span class="disclosure" aria-hidden="true"></span>
          </div>
        </div>
        ${items.some(it => it.rx) ? `<div class="rx">${esc(items.map(it => it.rx).filter(Boolean).join(" · "))}</div>` : ""}
      </summary>
      <div class="ex-body">
        ${subHTML}
        <button type="button" class="ex-next" data-act="next" aria-label="${isLast ? "Mark done" : "Mark done and go to next exercise"}">✓ Done${isLast ? "" : " — next exercise"}</button>
      </div>`;

    // Exercise-name clarification, wired per sub-exercise -- identical
    // hover/long-press/click behavior to a single exercise's info button.
    el.querySelectorAll(".ex-sub").forEach(sub => {
      const infoBtn = sub.querySelector(".ex-info");
      if (!infoBtn) return;
      const descEl = sub.querySelector(".ex-desc");
      let longPressTimer = null, longPressFired = false;
      const showDesc = () => { descEl.hidden = false; infoBtn.setAttribute("aria-expanded", "true"); };
      const hideDesc = () => { descEl.hidden = true; infoBtn.setAttribute("aria-expanded", "false"); };
      infoBtn.onclick = e => {
        e.preventDefault(); e.stopPropagation();
        if (longPressFired) { longPressFired = false; return; }
        descEl.hidden ? showDesc() : hideDesc();
      };
      infoBtn.onmouseenter = showDesc;
      infoBtn.onmouseleave = () => { if (document.activeElement !== infoBtn) hideDesc(); };
      infoBtn.onfocus = showDesc;
      infoBtn.onblur = hideDesc;
      infoBtn.ontouchstart = e => {
        e.stopPropagation();
        longPressFired = false;
        longPressTimer = setTimeout(() => { longPressFired = true; showDesc(); }, 450);
      };
      infoBtn.ontouchend = e => {
        e.stopPropagation();
        clearTimeout(longPressTimer);
        if (longPressFired) hideDesc();
      };
      infoBtn.ontouchcancel = () => { clearTimeout(longPressTimer); longPressFired = false; };
    });

    // "Done" for the group reflects every sub-exercise being fully done, not
    // just one -- matches WCAG 1.4.1 the same way a single exercise's badge
    // does (real text, not a color-only signal).
    const doneBadge = el.querySelector(".ex-done-badge");
    const refreshDone = () => {
      const allDone = indices.every(i => d.items[i].finished || (d.items[i].sets.length > 0 && d.items[i].sets.every(x => x.done)));
      el.classList.toggle("done", allDone);
      doneBadge.hidden = !allDone;
    };
    refreshDone();

    items.forEach((it, gi) => {
      const i = indices[gi];
      const di = d.items[i];
      const sub = el.querySelector(`.ex-sub[data-i="${i}"]`);
      sub.querySelectorAll(".set[data-k]").forEach(row => {
        const k = +row.dataset.k, st = di.sets[k];
        row.querySelector(".n").onclick = e => {
          st.done = !st.done;
          if (!st.done) di.finished = false;
          if (st.done) {
            row.querySelectorAll("input").forEach(inp => {
              if (!inp.value && inp.placeholder && /^\d+(\.\d+)?$/.test(inp.placeholder)) { inp.value = inp.placeholder; st[inp.dataset.f] = inp.value; }
            });
          }
          e.currentTarget.setAttribute("aria-pressed", st.done); e.currentTarget.textContent = st.done ? "✓" : k + 1;
          refreshDone(); updateProgress(s, d); saveDraft(s, d);
        };
        row.querySelectorAll("input").forEach(inp => inp.oninput = () => {
          st[inp.dataset.f] = inp.value; saveDraft(s, d);
          if (inp.dataset.f !== "reps") sub.querySelectorAll(`.set[data-k] input[data-f="${inp.dataset.f}"]`).forEach(o => { if (+o.closest(".set").dataset.k > k && !o.value) o.placeholder = inp.value; });
        });
      });
      const ta = sub.querySelector("textarea");
      ta.oninput = () => { di.note = ta.value; saveDraft(s, d); };
      sub.querySelector('[data-act="note"]').onclick = () => { ta.hidden = false; ta.focus(); };
      sub.querySelector('[data-act="add"]').onclick = () => {
        di.sets.push({ done: false, load: "", reps: "", rpe: "" }); store.set(draftKey(s.draftId), d);
        el.replaceWith(renderItemGroup(s, items, indices, d, el.open)); updateProgress(s, d);
      };
      sub.querySelector('[data-act="remove"]').onclick = () => {
        if (di.sets.length <= 1) return;
        di.sets.pop(); store.set(draftKey(s.draftId), d);
        el.replaceWith(renderItemGroup(s, items, indices, d, el.open)); updateProgress(s, d);
      };
    });

    el.querySelector('[data-act="next"]').onclick = () => { indices.forEach(i => { d.items[i].finished = true; }); refreshDone(); saveDraft(s, d); advanceFrom(el); };

    return el;
  }

  // After finishing an exercise, open the next one still to do: the nearest
  // unfinished card below it, wrapping to the top only when nothing is left
  // below. Cards already finished (even if skipped ahead to earlier) stay
  // closed. If nothing is left, close this card and show the finish section.
  function advanceFrom(el) {
    el.open = false;
    const cards = Array.from(el.parentElement.children).filter(c => c.tagName === "DETAILS");
    const i = cards.indexOf(el);
    const todo = c => c !== el && !c.classList.contains("done");
    const next = cards.slice(i + 1).find(todo) || cards.slice(0, i).find(todo);
    if (next) { next.open = true; scrollCardIntoView(next); return; }
    const finish = $(".finish");
    if (finish) scrollCardIntoView(finish);
  }

  function updateProgress(s, d) {
    const all = d.items.slice(0, s.items.length).flatMap(x => x.sets);
    const done = all.filter(x => x.done).length;
    const p = $("#prog"); if (p) p.textContent = `${done}/${all.length} sets done · ${s.items.length} exercises`;
  }

  function saveSession(s, d) {
    const entry = {
      id: `${iso(new Date())}-${s.id}-${Date.now().toString(36)}`,
      date: iso(new Date()), sessionId: s.id, week: s.week, key: s.key, title: s.title,
      bw: d.bw, sore: d.sore, notes: d.notes,
      items: s.items.map((it, i) => ({
        name: it.name, rx: it.rx, u: it.u || "", t: it.t || null,
        target: targetLoad(it),
        sets: d.items[i].sets.filter(x => x.done || x.load || x.reps || x.rpe).map(x => ({ load: x.load, reps: x.reps, rpe: x.rpe })),
        note: d.items[i].note
      }))
    };
    if (!entry.items.some(x => x.sets.length) && !entry.notes) { toast("Nothing logged yet: tap a set number to mark it done"); return; }
    const priorLog = getLog();
    const prs = detectPRs(entry, priorLog);
    const log = priorLog.slice(); log.push(entry);
    if (!store.set(LOG, log)) { toast("Couldn't save: this browser is blocking storage"); return; }
    if (window.SYNC) window.SYNC.queueUpsertSession(entry);
    let msg = "Saved to log";
    const rec = testsFromEntry(entry);
    if (rec) { mergeTest(rec); msg = "Saved. Test results recorded"; }
    const easy = entry.items.filter(it => it.t && kindForTest(it.t) === "lift" && it.sets.length && !bestTestSet(it.sets));
    if (easy.length) msg += `. No new max for ${easy.map(it => it.name).join(", ")}: needs a set at RPE ${TEST_MIN_RPE} or higher`;
    store.del(draftKey(s.draftId));
    if (prs.length) {
      const list = prs.map(p => `${p.name} ${p.value} ${p.unit}`).join(", ");
      toast(`Saved — 🎉 New PR: ${list}`, { pr: true });
    } else {
      toast(msg, { long: easy.length > 0 });
    }
    selKey = null; render(); window.scrollTo(0, 0);
  }

  /* ---------- tests ---------- */
  // Sourced from the program's testDefinitions instead of a hardcoded array,
  // so a future non-ski program can define entirely different tests without
  // any app.js change. "lift" here is app.js's own local sentinel (matching
  // the pre-existing load+reps-pair rendering below), translated from the
  // program-schema's "load-reps-e1rm" kind.
  // "lift"/"max-load"/"max-value" are app.js's own local sentinels (kept for
  // the pre-existing load+reps-pair rendering below), translated from the
  // program schema's own kind vocabulary: load-reps-e1rm / max-load / max-value.
  const TEST_FIELDS = P ? P.testDefinitions.map(t => [t.key, t.label || t.key, t.unit || "", t.kind === "load-reps-e1rm" ? "lift" : t.kind]) : [];
  const kindForTest = key => (TEST_FIELDS.find(f => f[0] === key) || [])[3];
  // A lift's estimated max drives every % target, so only a genuinely hard set
  // counts: ramp-ups and abandoned attempts (low or blank RPE) are logged but
  // never recorded as a test. The Tests tab's manual form has no such limit.
  const TEST_MIN_RPE = 8;
  function bestTestSet(sets) {
    let best = null;
    sets.forEach(x => {
      const l = num(x.load), r = num(x.reps);
      if (!l || !r || !(num(x.rpe) >= TEST_MIN_RPE)) return;
      const e1 = e1rm(l, r);
      if (!best || e1 > best.e1rm) best = { load: l, reps: r, e1rm: e1 };
    });
    return best;
  }
  function testsFromEntry(e) {
    const v = {};
    e.items.forEach(it => {
      if (!it.t || !it.sets.length) return;
      const kind = kindForTest(it.t);
      if (kind === "lift") {
        const best = bestTestSet(it.sets);
        if (best) v[it.t] = best;
      } else if (kind === "max-load") {
        const m = Math.max(...it.sets.map(x => num(x.load) || 0)); if (m) v[it.t] = m;
      } else {
        const m = Math.max(...it.sets.map(x => num(x.reps) || 0)); if (m) v[it.t] = m;
      }
    });
    if (!Object.keys(v).length) return null;
    if (num(e.bw)) v.bw = num(e.bw);
    return { date: e.date, v };
  }
  function mergeTest(rec) {
    const t = getTests(); const ex = t.find(r => r.date === rec.date);
    if (ex) Object.assign(ex.v, rec.v); else t.push(rec);
    store.set(TESTS, t);
    if (window.SYNC) window.SYNC.queueUpsertTest(ex || rec);
  }
  const showVal = v => v == null ? "" : typeof v === "object" ? `${v.load}×${v.reps} → ${v.e1rm}` : String(v);

  function renderTests() {
    const tests = getTests().slice().sort((a, b) => a.date < b.date ? -1 : 1);
    $("#phaseLine").textContent = "Tests + maxes";
    const liftTests = TEST_FIELDS.filter(f => f[3] === "lift");
    app.innerHTML = `
      <div class="head">${liftTests.length ? '<div class="eyebrow">Estimated 1RM drives every % target</div>' : ""}<h1>Tests + maxes</h1></div>
      ${liftTests.length ? `<div class="maxes">${liftTests.map(([k, label]) => { const m = getMax(k); return `<div class="stat"><b>${esc(label)} e1RM</b><span>${m ? m.v + " " + UNIT : "—"}</span><em>${m ? esc(m.src) : "Not tested yet"}</em></div>`; }).join("")}</div>` : ""}
      ${TEST_FIELDS.length ? "" : `<p class="empty">This program doesn't define any tests.</p>`}
      ${tests.length ? `<div class="tbl-wrap"><table class="tests"><thead><tr><th scope="col">Test</th>${tests.map(t => `<th scope="col">${fmt(parseISO(t.date))}</th>`).join("")}</tr></thead><tbody>
        ${TEST_FIELDS.filter(f => tests.some(t => t.v[f[0]] != null)).map(f => `<tr><th scope="row">${esc(f[1])} <span class="progress">${esc(f[2])}</span></th>${tests.map(t => `<td class="num">${esc(showVal(t.v[f[0]]))}</td>`).join("")}</tr>`).join("")}
      </tbody></table></div>` : TEST_FIELDS.length ? `<p class="empty">No tests yet. Test sessions fill this in when you save them, or add results below.</p>` : ""}
      ${TEST_FIELDS.length ? `<details class="panel" id="addTest">
        <summary><h2>Add or correct results</h2></summary>
        <div class="panel-body">
          <div class="test-form">
            <div class="full"><label class="lab" for="tdate">Date</label><div class="field"><input id="tdate" type="date" value="${iso(new Date())}"></div></div>
            ${TEST_FIELDS.map(([k, label, unit, kind]) => kind === "lift"
              ? `<div class="full"><label class="lab">${esc(label)} (rep max)</label><div class="grid2"><div class="field"><input id="t-${k}-l" inputmode="decimal" placeholder="load"><span>${UNIT}</span></div><div class="field"><input id="t-${k}-r" inputmode="decimal" placeholder="reps"><span>reps</span></div></div></div>`
              : `<div><label class="lab" for="t-${k}">${esc(label)}</label><div class="field"><input id="t-${k}" inputmode="decimal"><span>${esc(unit)}</span></div></div>`).join("")}
          </div>
          <button type="button" class="primary" id="tSave">Save results</button>
        </div>
      </details>` : ""}`;
    if ($("#tSave")) $("#tSave").onclick = () => {
      const date = $("#tdate").value || iso(new Date()); const v = {};
      TEST_FIELDS.forEach(([k, , , kind]) => {
        if (kind === "lift") { const l = num($(`#t-${k}-l`).value), r = num($(`#t-${k}-r`).value); if (l && r) v[k] = { load: l, reps: r, e1rm: e1rm(l, r) }; }
        else { const x = num($(`#t-${k}`).value); if (x != null) v[k] = x; }
      });
      if (!Object.keys(v).length) { toast("Enter at least one result"); return; }
      mergeTest({ date, v }); toast("Results saved"); render();
    };
  }

  function renderProgress() {
    const log = getLog();
    $("#phaseLine").textContent = "Progress + PRs";
    const names = Array.from(new Set(log.flatMap(e => e.items.filter(it => it.sets.length).map(it => it.name)))).sort();
    const recentCutoff = new Date(); recentCutoff.setDate(recentCutoff.getDate() - 7);
    const rows = names.map(name => {
      const { unit, points } = exerciseHistory(name);
      if (!points.length) return null;
      const best = points.reduce((a, b) => b.value > a.value ? b : a);
      const isRecent = parseISO(best.date) >= recentCutoff;
      return { name, unit, best, isRecent, points };
    }).filter(Boolean);

    app.innerHTML = `
      <div class="head"><div class="eyebrow">Best lifts across your whole log</div><h1>Progress</h1></div>
      ${rows.length ? `<div id="prList"></div>` : `<p class="empty">Nothing logged yet. Personal records show up here once you've saved a few sessions.</p>`}`;

    const box = $("#prList");
    if (!box) return;
    rows.forEach(row => {
      const det = document.createElement("details"); det.className = "entry";
      det.innerHTML = `<summary><span><b>${esc(row.name)}</b>${row.isRecent ? '<span class="pr-badge">New PR</span>' : ""}</span><span class="d">${esc(String(row.best.value))} ${esc(row.unit)} · ${fmt(parseISO(row.best.date))}</span></summary>
        <div class="b">${renderSparkline(row.points, row.unit)}</div>`;
      box.appendChild(det);
    });
  }

  /* ---------- log + export ---------- */
  function exportText() {
    const log = getLog(), tests = getTests();
    const lines = [`${((P && P.displayName) || DEFAULT_APP_NAME).toUpperCase()} LOG — exported ${iso(new Date())}`];
    const maxes = TEST_FIELDS.filter(f => f[3] === "lift").map(([k, label]) => { const m = getMax(k); return `${label.toLowerCase()} ${m ? m.v : "—"} ${UNIT}`; });
    if (maxes.length) lines.push(`Current e1RM: ${maxes.join(" · ")}`);
    if (tests.length) {
      lines.push("", "TESTS");
      tests.slice().sort((a, b) => a.date < b.date ? -1 : 1).forEach(t => lines.push(`${t.date}: ` + TEST_FIELDS.filter(f => t.v[f[0]] != null).map(f => `${f[1]} ${showVal(t.v[f[0]])}${typeof t.v[f[0]] === "object" ? "" : " " + f[2]}`).join("; ")));
    }
    lines.push("", "SESSIONS");
    log.forEach(e => {
      lines.push("", `## ${e.date} · ${weekLabel(e.week)} ${e.key}${e.title ? ` · ${e.title}` : ""}` + [e.bw && ` · BW ${e.bw}`, e.sore != null && ` · soreness ${e.sore}/5`].filter(Boolean).join(""));
      e.items.forEach(it => {
        if (!it.sets.length && !it.note) return;
        const sets = it.sets.map(x => [x.load && x.load, x.reps && x.reps + (it.u ? it.u : "")].filter(Boolean).join("×") + (x.rpe ? "@" + x.rpe : "")).join(", ");
        lines.push(`- ${it.name}${it.rx || it.target ? ` [${[it.rx, it.target && `target ${it.target}`].filter(Boolean).join(", ")}]` : ""}: ${sets || "done"}${it.note ? ` — ${it.note}` : ""}`);
      });
      if (e.notes) lines.push(`Notes: ${e.notes}`);
    });
    return lines.join("\n");
  }
  const exportJSON = () => JSON.stringify({ app: "ski-strength-log", exported: new Date().toISOString(), programVersion: programMeta.versionNo ?? null, log: getLog(), tests: getTests() }, null, 1);

  async function copy(text, okMsg) {
    try { await navigator.clipboard.writeText(text); toast(okMsg); }
    catch (e) { const ta = $("#ioText"); if (ta) { ta.value = text; ta.hidden = false; ta.select(); } toast("Select all and copy the text below"); }
  }

  function renderLog() {
    const log = getLog().slice().reverse();
    $("#phaseLine").textContent = `${log.length} session${log.length === 1 ? "" : "s"} logged`;
    app.innerHTML = `
      <div class="head"><div class="eyebrow">Send this to Claude to update the program</div><h1>Log</h1></div>
      <section class="panel io"><div class="panel-body" style="padding-top:14px">
        <div class="btns" style="margin-top:0">
          <button type="button" class="secondary" id="cpText">Copy for Claude</button>
          <button type="button" class="secondary" id="share">Share file</button>
          <button type="button" class="secondary" id="dl">Download backup</button>
          <button type="button" class="secondary" id="imp">Import backup</button>
        </div>
        <p class="note-muted">Copy for Claude gives a plain-text summary to paste into our chat. Share file sends a backup to Drive, Gmail or Keep.</p>
        <textarea id="ioText" hidden aria-label="Export or import text"></textarea>
        <input type="file" id="impFile" accept="application/json,.json" hidden>
        <div id="impBox" hidden>
          <label class="lab" for="impPaste" style="margin-top:10px">Paste backup JSON, or pick a file</label>
          <textarea id="impPaste" placeholder='{"app":"ski-strength-log", ...}'></textarea>
          <div class="btns"><button type="button" class="secondary" id="impGo">Import pasted</button><button type="button" class="secondary" id="impPick">Choose file</button></div>
        </div>
      </div></section>
      <div id="entries">${log.length ? "" : '<p class="empty">No sessions saved yet.</p>'}</div>`;
    const box = $("#entries");
    log.forEach(e => {
      const det = document.createElement("details"); det.className = "entry";
      const setCount = e.items.reduce((a, it) => a + it.sets.length, 0);
      det.innerHTML = `<summary><span><b>${esc(weekLabel(e.week))} ${esc(e.key)}</b>${e.title ? ` · ${esc(e.title)}` : ""}</span><span class="d">${fmt(parseISO(e.date))} · ${setCount} sets</span></summary>
        <div class="b">
          ${e.items.filter(it => it.sets.length || it.note).map(it => `<p><span class="x">${esc(it.name)}</span><br><span class="v">${esc(it.sets.map(x => [x.load, x.reps && x.reps + (it.u || "")].filter(Boolean).join("×") + (x.rpe ? "@" + x.rpe : "")).join(", "))}</span>${it.note ? `<br><i>${esc(it.note)}</i>` : ""}</p>`).join("")}
          ${e.notes ? `<p><i>${esc(e.notes)}</i></p>` : ""}
          <p class="progress">${[e.bw && "BW " + e.bw, e.sore != null && "Soreness " + e.sore + "/5"].filter(Boolean).join(" · ")}</p>
          <div class="editbox" hidden>
            <div class="grid2">
              <div><label class="lab">Body weight</label><div class="field"><input class="e-bw" inputmode="decimal" value="${esc(e.bw || "")}"><span>${UNIT}</span></div></div>
              <div><label class="lab">Soreness</label><div class="soreness e-sore">${[0, 1, 2, 3, 4, 5].map(n => `<button type="button" data-s="${n}" aria-pressed="${e.sore === n}">${n}</button>`).join("")}</div></div>
            </div>
            <label class="lab" style="margin-top:12px">Notes</label>
            <textarea class="e-notes">${esc(e.notes || "")}</textarea>
            <button type="button" class="primary e-save">Save changes</button>
          </div>
          <button type="button" class="link-btn" data-edit>Edit weight, soreness &amp; notes</button>
          <button type="button" class="link-btn danger" data-del="${esc(e.id)}">Delete entry</button>
        </div>`;
      box.appendChild(det);
      const editBox = det.querySelector(".editbox"), editBtn = det.querySelector("[data-edit]");
      let sore = e.sore ?? null;
      editBtn.onclick = () => { editBox.hidden = !editBox.hidden; };
      det.querySelectorAll(".e-sore button").forEach(b => b.onclick = () => {
        sore = +b.dataset.s;
        det.querySelectorAll(".e-sore button").forEach(x => x.setAttribute("aria-pressed", x === b));
      });
      det.querySelector(".e-save").onclick = () => {
        const updated = { ...e, bw: det.querySelector(".e-bw").value.trim(), sore, notes: det.querySelector(".e-notes").value };
        if (!store.set(LOG, getLog().map(x => x.id === e.id ? updated : x))) { toast("Couldn't save: this browser is blocking storage"); return; }
        if (window.SYNC) window.SYNC.queueUpsertSession(updated);
        toast("Entry updated"); render();
      };
    });
    box.querySelectorAll("[data-del]").forEach(b => b.onclick = () => {
      if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "Tap again to delete"; return; }
      store.set(LOG, getLog().filter(x => x.id !== b.dataset.del));
      if (window.SYNC) window.SYNC.queueDeleteSession(b.dataset.del);
      toast("Entry deleted"); render();
    });
    $("#cpText").onclick = () => copy(exportText(), "Copied. Paste it into your chat with Claude");
    const file = () => new File([exportJSON()], `ski-strength-log-${iso(new Date())}.json`, { type: "application/json" });
    $("#share").onclick = async () => {
      const f = file();
      if (navigator.canShare && navigator.canShare({ files: [f] })) {
        try { await navigator.share({ files: [f], title: "Ski strength log", text: exportText().slice(0, 2000) }); } catch (e) { /* dismissed */ }
      } else copy(exportJSON(), "Sharing isn't available here; backup JSON copied instead");
    };
    $("#dl").onclick = () => {
      const a = document.createElement("a"); a.href = URL.createObjectURL(file()); a.download = file().name;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    };
    $("#imp").onclick = () => { $("#impBox").hidden = false; $("#impPaste").focus(); };
    $("#impPick").onclick = () => $("#impFile").click();
    $("#impFile").onchange = async ev => { const f = ev.target.files[0]; if (f) importData(await f.text()); };
    $("#impGo").onclick = () => importData($("#impPaste").value);
  }
  function importData(text) {
    let data; try { data = JSON.parse(text); } catch (e) { toast("That isn't valid backup JSON"); return; }
    if (!data || !Array.isArray(data.log)) { toast("No log found in that backup"); return; }
    const log = getLog(), ids = new Set(log.map(x => x.id)); const newEntries = [];
    data.log.forEach(e => { if (e && e.id && !ids.has(e.id)) { log.push(e); newEntries.push(e); } });
    log.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    store.set(LOG, log);
    if (window.SYNC) newEntries.forEach(e => window.SYNC.queueUpsertSession(e));
    (data.tests || []).forEach(mergeTest);
    toast(`Imported ${newEntries.length} session${newEntries.length === 1 ? "" : "s"}`); render();
  }

  /* ---------- getting started / program management ---------- */
  // Inline update form for the current program -- same paste/file interaction
  // as "Upload a program" below, but posts a new version onto this program id
  // (POST /api/programs/:id/versions) instead of creating a new one. No
  // name/sport fields since those belong to the program row, not a version.
  function programUpdateFormHTML(id) {
    return `<div class="update-form" id="updateForm-${id}" hidden>
      <label class="lab" for="updFile-${id}" style="margin-top:12px">Upload a .json file</label>
      <input type="file" id="updFile-${id}" accept="application/json,.json">
      <label class="lab" for="updPaste-${id}" style="margin-top:12px">…or paste the updated program JSON</label>
      <textarea id="updPaste-${id}" placeholder='{"startDate": "2027-01-04", ...}'></textarea>
      <label class="lab" for="updSummary-${id}" style="margin-top:12px">What changed? (optional)</label>
      <div class="field"><input id="updSummary-${id}" placeholder="Adjusted weeks 5–8 based on how testing went"></div>
      <p class="error-box" id="updErrors-${id}" role="alert" hidden></p>
      <button type="button" class="primary" id="updSubmit-${id}">Validate + save update</button>
      <p class="note-muted">Periods that have already happened can't be changed by an update — only the parts still ahead.</p>
    </div>`;
  }

  function wireProgramUpdateForm(id, onSaved) {
    const toggleBtn = document.getElementById(`update-${id}`);
    const form = document.getElementById(`updateForm-${id}`);
    const fileInput = document.getElementById(`updFile-${id}`);
    const pasteInput = document.getElementById(`updPaste-${id}`);
    const errBox = document.getElementById(`updErrors-${id}`);
    const submitBtn = document.getElementById(`updSubmit-${id}`);

    toggleBtn.onclick = () => { form.hidden = !form.hidden; };
    fileInput.onchange = async ev => { const f = ev.target.files[0]; if (f) pasteInput.value = await f.text(); };

    submitBtn.onclick = async () => {
      errBox.hidden = true;
      let content;
      try { content = JSON.parse(pasteInput.value); }
      catch (e) { showFormError(errBox, "That doesn't look like valid JSON — check for a missing comma or bracket."); return; }

      submitBtn.disabled = true; submitBtn.textContent = "Validating…";
      try {
        const res = await fetch(`/api/programs/${encodeURIComponent(id)}/versions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, changeSummary: document.getElementById(`updSummary-${id}`).value.trim() || null }),
        });
        if (res.status === 401) { showFormError(errBox, "Signed out — reload the page to sign back in."); return; }
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          const n = Array.isArray(body.details) ? body.details.length : 0;
          showFormError(errBox,
            n ? `Fix these issues and try again:\n${body.details.join("\n")}` : body.error || "Couldn't save the update.",
            n ? `Validation failed: ${n} issue${n === 1 ? "" : "s"}, see details` : body.error || "Couldn't save the update.");
          return;
        }
        if (body.warnings && body.warnings.length) {
          toast(`Update saved. Heads up: ${body.warnings.join(" ")}`, { long: true });
          setTimeout(() => location.reload(), 4000);
        } else {
          toast("Update saved — reloading…");
          setTimeout(() => location.reload(), 600);
        }
      } catch (e) {
        showFormError(errBox, "Network error — check your connection and try again.");
      } finally {
        submitBtn.disabled = false; submitBtn.textContent = "Validate + save update";
      }
    };
  }

  // "Adjust my schedule": repeat a missed week, copy make-up sessions into
  // another week, pause (push everything back N days), or skip an upcoming
  // week. Each shows a preview computed by the same pure function the server
  // runs (programEdit.js); confirming needs a value typed back, and a
  // successful change offers one-tap undo (it's saved as a new version).
  function adjustFormHTML(id) {
    const o = repeatOptions(rawProgram);
    if (!o.ok) return `<div class="update-form" id="adjustForm-${id}" hidden><p class="note-muted">${esc(o.reason)}</p></div>`;
    const weekOpts = (list, sel) => list.map(w => `<option value="${w.n}"${w.n === sel ? " selected" : ""}>Week ${w.n} · ${esc(w.phase)}${w.n === o.current ? " (this week)" : ""}</option>`).join("");
    return `<div class="update-form" id="adjustForm-${id}" hidden>
      <label class="lab" for="adjAction-${id}" style="margin-top:12px">What do you need?</label>
      <div class="field"><select id="adjAction-${id}">
        <option value="repeat-week">Repeat a missed week (or some of it)</option>
        <option value="copy-sessions">Add make-up sessions to another week</option>
        <option value="pause">Pause the schedule (sick, travel)</option>
        <option value="skip-week"${o.upcoming.length ? "" : " disabled"}>Skip an upcoming week</option>
      </select></div>
      <div id="adjSource-${id}">
        <label class="lab" for="adjSrc-${id}" style="margin-top:12px">Which week did you miss?</label>
        <div class="field"><select id="adjSrc-${id}">${weekOpts(o.sources, o.current)}</select></div>
        <fieldset class="rep-set"><legend class="lab">Which sessions</legend>
          <label id="adjAllLbl-${id}"><input type="radio" name="adjWhat-${id}" value="all" checked> The whole week</label>
          <label><input type="radio" name="adjWhat-${id}" value="some"> Only some sessions</label>
          <div id="adjKeys-${id}" hidden></div>
        </fieldset>
      </div>
      <div id="adjTarget-${id}" hidden>
        <label class="lab" for="adjTgt-${id}" style="margin-top:12px">Add them to which week?</label>
        <div class="field"><select id="adjTgt-${id}">${weekOpts(o.targets, o.next ?? o.current)}</select></div>
      </div>
      <div id="adjDays-${id}" hidden>
        <label class="lab" for="adjDaysIn-${id}" style="margin-top:12px">Pause for how many days?</label>
        <div class="field"><input id="adjDaysIn-${id}" type="number" min="1" max="60" value="7" inputmode="numeric"></div>
      </div>
      <div id="adjWeek-${id}" hidden>
        <label class="lab" for="adjWeekIn-${id}" style="margin-top:12px">Which upcoming week?</label>
        <div class="field"><select id="adjWeekIn-${id}">${weekOpts(o.upcoming, null)}</select></div>
      </div>
      <div class="note-muted" id="adjPreview-${id}" aria-live="polite" style="margin-top:12px"></div>
      <label class="lab" for="adjConfirm-${id}" style="margin-top:12px" id="adjConfirmLab-${id}"></label>
      <div class="field"><input id="adjConfirm-${id}" autocomplete="off" inputmode="numeric"></div>
      <p class="error-box" id="adjErrors-${id}" role="alert" hidden></p>
      <button type="button" class="primary" id="adjSubmit-${id}" disabled>Apply change</button>
      <p class="note-muted">Saved as a new program version, so nothing is overwritten and you can undo it right after. Your logged sessions are never touched.</p>
    </div>`;
  }

  function wireAdjustForm(id) {
    const q = s => document.getElementById(`${s}-${id}`);
    q("repeat").onclick = () => { q("adjustForm").hidden = !q("adjustForm").hidden; };
    const o = repeatOptions(rawProgram);
    if (!o.ok) return;
    const form = q("adjustForm");
    const action = () => q("adjAction").value;
    const what = () => (form.querySelector(`input[name="adjWhat-${id}"]:checked`) || {}).value;
    const num = el => Number(el.value);
    let lastSig = "";

    function renderKeys() {
      const info = o.sources.find(s => s.n === num(q("adjSrc")));
      q("adjKeys").innerHTML = info.sessions.map(s => `<label class="rep-key"><input type="checkbox" value="${esc(s.key)}"> ${esc(s.key)} · ${esc(s.title)}</label>`).join("");
      q("adjKeys").querySelectorAll("input").forEach(cb => cb.onchange = update);
    }
    // Builds the request for the chosen action, plus the value to type back.
    function params() {
      const a = action();
      const keys = what() === "all" ? null : Array.from(q("adjKeys").querySelectorAll("input:checked")).map(cb => cb.value);
      if (a === "repeat-week") return { p: { action: a, source: num(q("adjSrc")), sessions: keys }, confirm: num(q("adjSrc")), need: keys && !keys.length };
      if (a === "copy-sessions") return { p: { action: a, source: num(q("adjSrc")), sessions: keys, target: num(q("adjTgt")) }, confirm: num(q("adjTgt")), need: !keys || !keys.length };
      if (a === "pause") return { p: { action: a, days: num(q("adjDaysIn")) }, confirm: num(q("adjDaysIn")) };
      return { p: { action: a, week: num(q("adjWeekIn")) }, confirm: num(q("adjWeekIn")) };
    }
    function update() {
      const a = action();
      const usesSource = a === "repeat-week" || a === "copy-sessions";
      q("adjSource").hidden = !usesSource;
      q("adjTarget").hidden = a !== "copy-sessions";
      q("adjDays").hidden = a !== "pause";
      q("adjWeek").hidden = a !== "skip-week";
      // make-up sessions are always a chosen subset
      q("adjAllLbl").hidden = a === "copy-sessions";
      if (a === "copy-sessions") form.querySelector(`input[name="adjWhat-${id}"][value="some"]`).checked = true;
      q("adjKeys").hidden = what() !== "some";
      const btn = q("adjSubmit"), prev = q("adjPreview"), lab = q("adjConfirmLab"), inp = q("adjConfirm");
      btn.disabled = true; lab.textContent = "";
      let pr; try { pr = params(); } catch (e) { return; }
      const sig = JSON.stringify(pr.p);
      if (sig !== lastSig) { inp.value = ""; lastSig = sig; }
      if (pr.need) { prev.textContent = "Tick the sessions you missed."; return; }
      try {
        const r = applyAdjustment(rawProgram, pr.p);
        prev.innerHTML = `<strong>What will change</strong><br>${r.lines.map(esc).join("<br>")}`;
        lab.textContent = `Type ${pr.confirm} to confirm`;
        inp.oninput = () => { btn.disabled = inp.value.trim() !== String(pr.confirm); };
        btn.disabled = inp.value.trim() !== String(pr.confirm);
      } catch (e) {
        prev.textContent = e instanceof RepeatError ? e.message : "Couldn't work out that change.";
      }
    }
    renderKeys(); update();
    q("adjAction").onchange = update;
    q("adjSrc").onchange = () => { renderKeys(); update(); };
    [q("adjTgt"), q("adjWeekIn")].forEach(el => { el.onchange = update; });
    q("adjDaysIn").oninput = update;
    form.querySelectorAll(`input[type="radio"]`).forEach(r => r.onchange = update);

    q("adjSubmit").onclick = async () => {
      const errBox = q("adjErrors"), btn = q("adjSubmit");
      errBox.hidden = true; btn.disabled = true; btn.textContent = "Saving…";
      try {
        const res = await fetch(`/api/programs/${encodeURIComponent(id)}/adjust`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(params().p),
        });
        if (res.status === 401) { showFormError(errBox, "Signed out — reload the page to sign back in."); return; }
        const body = await res.json().catch(() => ({}));
        if (!res.ok) { showFormError(errBox, [body.error, ...(body.details || [])].filter(Boolean).join("\n") || "Couldn't save the change.", body.error || "Couldn't save the change."); return; }
        // Move half-finished drafts with their week (all removals first so
        // shifted keys can't collide with ones not yet moved).
        const moves = shiftDraftKeys(Object.keys(localStorage), body.weekShift);
        const vals = moves.map(([from]) => localStorage.getItem(from));
        moves.forEach(([from]) => localStorage.removeItem(from));
        moves.forEach(([, to], i) => { if (to && vals[i] != null) localStorage.setItem(to, vals[i]); });
        form.innerHTML = `<p><strong>Done.</strong> ${esc(body.summary)}.</p>
          <p class="note-muted">Saved as version ${body.versionNo}.</p>
          <button type="button" class="primary" id="adjReload-${id}">Reload to see it</button>
          <button type="button" class="link-btn" id="adjUndo-${id}">Undo</button>
          <p class="error-box" id="adjUndoErr-${id}" role="alert" hidden></p>`;
        q("adjReload").onclick = () => location.reload();
        q("adjUndo").onclick = async () => {
          const u = await fetch(`/api/programs/${encodeURIComponent(id)}/revert`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ toVersion: body.versionNo - 1 }),
          });
          if (u.ok) { toast("Undone — reloading…"); setTimeout(() => location.reload(), 600); return; }
          const ub = await u.json().catch(() => ({}));
          showFormError(q("adjUndoErr"), ub.error || "Couldn't undo.", ub.error || "Couldn't undo.");
        };
      } catch (e) {
        showFormError(errBox, "Network error — check your connection and try again.");
      } finally {
        if (btn.isConnected) { btn.textContent = "Apply change"; update(); }
      }
    };
  }

  async function loadProgramList(box) {
    box.innerHTML = `<p class="note-muted">Loading…</p>`;
    let programs;
    try {
      const res = await fetch("/api/programs");
      if (res.status === 401) { box.innerHTML = `<p class="empty">Signed out — reload the page to sign back in.</p>`; return; }
      if (!res.ok) throw new Error("bad status");
      ({ programs } = await res.json());
    } catch (e) {
      box.innerHTML = `<p class="empty">Couldn't load your programs. Check your connection and try again.</p>`;
      return;
    }
    if (!programs.length) { box.innerHTML = `<p class="empty">No programs yet — upload one below to get started.</p>`; return; }
    box.innerHTML = "";
    programs.forEach(p => {
      const row = document.createElement("div");
      row.className = "entry";
      const isCurrent = p.status === "current";
      row.innerHTML = `<div class="b" style="padding:12px 14px">
        <p><span class="x">${esc(p.name)}</span>${p.sport ? ` · ${esc(p.sport)}` : ""}</p>
        <p class="progress">${esc(p.status)} · v${p.versionCount}${p.startDate ? ` · starts ${esc(p.startDate)}` : ""}</p>
        ${isCurrent ? `<button type="button" class="link-btn" id="update-${esc(p.id)}">Update</button>${programMeta.programId === p.id && rawProgram ? ` <button type="button" class="link-btn" id="repeat-${esc(p.id)}">Adjust schedule</button>` : ""}` : `<button type="button" class="link-btn" data-activate="${esc(p.id)}">Activate</button>`}
        ${isCurrent ? programUpdateFormHTML(esc(p.id)) : ""}
        ${isCurrent && programMeta.programId === p.id && rawProgram ? adjustFormHTML(esc(p.id)) : ""}
      </div>`;
      box.appendChild(row);
      if (isCurrent) wireProgramUpdateForm(p.id);
      if (isCurrent && programMeta.programId === p.id && rawProgram) wireAdjustForm(p.id);
    });
    box.querySelectorAll("[data-activate]").forEach(btn => btn.onclick = async () => {
      btn.disabled = true; btn.textContent = "Activating…";
      try {
        const res = await fetch(`/api/programs/${encodeURIComponent(btn.dataset.activate)}/activate`, { method: "POST" });
        if (!res.ok) throw new Error("bad status");
        toast("Activated. Reloading…");
        setTimeout(() => location.reload(), 600);
      } catch (e) {
        toast("Couldn't activate that program"); btn.disabled = false; btn.textContent = "Activate";
      }
    });
  }

  function renderStart() {
    $("#phaseLine").textContent = "Getting started";
    app.innerHTML = `
      <div class="head"><div class="eyebrow">Program management</div><h1>Getting started</h1></div>
      ${P ? "" : `<p class="empty">You don't have a training program yet. Build one with Claude using the guide below, then upload it here.</p>`}
      <details class="panel" open>
        <summary><h2>Build a program with Claude</h2></summary>
        <div class="panel-body">
          <p class="note-muted">No coach or written plan yet? Use this guide in a chat with Claude to design one, then upload the result below.</p>
          <p class="kv"><a href="build-your-training-plan.md" target="_blank" rel="noopener">Program-building guide</a> <button type="button" class="link-btn" id="copyGuide">Copy the prompt</button></p>
          <textarea id="guideText" hidden readonly aria-label="Program-building guide text" style="width:100%;min-height:140px"></textarea>
          <p class="kv"><a href="program.schema.json" target="_blank" rel="noopener">Program schema (for Claude to follow)</a></p>
          <p class="kv"><a href="example-program.json" target="_blank" rel="noopener">Example program</a></p>
        </div>
      </details>
      <details class="panel" open>
        <summary><h2>Your programs</h2></summary>
        <div class="panel-body" id="progListBody"></div>
      </details>
      <details class="panel">
        <summary><h2>Upload a program</h2></summary>
        <div class="panel-body">
          <div class="grid2">
            <div><label class="lab" for="progName">Name</label><div class="field"><input id="progName" placeholder="2027 Off-season"></div></div>
            <div><label class="lab" for="progSport">Sport (optional)</label><div class="field"><input id="progSport" placeholder="ski"></div></div>
          </div>
          <label class="lab" for="progFile" style="margin-top:12px">Upload a .json file</label>
          <input type="file" id="progFile" accept="application/json,.json">
          <label class="lab" for="progPaste" style="margin-top:12px">…or paste program JSON</label>
          <textarea id="progPaste" placeholder='{"startDate": "2027-01-04", ...}'></textarea>
          <p class="error-box" id="uploadErrors" role="alert" hidden></p>
          <button type="button" class="primary" id="progUpload">Validate + create draft</button>
          <p class="note-muted">Creates a draft — it won't replace your active program until you tap Activate above.</p>
        </div>
      </details>`;

    // The demo has no account, so there's nothing to list or upload to.
    if (window.DEMO) {
      $("#progListBody").closest("details").remove();
      $("#progUpload").closest("details").remove();
      app.insertAdjacentHTML("beforeend", `<p class="note-muted">This is a demo. What you log stays in this browser, and programs can't be uploaded or changed.</p>`);
    } else loadProgramList($("#progListBody"));
    $("#copyGuide").onclick = async () => {
      try {
        const res = await fetch("build-your-training-plan.md");
        if (!res.ok) throw new Error("bad status");
        const text = await res.text();
        try { await navigator.clipboard.writeText(text); toast("Prompt copied. Paste it into a chat with Claude"); }
        catch (e) { const ta = $("#guideText"); ta.value = text; ta.hidden = false; ta.select(); toast("Select all and copy the text below"); }
      } catch (e) { toast("Couldn't load the guide. Open the link instead.", { err: true }); }
    };

    if (window.DEMO) return;
    $("#progFile").onchange = async ev => {
      const f = ev.target.files[0];
      if (f) $("#progPaste").value = await f.text();
    };

    $("#progUpload").onclick = async () => {
      const errBox = $("#uploadErrors");
      errBox.hidden = true;
      const name = $("#progName").value.trim();
      const sport = $("#progSport").value.trim();
      const raw = $("#progPaste").value;
      if (!name) { showFormError(errBox, "Name is required."); return; }
      let content;
      try { content = JSON.parse(raw); }
      catch (e) { showFormError(errBox, "That doesn't look like valid JSON — check for a missing comma or bracket."); return; }

      const btn = $("#progUpload");
      btn.disabled = true; btn.textContent = "Validating…";
      try {
        const res = await fetch("/api/programs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, sport: sport || null, content }),
        });
        if (res.status === 401) { showFormError(errBox, "Signed out — reload the page to sign back in."); return; }
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          const n = Array.isArray(body.details) ? body.details.length : 0;
          showFormError(errBox,
            n ? `Fix these issues and try again:\n${body.details.join("\n")}` : body.error || "Couldn't create the program.",
            n ? `Validation failed: ${n} issue${n === 1 ? "" : "s"}, see details` : body.error || "Couldn't create the program.");
          return;
        }
        if (body.warnings && body.warnings.length) {
          toast(`Draft created. Heads up: ${body.warnings.join(" ")}`, { long: true });
        } else {
          toast("Draft created. Activate it above when you're ready.");
        }
        $("#progName").value = ""; $("#progSport").value = ""; $("#progPaste").value = ""; $("#progFile").value = "";
        loadProgramList($("#progListBody"));
      } catch (e) {
        showFormError(errBox, "Network error — check your connection and try again.");
      } finally {
        btn.disabled = false; btn.textContent = "Validate + create draft";
      }
    };
  }

  /* ---------- shell ---------- */
  function render() {
    if (!P && view !== "start") view = "start"; // no program to log against, view Session/Log/Tests/Progress
    document.querySelectorAll(".nav button").forEach(b => b.setAttribute("aria-current", b.dataset.view === view));
    if (view === "session") renderSession();
    else if (view === "log") renderLog();
    else if (view === "tests") renderTests();
    else if (view === "progress") renderProgress();
    else renderStart();
    applySyncLock();
  }
  // Disable the save buttons while a sync pull is merging, so an edit can't
  // race the snapshot being applied. Re-applied after every render too.
  function applySyncLock() {
    const root = document.documentElement;
    const locked = root.hasAttribute("data-syncing"), failing = root.hasAttribute("data-sync-error");
    app.querySelectorAll("#saveBtn, .e-save").forEach(b => {
      b.disabled = locked;
      // A sync failure doesn't lose the save (it's kept on this device and
      // re-sent automatically), but say so on the button. The duplicate-save
      // prompt keeps priority over this label.
      if (b.dataset.armed) return;
      const base = b.dataset.base || (b.dataset.base = b.textContent);
      b.textContent = failing ? `${base} · sync failing, will retry` : base;
    });
    const retry = $("#retrySync");
    if (retry) retry.hidden = !failing;
  }
  window.addEventListener("ssl:sync-state", applySyncLock);
  onNav = v => { view = v; render(); window.scrollTo(0, 0); };
  // a background sync pull merged in data from another device; re-render
  // unless we're mid-session (a live re-render there would drop focus/typing)
  window.addEventListener("ssl:data-updated", () => { if (view !== "session") render(); });

  // theme: Auto (system) / Light / Dark, via a custom listbox (not a native
  // <select> — its open-state chrome is OS-rendered and ignores page CSS)
  const applyTheme = t => { if (t) document.documentElement.setAttribute("data-theme", t); else document.documentElement.removeAttribute("data-theme"); };
  const themeBtn = $("#themeBtn"), themeMenu = $("#themeMenu");
  const themeItems = () => Array.from(themeMenu.querySelectorAll("li"));
  const THEME_LABEL = { "": "Auto", light: "Light", dark: "Dark" };

  function setThemeUI(v) {
    themeBtn.textContent = THEME_LABEL[v];
    themeItems().forEach(li => li.setAttribute("aria-selected", String(li.dataset.value === v)));
  }
  function closeThemeMenu(focusBtn) {
    themeMenu.hidden = true; themeBtn.setAttribute("aria-expanded", "false");
    if (focusBtn) themeBtn.focus();
  }
  function openThemeMenu() {
    themeMenu.hidden = false; themeBtn.setAttribute("aria-expanded", "true");
    (themeItems().find(li => li.getAttribute("aria-selected") === "true") || themeItems()[0]).focus();
  }
  function selectTheme(v) { store.set(THEME, v || null); applyTheme(v || null); setThemeUI(v); }

  const storedTheme = store.get(THEME, null) || "";
  applyTheme(storedTheme || null);
  setThemeUI(storedTheme);

  themeBtn.onclick = () => (themeMenu.hidden ? openThemeMenu() : closeThemeMenu(false));
  themeItems().forEach(li => {
    li.onclick = () => { selectTheme(li.dataset.value); closeThemeMenu(true); };
    li.onkeydown = e => {
      const items = themeItems(), i = items.indexOf(li);
      if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectTheme(li.dataset.value); closeThemeMenu(true); }
      else if (e.key === "Escape") { closeThemeMenu(true); }
      else if (e.key === "Tab") { closeThemeMenu(false); }
    };
  });
  document.addEventListener("click", e => { if (!themeMenu.hidden && !e.target.closest(".theme-picker")) closeThemeMenu(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !themeMenu.hidden) closeThemeMenu(true); });

  // keep the screen on while logging, where allowed
  async function wake() { try { if (navigator.wakeLock && document.visibilityState === "visible") await navigator.wakeLock.request("screen"); } catch (e) {} }
  document.addEventListener("visibilitychange", wake); wake();

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  render();
})();
