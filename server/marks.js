/* Marginalia — anchors: how a mark stays attached to a paper that keeps being rewritten.

   A mark is a human's sentence about one span of a file the assistant rewrites wholesale. Offsets
   alone are therefore worthless: they die in the first turn. This module treats the QUOTE as the
   identity of an anchor and the offsets as a hint — the way a real editor's "page 4, third paragraph"
   survives a re-typesetting only because the sentence is still recognisable.

   Resolution runs through three cheap stages and stops at the first that works:

     exact      the quote is still there word for word
     moved      the words are there, the markdown or the whitespace around them is not, or it moved
     rewritten  only part of the wording survives — for a `keep`, the clause was edited under
     orphaned   nothing resembling it is left: say so, keep the quote, keep the mark

   Every stage prefers the candidate nearest the old offset, because a mark that stayed put should
   stay put. `orphaned` is the honest state; silent loss is the only unacceptable outcome.

   Pure string functions, no I/O: store.js owns the file, this owns the reasoning, and a probe can
   drive this module directly.
*/
import { createHash } from "node:crypto";

export const MARK_KINDS = ["query", "objection", "keep", "attention", "doubt"];
// which pen writes which kind — the pencil is only ever the assistant's recorded doubt
export const HUMAN_KINDS = ["query", "objection", "keep", "attention"];
export const AGENT_KINDS = ["doubt"];
/* Closed means the human's sentence has been dealt with. `orphaned` is NOT closed: the mark still
   wants something, it has merely lost its place in the paper. */
export const MARK_STATUS = ["open", "worked", "answered", "declined", "seen", "orphaned"];
export const CLOSED_STATUS = new Set(["worked", "answered", "declined", "seen"]);

// Beyond this the margin is decoration. A paper with twelve doubts has no doubts.
export const MAX_DOUBTS_PER_SHEET = 5;

const MAX_QUOTE = 4000; // long enough to be findable, short enough to display
const CONTEXT = 80; // chars of context kept either side — for the human, and for tie-breaks
const SHINGLE_FLOOR = 0.6; // below this the resemblance is not the same sentence

export const isOpen = (m) => !m.shelvedAt && !CLOSED_STATUS.has(m.status);

/* An ANSWER is not history.

   `isOpen` answers one question — is the human still owed something — and the tray, the badges and the
   card counts all ask exactly that. It is the wrong question for the margin's other direction. When the
   human settles one of the assistant's doubts (the UI's `answered`, or its `settled it`, which stores
   `worked`) the mark CLOSES and instantly vanishes from every reader that asks `isOpen`: the summoning
   brief stops naming it, `desk.mjs marks` filters it out, and the assistant implements the spec as if it
   had never been told. The whole point of the pencil was to get these sentences out of the human.

   So: a closed mark whose closing words were written by the HUMAN is work owed BACK to the assistant.
   `resolution.by` is what tells the two closings apart — the desk refuses the red pen from the pencil in
   every other direction, and this is the same guard, read the other way. */
export const answerNote = (m) => {
  const note = String(m?.resolution?.note ?? "").replace(/\s+/g, " ").trim();
  return note ? note : null;
};

/* The human's own answers, oldest first, in their own words. `answers` is an append-only log written by
   store.setMarkStatus; `resolution` may later be overwritten when the assistant closes the mark, and the
   human's sentence must survive that. Rows written before `answers` existed are reconstructed from
   `resolution` so nobody's margin loses its history. */
export function humanAnswers(m) {
  const log = Array.isArray(m?.answers) ? m.answers.filter((a) => a?.by === "human" && String(a.note || "").trim()) : [];
  if (!log.length && m?.resolution?.note && resolutionBy(m) === "human")
    log.push({ by: "human", note: m.resolution.note, at: m.resolution.at || m.workedAt || m.createdAt || null });
  return log;
}

// who wrote the closing note: recorded on new writes, inferred for the rows that predate the field
function resolutionBy(m) {
  const by = m?.resolution?.by;
  if (by === "human" || by === "agent") return by;
  if (m?.resolution?.note == null || !String(m.resolution.note).trim()) return null;
  /* Before `by` there was nothing to go on except the shape of the desk: an `answered` mark written by
     the pencil, closed as answered, was the human pressing the answer button — the assistant's own door
     closes a doubt as `worked` (I did the thing) or `declined` (I am not). Better than nothing, and only
     ever consulted for rows that carry no `by`. */
  return m?.author === "agent" && m?.kind === "doubt" && m?.status === "answered" ? "human" : null;
}

