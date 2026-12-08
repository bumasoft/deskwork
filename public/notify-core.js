/* notify-core — one source of truth for how a need reads, how it is tagged, and how often it
   says itself again. Imported by app.js (a dynamic import, so the app stays a plain script) and
   by sw.js (registered with {type:"module"}). Both sides must agree on the tag and the claim key
   or two tabs bark about one event; keeping the two formulas here is the whole reason for the file.

   A "need" is the ledger's record of a desk waiting on the human:
     { ws, need: "error"|"question"|"turn"|"test", seq, turn, questionId, headline, at }
   `seq` is the ledger's own counter — the only thing stable enough to claim on. */

/* Re-alerts for a need that stays open are the server's ladder (ATTENTION_LADDER in
   server/agent.js) — a reminder whose timer lives in a service worker is one Chrome can cancel by
   being bored. Nothing here needs the schedule; the worker only ever receives a rung. */
export const CATCHUP_CAP = 3; // banners at most, then one roll-up line
export const CLAIM_TTL = 24 * 3600e3; // a claim older than a day cannot suppress anything fresh
/* Which need wins the ledger. It lives next to the strings it decides between so the two cannot
   drift apart; the server (server/store.js recomputeAttention) applies the same order. */
export const PRIORITY = { test: 0, turn: 1, question: 2, error: 3 };

export const NEED_LABEL = {
  error: "the assistant stepped away",
  question: "the assistant is asking",
  turn: "the assistant finished their turn",
  test: "this is a test knock",
};

/* With "hide the words" on, nothing the desk said travels to the notification — macOS shows
   notification content on the lock screen, and the desk holds the human's own papers. */
export const PRIVATE_BODY = {
  error: "something went wrong at a desk — open DeskWork",
  question: "the assistant is waiting for an answer — open DeskWork",
  turn: "a hand-over note is waiting to be read — open DeskWork",
  test: "if you can read this, knocks arrive",
};

export const flat = (s, n = 110) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

export const tagFor = (ws, need) => `kw-${ws}-${need || "need"}`;
export const catchupTag = (ws) => `kw-${ws}-catchup`;
/* One claim per (desk, need, seq): the same need at the same seq is announced once per browser,
   however many tabs saw the frame that carried it. */
export const claimKeyFor = (ws, need, seq) => `${ws}|${need}|${seq}`;

/* A review is a question with a list inside it, and the human should be able to tell from the lock
   screen whether they are being asked one sentence or ten. It rides the "question" need — same rail,
   same ladder — so this label is the only place the difference has to be said. */
const needLabel = (rec) => (rec.need === "question" && rec.review ? "the assistant wants its assumptions checked" : NEED_LABEL[rec.need]);

export function titleFor(rec, name) {
  if (rec.need === "test") return "DeskWork — this is a test knock";
  return `${name} — ${needLabel(rec) || "a desk needs you"}`;
}

export function bodyFor(rec, name, { priv = false } = {}) {
  if (priv) return PRIVATE_BODY[rec.need] || "something is waiting — open DeskWork";
  return flat(rec.headline) || needLabel(rec) || `${name} needs you`;
}

/* The options both sides hand to showNotification. `tag` per need (not per desk) so a finished
   turn never erases an unanswered question on the same desk; `renotify` only for escalations,
   which must re-present the existing banner instead of stacking a second one. */
export function optionsFor(rec, name, { priv = false, memoTurn = null, renotify = false, silent = false } = {}) {
  return {
    body: bodyFor(rec, name, { priv }),
    tag: tagFor(rec.ws, rec.need),
    // clicking lands on the memo itself, or on the question that is holding the turn
    data: {
      desk: rec.ws,
      memo: rec.turn ?? memoTurn ?? null,
      ask: rec.questionId ?? null,
      need: rec.need,
      seq: rec.seq ?? null,
    },
    requireInteraction: rec.need === "question" || rec.need === "error",
    renotify,
    // Chrome refuses renotify:true unless the notification is persistent or carries a timestamp;
    // an escalation must re-bounce the existing banner without becoming impossible to dismiss
    ...(renotify ? { timestamp: Date.now() } : {}),
    silent,
  };
}

/* A ledger record as the wire and the claim layer want it. */
export function recFrom(ev) {
  return {
    ws: ev.w,
    need: ev.need,
    seq: ev.seq,
    turn: ev.turn ?? null,
    questionId: ev.questionId ?? null,
    headline: ev.headline || NEED_LABEL[ev.need] || "",
    at: ev.at ?? null,
  };
}

export const isQuiet = (prefs) => !!(prefs && prefs.muted);
export const needsAttention = (rec) => !!rec && !!rec.need && rec.need !== "test";

/* Catch-up ordering: the need that has waited longest speaks first. */
export function oldestFirst(recs) {
  return [...recs].sort((a, b) => (a.at || 0) - (b.at || 0) || String(a.ws).localeCompare(String(b.ws)));
}
