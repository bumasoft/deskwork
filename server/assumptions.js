/**
 * The assumption review — the one place that decides what a review is and how it reads.
 *
 * The assistant opens a review when the desk asked it to ("check assumptions", the pad's tick beside
 * "mark your doubts"), and then WAITS: the turn does not go on until the human has looked at the list.
 * The record lives in the desk (`.desk/assumptions.json`), the browser in a modal, and the extension
 * (server/deskwork.ts, tool `review_assumptions`) polls until it is answered.
 *
 * Why a file and not memory: a review holds a running turn, and a tab that reloads, a second window,
 * or a server that restarts must all be able to show the same list and take the same answer. Keeping
 * the wording here — and only here — means the modal, the tool result, the ledger line and the memo
 * read as one voice rather than four paraphrases of the same event.
 *
 * A review is `open` until exactly one of these happens:
 *   answered   the human went through it and pressed send (verdicts and notes are the record)
 *   dismissed  the human set it aside; the assistant proceeds on its assumptions as written
 *   expired    the turn ended under it (step back, a dead process, traces cleared) — nobody is waiting
 */

export const REVIEW_LIMITS = { items: 12, assumption: 400, why: 240, note: 600, kept: 40 };
export const VERDICTS = ["right", "wrong"];

/* flatten one line of prose, and never let a stray object in the file become a wall of JSON */
const line = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/* What the assistant sent, made safe: a review with no assumptions is not a review. Two identical
   sentences are one assumption — an assistant listing the same thing twice is not asking twice. */
export function cleanReviewItems(items) {
  const seen = new Set();
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    const assumption = line(typeof it === "string" ? it : it?.assumption, REVIEW_LIMITS.assumption);
    if (!assumption) continue;
    const key = assumption.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const why = line(typeof it === "object" ? it?.why : "", REVIEW_LIMITS.why);
    out.push({ assumption, why, verdict: null, note: "" });
    if (out.length >= REVIEW_LIMITS.items) break;
  }
  return out;
}

/* The line the ledger, the tray and the notification carry. Short, and it says the thing the human
   has to do rather than the machinery that is doing it. */
export function reviewHeadline(review) {
  const n = review?.items?.length || 0;
  if (!n) return "the assistant wants you to check its assumptions";
  const what = `${n} assumption${n === 1 ? "" : "s"}`;
  return review?.kind === "new"
    ? `the assistant has ${n} new assumption${n === 1 ? "" : "s"} for you to check`
    : `check ${what} before the assistant starts`;
}

/* Counted, not narrated: what the human actually settled, for the memo and the tool result. */
export function reviewSummary(reviews) {
  const list = (Array.isArray(reviews) ? reviews : []).filter((r) => r && r.status === "answered");
  if (!list.length) return null;
  const items = list.flatMap((r) => r.items || []);
  /* `unchecked` is not a rounded-off "confirmed": a row the human sent without a verdict is exactly
     that, and the memo says so — the difference between "I read it and it is right" and "I did not look
     at it" is the whole value of the review, so it is counted apart rather than folded in. */
  return {
    rounds: list.length,
    checked: items.length,
    corrected: items.filter((i) => i.verdict === "wrong").length,
    confirmed: items.filter((i) => i.verdict === "right").length,
    unchecked: items.filter((i) => i.verdict !== "right" && i.verdict !== "wrong").length,
    noted: items.filter((i) => (i.note || "").trim()).length,
    assumptions: items.slice(0, 6).map((i) => ({
      assumption: i.assumption,
      verdict: i.verdict === "wrong" ? "wrong" : i.verdict === "right" ? "right" : "unchecked",
      note: (i.note || "").trim(),
    })),
  };
}

/* What the assistant is told when the review comes back. The notes are the point: a confirmation is
   permission, a correction is an instruction, and a sentence that says so is what stops an assistant
   from reading "not right" as a suggestion it may weigh. */
export function reviewAnswerText(review) {
  if (!review) return "(the review could not be read back — proceed, and state your assumptions in the memo.)";
  if (review.status === "dismissed")
    return (
      "(The human set the review aside without answering. Proceed with your best judgment, and state every " +
      "assumption you kept in your reply and your memo, so it can be corrected next time.)"
    );
  if (review.status === "expired")
    return /stepped the turn back/i.test(review.endedWhy || "")
      ? "(The human stepped the turn back before answering. Stop where you are: say what you were about to assume and where you left off, and do no further work.)"
      : "(The review closed without an answer — the turn it belonged to has ended. Carry on with your best judgment.)";
  const rows = (review.items || []).map((it, i) => {
    const verdict = it.verdict === "wrong" ? "NOT RIGHT" : it.verdict === "right" ? "confirmed" : "no verdict from the human — left to your judgment";
    const note = (it.note || "").trim();
    return `${i + 1}. "${it.assumption}" — ${verdict}${note ? `\n   The human wrote: ${note}` : ""}`;
  });
  const corrected = (review.items || []).filter((i) => i.verdict === "wrong").length;
  return (
    `The human reviewed your assumptions (round ${review.round || 1} of this turn).\n\n` +
    `${rows.join("\n")}\n\n` +
    (corrected
      ? "A correction is an instruction, not a suggestion: do not build on the version they corrected. "
      : "A confirmation is permission to build on exactly the sentence they read. ") +
    ((review.items || []).some((i) => i.verdict !== "right" && i.verdict !== "wrong")
      ? "Where a row carries no verdict, the human left the decision to you — say in your reply which way you went. "
      : "") +
    "Their notes are instructions too — including the ones attached to a confirmed assumption. " +
    "If the work makes you depend on something that was not in this list, call review_assumptions again " +
    "with just the new ones (kind \"new\"); never re-ask about a sentence that has already been reviewed."
  );
}