/* The predicate every reader that used to say `isOpen` must now ask alongside it. The status does not
   matter: an answer the human gave is an input whether the mark is closed, reopened, or orphaned by a
   rewrite — which is the case that used to swallow it, since a lost span is not `open` in any sense. */
export const awaitsAgent = (m) => !!m && !m.shelvedAt && !!answerNote(m) && resolutionBy(m) === "human";

/* The same answer, on a paper the human has put away. It is still unread — shelving a sheet must not silently
   clear a debt the assistant owes — but only the summoning brief asks for these: the counts, the badges and
   the tray speak for the desk that is down, not the shelf. */
export const answersAway = (m) => !!m && !!m.shelvedAt && !!answerNote(m) && resolutionBy(m) === "human";

export function textRev(text) {
  return createHash("sha1").update(String(text ?? "")).digest("hex").slice(0, 12);
}

/* Fold for comparison: NFKC, caseless, whitespace collapsed to single spaces. Also drops markdown
   syntax, because a quote is taken from the RENDERED paper and must be findable in the SOURCE:
   heading hashes, blockquote `>`, list bullets and numbers, backslash escapes, emphasis/strike/code
   markers, and link syntax reduced to its label.

   Dropping every `*`, `_`, `~` and backtick is crude — a `*` inside a code span is real text — and it
   is safe only because BOTH sides are folded by this same function: a quote containing `snake_case`
   loses the same underscores its source does, so they still meet. Where it does cost something it
   costs precision on a fallback match, and a fallback is always reported below confidence 1.
   Chars are dropped, never rewritten, so the fold keeps an index back to the source. */
const DROP = new Set(["*", "_", "~", "`"]);
export function foldMd(s) {
  const raw = String(s ?? "").normalize("NFKC").toLowerCase().replace(/\r\n?/g, "\n");
  const out = [];
  const map = [];
  let space = false;
  const push = (ch, at) => {
    if (/\s/.test(ch)) { space = true; return; }
    if (space && out.length) { out.push(" "); map.push(at); }
    space = false;
    out.push(ch);
    map.push(at);
  };
  const LEAD = /^(?:\s*(?:>|\#{1,6}|[-*+]|\d+[.)]))+\s*/;
  let pos = 0;
  for (const line of raw.split("\n")) {
    const lead = LEAD.exec(line);
    let body = line;
    let base = pos;
    if (lead) { body = line.slice(lead[0].length); base += lead[0].length; }
    let k = 0;
    while (k < body.length) {
      const ch = body[k];
      const at = base + k;
      if (ch === "\\" && (DROP.has(body[k + 1]) || "\\[]()<>()".includes(body[k + 1] || ""))) { k++; continue; }
      if (DROP.has(ch)) {
        let run = 1;
        while (body[k + run] === ch) run++; // drop the whole marker run
        k += run;
        continue;
      }
      if (ch === "[") {
        const link = /^\[([^\]]*)\]\([^)]*\)/.exec(body.slice(k));
        if (link) {
          for (let j = 0; j < link[1].length; j++) push(link[1][j], at + 1 + j);
          k += link[0].length;
          continue;
        }
      }
      push(ch, at);
      k++;
    }
    pos += line.length + 1;
  }
  return { text: out.join("").replace(/^ /, ""), map };
}

const words = (s) => String(s).split(" ").filter(Boolean);

function shingleSet(list, n = 4) {
  const set = new Set();
  if (!list.length) return set;
  if (list.length < n) { set.add(list.join(" ")); return set; }
  for (let i = 0; i + n <= list.length; i++) set.add(list.slice(i, i + n).join(" "));
  return set;
}

/* Where does `needle` sit in `hay`? Context decides first, distance second.

   Distance alone is not enough: when a paper grows a second copy of a paragraph, the copy nearest the
   old offset is not the passage the human marked. So every occurrence is scored by whether the
   `before`/`after` context saved at mark time still hugs it, and only ties fall to "stay where you
   were". A mark that stayed put stays put; a mark whose paragraph moved follows its paragraph. */
function occurrences(hay, needle) {
  const at = [];
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) at.push(i);
  return at;
}

function pickOccurrence(hay, needle, near, before, after) {
  const list = occurrences(hay, needle);
  if (!list.length) return -1;
  if (list.length === 1) return list[0];
  const score = (i) =>
    (before && hay.slice(Math.max(0, i - before.length), i) === before ? 2 : 0) +
    (after && hay.slice(i + needle.length, i + needle.length + after.length) === after ? 2 : 0);
  let best = null;
  for (const i of list) {
    const s = score(i);
    const d = near == null || near < 0 ? 0 : Math.abs(i - near);
    if (!best || s > best.s || (s === best.s && d < best.d)) best = { i, s, d };
  }
  return best.i;
}

/* Best fuzzy placement, by vote. Every 4-word shingle of the quote casts a vote for each position in
   the folded document that contains it; the window with the most votes wins, ties going to the
   candidate nearest where the mark used to be — which is what carries a mark across a paper that was
   appended to rather than rewritten. The denominator is the window's own shingle count, which is
   constant for interior windows, so this is Jaccard by approximation and reports itself as
   confidence below 1 rather than pretending to be an exact match. */
function shingleSearch(folded, foldMap, quoteFold, near) {
  const qWords = words(quoteFold);
  if (qWords.length < 3) return null;
  const qSh = [...shingleSet(qWords)];
  const all = folded.split(" ").filter(Boolean);
  const span = Math.min(all.length, Math.max(qWords.length, 4) + 2);
  if (all.length < 3) return null;
  const at = new Map(); // doc position -> folded-source offset
  const votes = new Map(); // doc position -> matched shingles
  const qIndex = new Map();
  for (const s of qSh) qIndex.set(s, true);
  for (let i = 0; i + 4 <= all.length; i++) {
    const sh = all.slice(i, i + 4).join(" ");
    if (!qIndex.has(sh)) continue;
    votes.set(i, (votes.get(i) || 0) + 1);
    at.set(i, foldMap[i]);
  }
  if (!votes.size) return null;
  const denom = Math.max(qSh.length, Math.max(1, span - 3)) + qSh.length; // union, approximately
  let best = null;
  for (const [i, n] of votes) {
    // a window is credited for shingles matched anywhere inside it, so gather the neighbourhood
    let total = n;
    for (let j = Math.max(0, i - span); j <= i + span; j++) if (j !== i && votes.has(j)) total++;
    const score = total / denom;
    const src = at.get(i);
    if (src == null) continue;
    const d = near == null || near < 0 ? 0 : Math.abs(src - near);
    if (!best || score > best.score + 0.05 || (Math.abs(score - best.score) <= 0.05 && d < best.d))
      best = { score, src, d };
  }
  if (!best || best.score < SHINGLE_FLOOR) return null;
  return { start: best.src, confidence: Number(Math.min(0.99, best.score).toFixed(2)) };
}

/* Resolve one anchor against the current text of its sheet. Only `quote` is required; `start` is a
   hint (the last known offset). `how` is what the memo and the margin report. */
export function resolveAnchor(text, anchor) {
  const quote = String(anchor?.quote ?? "");
  const src = String(text ?? "");
  const near = Number.isInteger(anchor?.start) && anchor.start >= 0 ? anchor.start : -1;
  if (!quote.trim())
    return { how: "orphaned", start: near < 0 ? 0 : Math.min(near, src.length), end: near < 0 ? 0 : Math.min(near, src.length), confidence: 0 };

  // 1 · still there, word for word
  const ex = pickOccurrence(src, quote, near, anchor?.before, anchor?.after);
  if (ex >= 0) return { how: "exact", start: ex, end: ex + quote.length, confidence: 1 };

  // 2 · the words are there; the markup or the layout is not
  const want = foldMd(quote).text;
  if (want) {
    const f = foldMd(src);
    const at = pickOccurrence(f.text, want, near >= 0 ? indexNear(f, near) : -1, null, null);
    if (at >= 0) {
      const start = f.map[at];
      const stop = f.map[Math.min(f.map.length - 1, at + want.length - 1)];
      if (start != null && stop != null) {
        const same = src.slice(start, stop + 1) === quote;
        return { how: same ? "exact" : "moved", start, end: stop + 1, confidence: same ? 1 : 0.95 };
      }
    }
  }

  // 3 · the wording itself partly survives
  const f = foldMd(src);
  const hit = shingleSearch(f.text, f.map, foldMd(quote).text, near);
  if (hit) {
    const end = Math.min(src.length, hit.start + Math.max(1, quote.length));
    return { how: hit.confidence >= 0.9 ? "moved" : "rewritten", start: hit.start, end, confidence: hit.confidence };
  }

  // 4 · nothing resembling it is left
  const at = near < 0 ? 0 : Math.min(near, src.length);
  return { how: "orphaned", start: at, end: at, confidence: 0 };
}

// the fold index nearest a source offset, so stage 2 can honour "stay where you were"
function indexNear(f, srcAt) {
  const i = f.map.findIndex((s) => s >= srcAt);
  return i < 0 ? f.map.length : i;
}

/* Build the anchor when a mark is placed. The client sends a quote and, when it worked one out, a
   source line range from md.js's block attribution — but the span is re-derived here regardless, so a
   sloppy or hostile client cannot record a mark pointing at text it never selected. */
export function makeSpanAnchor(text, { quote, before, after, start, end, block } = {}) {
  const q = String(quote ?? "").replace(/\s+$/, "").slice(0, MAX_QUOTE);
  const r = resolveAnchor(text, { quote: q, start: Number.isInteger(start) ? start : -1 });
  const lost = r.how === "orphaned";
  return {
    type: "span",
    start: lost && Number.isInteger(start) ? start : r.start,
    end: lost && Number.isInteger(end) ? end : r.end,
    quote: q,
    before: String(before ?? "").slice(-CONTEXT),
    after: String(after ?? "").slice(0, CONTEXT),
    block: Array.isArray(block) && block.length === 2 ? [Number(block[0]), Number(block[1])] : null,
    rev: textRev(text),
    confidence: lost ? 0 : r.confidence,
    how: r.how,
    // a mark that could not be placed the instant it was made is worth saying so about
    unresolved: lost,
  };
}

/* Re-anchor the open marks on a sheet whose bytes changed. Returns what moved, and the verdict per
   mark — which is also how a `keep` gets checked: `rewritten` means the clause was edited under,
   `orphaned` means it is gone. */
export function reanchorSheet(text, marks) {
  const rev = textRev(text);
  const moved = [];
  for (const m of marks) {
    if (m.anchor?.type !== "span") continue;
    if (m.anchor.rev === rev) continue; // this sheet did not move: nothing to re-find
    const a = m.anchor;
    const wasStart = a.start;
    const wasStatus = m.status;
    const r = resolveAnchor(text, a);
    a.start = r.start;
    a.end = r.end;
    a.confidence = r.confidence;
    a.how = r.how;
    a.rev = rev;
    if (r.how === "orphaned") {
      /* Only a mark that was still owed something can lose its place. A mark the human already settled, or
         the assistant already worked, stays closed: a rewrite of the paper does not un-answer a sentence,
         and flipping a closed mark back to `orphaned` is how an answer left the desk twice — once unread, once
         as phantom work. The anchor still reports `orphaned`, so the keep-check and the memo keep their proof. */
      if (isOpen(m) && m.status !== "orphaned") { m.status = "orphaned"; m.orphanedAt = Date.now(); }
    } else if (m.status === "orphaned" && !m.workedAt) {
      m.status = "open"; // the words came back; the mark is a mark again
      delete m.orphanedAt;
    }
    if (wasStart !== a.start || wasStatus !== m.status)
      moved.push({ id: m.id, mark: m.id, how: r.how, from: wasStart, to: a.start, confidence: a.confidence });
  }
  return moved;
}

/* What the summoning brief says about a sheet with marks on it: work is owed there, and the assistant
   must not have to read the paper to discover it. TWO directions, because the margin has two pens:
   what the human still has to be given (`OPEN MARKS`), and what the human has already given and the
   assistant has not used (`ANSWERED`). A sheet with only answers on it is exactly the case the old
   version threw away — nothing open, nothing said, the answer never read.

   AC-1. Quietly, and in one line per sheet. What the assistant must learn is that marks exist and
   what they hold; how much detail fits depends on how many there are. One or two, quote them — that is
   the case where reading the line should be enough to act. A pile, count them — the brief is a fixed
   budget (store.brief caps at ~4000 chars for the whole desk), and a 40-mark sheet would otherwise
   evict every other sheet from the summoning. Either way `desk.mjs marks` is the full text. */
const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

export function briefLine(marks) {
  const list = marks || [];
  const open = list.filter(isOpen);
  // a mark that is open AND carries an answer is one work item, said once: the open half quotes the answer in
  const ans = list.filter((m) => !isOpen(m) && awaitsAgent(m));
  return openBriefLine(open) + answerBriefLine(ans);
}

function openBriefLine(open) {
  if (!open.length) return "";
  const lost = open.filter((m) => (m.status || "open") === "orphaned").length;
  const orphanNote = lost ? `; ${lost} orphaned — the paper moved, see the margin` : "";
  const head = (n) => `(${n} OPEN MARK${n === 1 ? "" : "S"}: `;
  if (open.length <= 3) {
    const said = open.map((m) => {
      const where = String(m.anchor?.quote || m.anchor?.text || m.body || "").replace(/\s+/g, " ").trim();
      const gist = String(m.body || "").replace(/\s+/g, " ").trim();
      const shown = where.length > 40 ? where.slice(0, 40) + "…" : where;
      const said2 = gist.length > 34 ? gist.slice(0, 34) + "…" : gist;
      // a reopened mark still carries the answer that closed it once — say it, or the assistant reads half a sentence
      const back = humanAnswers(m).slice(-1)[0];
      const answer = back ? ` → they answered “${clip(back.note, 60)}”` : "";
      return `${m.kind} on “${shown}”${said2 && said2 !== shown ? ` — ${said2}` : ""}${answer}`;
    });
    return ` ${head(open.length)}${said.join("; ")}${orphanNote})`;
  }
  const by = {};
  for (const m of open) by[m.kind] = (by[m.kind] || 0) + 1;
  // pluralised by hand, because "20 querys" is the sort of slip that makes a system voice look stupid
  const PLURAL = { query: "queries", objection: "objections", keep: "keeps", doubt: "doubts", attention: "attention" };
  const parts = Object.entries(by)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${n} ${n === 1 ? k : PLURAL[k] || k + "s"}`);
  // the orphan count is a qualifier on the total, not another kind: an orphaned objection is still an
  // objection, and a list that names it twice tells the assistant there are two things to do
  return ` ${head(open.length)}${parts.join(", ")}${orphanNote})`;
}

/* The answered half of the line. Quoting the human's own words here is the point: an assistant that is
   told "2 answered" and goes looking is the same failure with an extra step, so a small number is
   written out in full and only a pile falls back to a count. */
function answerBriefLine(ans) {
  if (!ans.length) return "";
  if (ans.length > 3) return ` (${ans.length} ANSWERED: the human settled marks in the margin you have not acknowledged — read them: desk.mjs marks)`;
  const said = ans.map((m) => {
    const where = clip(m.anchor?.quote || m.anchor?.text || m.body, 40);
    const words = clip(answerNote(m), 80);
    return where ? `on “${where}” the human wrote “${words}”` : `the human wrote “${words}”`;
  });
  return ` (${ans.length} ANSWERED: ${said.join("; ")} — their answer outranks your guess: use it, do not re-ask, close the mark)`;
}

/* A field anchor: a mark on a memo, which is structured rather than prose, so there is nothing to
   fuzzy-match. `{ type:"field", turn, field, index }`. The high-value case is a query pinned to a
   question the assistant asked and nobody ever answered — the reason this exists. */
export function resolveFieldAnchor(memo, anchor) {
  const { field, index } = anchor || {};
  if (!memo || field == null) return { how: "orphaned", text: "" };
  const v = field === "questions" || field === "openItems" || field === "assumptions"
    ? (memo[field] || [])[Number(index)]
    : memo[field];
  if (v == null) return { how: "orphaned", text: "" };
  const text = typeof v === "string" ? v : v?.asked || v?.label || v?.headline || JSON.stringify(v);
  return { how: "exact", text: String(text ?? "") };
}

/* One line for the tray and the card: what the desk is owed, in the human's own words. */
export function markExcerpt(m, n = 90) {
  const s = String(m.body || m.anchor?.quote || "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
