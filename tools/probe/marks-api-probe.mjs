/* marks-api-probe.mjs — Marginalia, end to end over the real HTTP API.

   AC-2..AC-8 of the spec, against a live server on a desk this probe creates and destroys. It never
   touches a desk it did not make: it creates `marginalia-smoke`, works only inside it, then deletes
   it and puts the server's active desk back where it found it.

     node tools/probe/marks-api-probe.mjs            # DESKWORK_API or http://127.0.0.1:8787
     DESKWORK_API=http://127.0.0.1:8899 node tools/probe/marks-api-probe.mjs

   Two halves, honestly labelled. Everything the human or the assistant can reach goes over the wire.
   The two turn-end actions with no route of their own — the re-anchor sweep and `fireDesk` — are
   invoked in-process against the same files, which is exactly how agent.js reaches them; the desk
   never runs a second copy of that logic, so neither does this.
*/
import { Store } from "../../server/store.js";
import { promises as fs } from "node:fs";
import path from "node:path";

import { withToken } from "./apitoken.mjs";

const BASE = (process.env.DESKWORK_API || "http://127.0.0.1:8787").replace(/\/+$/, "");
const DESK_NAME = "marginalia-smoke";

let pass = 0;
let fail = 0;
const verdict = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  ok    ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`); }
};

async function call(method, route, body, ws) {
  const url = new URL(route, BASE);
  if (ws) url.searchParams.set("ws", ws);
  const init = { method, signal: AbortSignal.timeout(15000), headers: withToken() };
  if (body !== undefined) {
    init.headers = withToken({ "content-type": "application/json" });
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, body: json, text };
}
// a call that is expected to be refused: returns the status + message rather than throwing
const refused = async (...a) => {
  const r = await call(...a);
  return { refused: !r.status.toString().startsWith("2"), status: r.status, error: r.body?.error || r.text.slice(0, 80) };
};

const PAPER = `# The One Pager

The KCT a user pays for inference goes to the treasury, which means the user is buying
a stake in the network rather than a meter.

## Numbers

- Compute cost: 0.4 KCT per query
- Margin: 12 percent
`;

/* Rewritten by "the assistant": the preamble moves every offset below it, the kept clause is kept
   verbatim, and the objected-to line is edited. That is the case the anchoring exists for. */
const REWRITTEN = `# The One Pager (v2)

A preamble nobody asked for, several sentences long, so that every offset below it has
moved by a good number of characters and nothing a mark remembered is still true.

The KCT a user pays for inference goes to the treasury, which means the user is buying
a stake in the network rather than a meter.

## Numbers

- Compute cost: 0.4 KCT per 100 queries
- Margin: 12 percent
`;

const GUTTED = REWRITTEN.replace(" rather than a meter", "");

async function main() {
  const boot = await call("GET", "/api/boot");
  if (boot.status !== 200) throw new Error(`no server at ${BASE}`);
  const wasActive = boot.body.activeId;

  const made = await call("POST", "/api/workspaces", { name: DESK_NAME });
  if (made.status !== 200) throw new Error(`could not create a scratch desk: ${made.text}`);
  const ws = made.body.id;
  console.log(`scratch desk ${ws}\n`);

  try {
    console.log("the desk API's own rules");
    const store0 = new Store(); // read-only here: for counting what is actually on the sheet
    await store0.loadRegistry();
    const spec = await call("POST", "/api/items/spec", { title: "one-pager", body: PAPER }, ws);
    verdict("a spec can be placed (fixture)", spec.status === 200, spec.text);
    const sheet = spec.body.id;

    const ok = await call("POST", "/api/marks/add", { sheetId: sheet, kind: "objection", body: "0.4 KCT is stale — it moved in March", anchor: { quote: "0.4 KCT per query" } }, ws);
    verdict("a red-pen objection on a real quote is placed", ok.status === 201 && ok.body.mark.status === "open", ok.text);
    verdict("  and it anchored exactly where it was pointed", ok.body?.mark?.anchor?.how === "exact" && ok.body.mark.anchor.confidence === 1, JSON.stringify(ok.body?.mark?.anchor || {}));

    const keep = await call("POST", "/api/marks/add", { sheetId: sheet, kind: "keep", body: "this clause is the pitch", anchor: { quote: "rather than a meter" } }, ws);
    const doubt = await call("POST", "/api/marks/add", { sheetId: sheet, kind: "doubt", author: "agent", body: "inferred from two quarters — what would settle it: check the source CSV", anchor: { quote: "Margin: 12 percent" } }, ws);
    verdict("AC-4 the pencil writes when the assistant asks", doubt.status === 201 && doubt.body.mark.author === "agent", doubt.text);

    const wrongPen = await refused("POST", "/api/marks/add", { sheetId: sheet, kind: "objection", author: "agent", body: "I object to my own paper", anchor: { quote: "treasury" } }, ws);
    verdict("the assistant cannot write with the red pen", wrongPen.refused && /pencil/.test(wrongPen.error), JSON.stringify(wrongPen));
    const wrongPen2 = await refused("POST", "/api/marks/add", { sheetId: sheet, kind: "doubt", body: "I doubt this", anchor: { quote: "treasury" } }, ws);
    verdict("the human cannot sign a doubt", wrongPen2.refused, JSON.stringify(wrongPen2));
    const blank = await refused("POST", "/api/marks/add", { sheetId: sheet, kind: "query", body: "   ", anchor: { quote: "treasury" } }, ws);
    verdict("a mark with no words in it is refused", blank.refused && /blank page/.test(blank.error), JSON.stringify(blank));
    const ghost = await refused("POST", "/api/marks/add", { sheetId: "deadbeef", kind: "query", body: "anywhere", anchor: { quote: "x" } }, ws);
    verdict("marking a sheet that is not on the desk is refused", ghost.status === 404, JSON.stringify(ghost));
    const notQuote = await call("POST", "/api/marks/add", { sheetId: sheet, kind: "query", body: "where did this come from?", anchor: { quote: "a sentence that is not in the file at all" } }, ws);
    verdict("a quote that is not in the paper arrives honestly orphaned", notQuote.status === 201 && notQuote.body.mark.status === "orphaned", notQuote.text);

    console.log("\nclosing a mark is the part with a duty in it");
    const quiet = await refused("POST", "/api/marks/status", { id: ok.body.mark.id, status: "declined" }, ws);
    verdict("AC-5 declining without a reason is refused", quiet.refused && /owes a line/.test(quiet.error), JSON.stringify(quiet));
    const answered = await refused("POST", "/api/marks/status", { id: ok.body.mark.id, status: "answered" }, ws);
    verdict("  an answer with no answer in it, likewise", answered.refused, JSON.stringify(answered));
    const bad = await refused("POST", "/api/marks/status", { id: ok.body.mark.id, status: "resolved" }, ws);
    verdict("  and there is no status called 'resolved'", bad.status === 400, JSON.stringify(bad));

    console.log("\nthe red pen stays in the human's hand");
    const reword = await refused("POST", "/api/marks/edit", { id: ok.body.mark.id, body: "actually I like this paragraph", author: "agent" }, ws);
    verdict("the assistant cannot reword the human's sentence", reword.status === 403 && /red pen/.test(reword.error), JSON.stringify(reword));
    const stillTheirs = (await store0.getMarks(ws, { sheetId: sheet })).find((x) => x.id === ok.body.mark.id);
    verdict("  and the sentence on the paper is unchanged by the attempt", stillTheirs.body === "0.4 KCT is stale — it moved in March", JSON.stringify(stillTheirs.body));
    const own = await call("POST", "/api/marks/edit", { id: doubt.body.mark.id, body: "reworded my own pencil mark", author: "agent" }, ws);
    verdict("  the pencil may fix its own mark", own.status === 200 && own.body.mark.body === "reworded my own pencil mark", own.text);
    const reopen = await refused("POST", "/api/marks/status", { id: ok.body.mark.id, status: "open", author: "agent" }, ws);
    verdict("the assistant cannot reopen a mark or declare its own loss", reopen.status === 403 && /only the human/.test(reopen.error), JSON.stringify(reopen));
    const orphanSelf = await refused("POST", "/api/marks/status", { id: ok.body.mark.id, status: "orphaned", author: "agent" }, ws);
    verdict("  not by calling the loss 'orphaned' either", orphanSelf.status === 403, JSON.stringify(orphanSelf));
    const worked = await call("POST", "/api/marks/status", { id: ok.body.mark.id, status: "worked", note: "replaced the figure and dated it", author: "agent" }, ws);
    verdict("  closing it as worked is exactly what it is for", worked.status === 200 && worked.body.mark.status === "worked", worked.text);
    const byHand = await call("POST", "/api/marks/status", { id: ok.body.mark.id, status: "open" }, ws);
    verdict("  and the human can reopen what the assistant closed", byHand.status === 200 && byHand.body.mark.status === "open", byHand.text);

    console.log("\nthe pencil stays a signal");
    // five open doubts on ONE sheet is the cap the margin needs to stay a signal; the sixth is refused
    const quotes = ["treasury", "stake in the network", "Compute cost", "buying", "12 percent"];
    const openDoubts = async () => (await store0.getMarks(ws, { sheetId: sheet, openOnly: true })).filter((m) => m.kind === "doubt").length;
    const beforeDoubts = await openDoubts();
    let placed = 0;
    let cappedAt = 0;
    for (let i = 0; i < 6; i++) {
      const r = await call("POST", "/api/marks/add", { sheetId: sheet, kind: "doubt", author: "agent", body: `doubt ${i} — what would settle it: ask the human`, anchor: { quote: quotes[i] || `buying` } }, ws);
      if (r.status === 201) placed++;
      else if (r.status === 409 && !cappedAt) cappedAt = i + 1;
    }
    const afterDoubts = await openDoubts();
    verdict("never more than five open doubts on one sheet", afterDoubts === 5, `${afterDoubts} open`);
    verdict("  the sixth is refused, saying so, and nothing else was accepted", cappedAt > 0 && beforeDoubts + placed === afterDoubts, JSON.stringify({ beforeDoubts, placed, cappedAt }));

    console.log("\nAC-1 the paper is named to the assistant with its margin attached");
    // a second, quiet sheet, so the one-pager keeps its pile for the later sections. One mark on it:
    // the brief quotes it. Many: the brief falls back to counts. Both forms are the design.
    const plainSheet = await call("POST", "/api/items/spec", { title: "plain", body: "The margin is 12 percent.\nNothing else is written here.\n" }, ws);
    await call("POST", "/api/marks/add", { sheetId: plainSheet.body.id, kind: "objection", body: "is stale — it moved in March", anchor: { quote: "The margin is 12 percent" } }, ws);
    const brief = String(await store0.brief(ws));
    const plainLine = brief.split("\n").find((l) => l.includes("plain")) || "(sheet missing from the brief)";
    const busyLine = brief.split("\n").find((l) => l.includes("one-pager") && l.includes("OPEN MARK")) || "(no marks shown for the busy sheet)";
    verdict("one mark on a sheet: the brief quotes the span and says what is owed", /OPEN MARK: objection on “The margin is 12 percent” — is stale/.test(plainLine), plainLine);
    verdict("  a pile of them: the brief counts them instead of overflowing the line", /8 OPEN MARKS: 5 doubts, 1 keep, 1 objection, 1 query/.test(busyLine), busyLine);
    verdict("an orphaned mark is declared there, not hidden", /1 orphaned — the paper moved/.test(busyLine), busyLine);
    verdict("  and the brief still fits in what one sheet is worth of tokens", brief.length < 6000, `${brief.length} chars`);

    /* ---- the margin's other direction: the human's ANSWER has to reach the next summoning --------------
       The bug this section exists to keep fixed: a doubt the human settles is CLOSED, and every reader that
       counted `isOpen` walked past it — the brief stopped naming it, the CLI filtered it out, and the assistant
       implemented the spec on its old guess. Nothing here is about finding the span again; it is about the
       answer being READ. */
    console.log("\nthe answers in the margin come back");
    const ansNote = "12 percent is the March figure — keep it, it is the one the deck uses";
    const settled = await call("POST", "/api/marks/status", { id: doubt.body.mark.id, status: "answered", note: ansNote }, ws);
    verdict("AC-1 the human can settle a doubt with their answer on it", settled.status === 200 && settled.body.mark.status === "answered", settled.text);
    verdict("  and the desk records WHOSE words those are", settled.body?.mark?.resolution?.by === "human", JSON.stringify(settled.body?.mark?.resolution || {}));
    verdict("  kept as an answer the assistant still owes", settled.body?.mark?.awaiting === true || (await store0.getMarks(ws, { sheetId: sheet })).find((x) => x.id === doubt.body.mark.id)?.awaiting === true, "no awaiting flag");

    const briefAnswered = String(await store0.brief(ws)).split("\n").find((l) => l.includes("one-pager") && l.includes("ANSWERED")) || "(the brief says nothing about the answer)";
    verdict("AC-1 the brief now names the sheet for its ANSWER, not only its open marks", /ANSWERED:.*the human wrote “12 percent is the March figure/.test(briefAnswered), briefAnswered);
    verdict("  and the human's sentence is quoted, so the assistant need not go looking for it", briefAnswered.includes("keep it, it is the one the deck uses"), briefAnswered);

    const margin = (await store0.getMarks(ws, { sheetId: sheet })).filter((m) => m.awaiting);
    verdict("the margin the CLI reads shows answered-and-unacknowledged marks by default", margin.some((m) => m.id === doubt.body.mark.id), JSON.stringify(margin.map((m) => m.id)));
    const cnt2 = await store0.markCounts(ws);
    verdict("the desk counts answers owed back to the assistant separately from work owed to the human", typeof cnt2.awaiting === "number" && cnt2.awaiting >= 1, JSON.stringify(cnt2));

    console.log("\nthe same doubt is never asked twice");
    const secondDoubt = await call("POST", "/api/marks/add", { sheetId: sheet, kind: "doubt", author: "agent", body: "is the margin right? — what would settle it: ask the human", anchor: { quote: "Margin: 12 percent" } }, ws);
    verdict("a re-mark of an answered clause is refused", secondDoubt.status === 409, `${secondDoubt.status}: ${secondDoubt.text}`);
    const reAsked = await call("POST", "/api/marks/add", { sheetId: sheet, kind: "doubt", author: "agent", body: "again? — what would settle it: ask", anchor: { quote: "percent" } }, ws);
    verdict("  even when the assistant words the quote differently", reAsked.status === 409, `${reAsked.status}: ${reAsked.text}`);
    verdict("  and the refusal hands over the answer it was missing", /12 percent is the March figure/.test(String(secondDoubt.body?.error || secondDoubt.text)), String(secondDoubt.body?.error || secondDoubt.text).slice(0, 120));
    verdict("  and points at the mark to close instead", /resolve [0-9a-f]{8} --status worked/.test(String(secondDoubt.body?.error || "")), String(secondDoubt.body?.error || "").slice(0, 160));

    console.log("\nacknowledging an answer is a closing the desk can see");
    verdict("AC-2 the answer survives the assistant closing the mark afterwards",
      (await call("POST", "/api/marks/status", { id: doubt.body.mark.id, status: "worked", note: "kept it, per your answer", author: "agent" }, ws)).body?.mark?.answers?.[0]?.note === ansNote, "the human's words were overwritten");
    const acknowledged = (await store0.getMarks(ws, { sheetId: sheet })).find((x) => x.id === doubt.body.mark.id);
    verdict("  and closing it is what tells the desk the answer was read", acknowledged.awaiting === false && acknowledged.resolution?.by === "agent", JSON.stringify(acknowledged.resolution || {}));
    const briefAfter = String(await store0.brief(ws));
    verdict("  once acknowledged, it stops shouting in the brief", !/ANSWERED:.*12 percent is the March/.test(briefAfter), briefAfter.split("\n").find((l) => l.includes("one-pager")) || "");
    const freeAgain = await call("POST", "/api/marks/add", { sheetId: sheet, kind: "doubt", author: "agent", body: "a NEW doubt once the answer was used — what would settle it: a fresh figure", anchor: { quote: "Compute cost" } }, ws);
    verdict("  and a genuinely new doubt on a different clause is still free", freeAgain.status === 201, `${freeAgain.status}: ${freeAgain.text}`);

    console.log("\nan answer holds its slot: five standing doubts, however they are closed");
    const capSheet = await call("POST", "/api/items/spec", { title: "cap", body: "Alpha line.\nBravo line.\nCharlie line.\nDelta line.\nEcho line.\nFoxtrot line.\n" }, ws);
    const capQuotes = ["Alpha line", "Bravo line", "Charlie line", "Delta line", "Echo line", "Foxtrot line"];
    const capIds = [];
    for (const q of capQuotes) {
      const r = await call("POST", "/api/marks/add", { sheetId: capSheet.body.id, kind: "doubt", author: "agent", body: `doubt on ${q} — what would settle it: ask the human`, anchor: { quote: q } }, ws);
      if (r.status === 201) capIds.push(r.body.mark.id);
    }
    verdict("five doubts placed on the cap sheet (fixture)", capIds.length === 5, `${capIds.length} placed`);
    const sixth = await call("POST", "/api/marks/add", { sheetId: capSheet.body.id, kind: "doubt", author: "agent", body: "sixth — what would settle it: ask", anchor: { quote: "Alpha line" } }, ws);
    verdict("  the sixth is refused while they are all open", sixth.status === 409, `${sixth.status}`);
    await call("POST", "/api/marks/status", { id: capIds[0], status: "answered", note: "Alpha is right", author: "human" }, ws); // frees a slot under the OLD rule
    const seventh = await call("POST", "/api/marks/add", { sheetId: capSheet.body.id, kind: "doubt", author: "agent", body: "seventh — what would settle it: ask", anchor: { quote: "Bravo line" } }, ws);
    verdict("  and still refused once the human has answered one but the assistant has not acknowledged it", seventh.status === 409, `${seventh.status}: ${seventh.text}`);
    verdict("  and the refusal names which answers to close, so a full margin is a list and not a wall",
      /answers the human gave you that you have not acknowledged/.test(String(seventh.body?.error || "")) && String(seventh.body?.error || "").includes("Alpha is right"), String(seventh.body?.error || "").slice(0, 150));
    await call("POST", "/api/marks/status", { id: capIds[0], status: "worked", note: "used your answer", author: "agent" }, ws); // acknowledging spends the slot
    const eighth = await call("POST", "/api/marks/add", { sheetId: capSheet.body.id, kind: "doubt", author: "agent", body: "eighth — what would settle it: ask", anchor: { quote: "Echo line" } }, ws);
    verdict("  and the slot frees when it does", eighth.status === 201, `${eighth.status}: ${eighth.text}`);
    const quietSettle = await refused("POST", "/api/marks/status", { id: capIds[1], status: "worked", note: "" }, ws);
    verdict("a doubt settled with no answer written in the margin is refused", quietSettle.status === 400 && /one line/.test(quietSettle.error), JSON.stringify(quietSettle));

    console.log("\nan answer is not un-written when the paper moves");
    // the same paper rewritten so that NOTHING survives: an open mark must go orphaned, a settled one must not
    await call("PUT", `/api/items/${capSheet.body.id}`, { body: "Every line above was replaced, on purpose, entirely.\n" }, ws);
    await store0.reanchorMarks(ws);
    const capMarks = await store0.getMarks(ws, { sheetId: capSheet.body.id });
    const settledRow = capMarks.find((x) => x.id === capIds[0]);
    const openRow = capMarks.find((x) => x.id === capIds[2]);
    verdict("an open mark whose clause is deleted does lose its place", openRow.status === "orphaned", openRow.status);
    verdict("  while a settled one keeps its verdict and its answer", settledRow.status === "worked" && settledRow.anchor.how === "orphaned" && settledRow.answers?.[0]?.note === "Alpha is right", `${settledRow.status}/${settledRow.anchor.how}`);
    verdict("  and the human's answer is still readable afterwards", (settledRow.answers || []).some((a) => a?.by === "human" && a.note === "Alpha is right"), JSON.stringify(settledRow.answers || []));
    // and an answer on a paper that has since been put away must still be named, not quietly dropped
    const offAnswer = await call("POST", "/api/marks/status", { id: capIds[3], status: "answered", note: "Charlie is the right line, keep it", author: "human" }, ws);
    verdict("a second answer is placed on the cap sheet (fixture)", offAnswer.status === 200, offAnswer.text);
    await call("DELETE", `/api/items/${capSheet.body.id}`, undefined, ws);
    const briefOff = String(await store0.brief(ws));
    verdict("an answer on a paper that is off the desk is named in the brief, not lost with the sheet", /ANSWERS OFF THE DESK.*Charlie is the right line/.test(briefOff), briefOff.split("\n").filter((l) => /OFF THE DESK/.test(l)).join(" | ") || "(no line)");
    await call("POST", "/api/shelf/restore", { all: true }, ws);

    console.log("\nthe state payload a tab reads");
    const st = await call("GET", "/api/state", undefined, ws);
    const counts = st.body.markCounts;
    verdict("state carries the counts a card's badge needs", counts?.open >= 4 && counts.bySheet[sheet] >= 3, JSON.stringify(counts));
    const boot2 = await call("GET", "/api/boot");
    const row = boot2.body.workspaces.find((w) => w.id === ws);
    verdict("boot carries the per-desk count the tray's number is made of", row?.marks === counts.open, JSON.stringify({ boot: row?.marks, state: counts.open }));

    console.log("\nAC-8 nothing is written into the paper");
    const rawText = (await call("GET", `/api/items/${sheet}/content`, undefined, ws)).body.content.text;
    verdict("the file is exactly the bytes that were placed", rawText === PAPER, `${rawText.length} vs ${PAPER.length} chars`);

    console.log("\nAC-1 / AC-3 / AC-5 across a rewrite (turn-end, in-process as agent.js calls it)");
    const store = new Store();
    await store.loadRegistry();
    await call("PUT", `/api/items/${sheet}`, { body: REWRITTEN }, ws);
    const rr = await store.reanchorMarks(ws);
    const marks = await store.getMarks(ws, { sheetId: sheet });
    const kept = marks.find((x) => x.id === keep.body.mark.id);
    const obj = marks.find((x) => x.id === ok.body.mark.id);
    const pencil = marks.find((x) => x.id === doubt.body.mark.id);
    verdict("AC-1 the keep survived a reflow above it and says exact", kept.anchor.how === "exact" && REWRITTEN.slice(kept.anchor.start, kept.anchor.end) === "rather than a meter", JSON.stringify(kept.anchor));
    verdict("AC-5 the line that was edited is never silently lost", ["moved", "rewritten", "orphaned"].includes(obj.anchor.how), obj.anchor.how);
    verdict("and the sweep reports per-mark verdicts", rr.moved.length >= 2, JSON.stringify(rr.moved.map((m) => [m.id, m.how])));
    verdict("a mark that did not move is reported at its new offset, not the old one", REWRITTEN.slice(pencil.anchor.start, pencil.anchor.end).includes("Margin: 12 percent"), JSON.stringify(pencil.anchor));

    console.log("\nAC-3 a promise the desk can check");
    await call("PUT", `/api/items/${sheet}`, { body: GUTTED }, ws);
    const rr2 = await store.reanchorMarks(ws);
    const kept2 = (await store.getMarks(ws, { sheetId: sheet })).find((x) => x.id === keep.body.mark.id);
    verdict("a kept clause that is deleted reads orphaned", kept2.status === "orphaned" && kept2.anchor.how === "orphaned", `${kept2.status}/${kept2.anchor.how}`);
    verdict("  and the memo's evidence names it gone", rr2.kept.some((k) => k.mark === keep.body.mark.id && k.status === "gone"), JSON.stringify(rr2.kept));
    verdict("AC-2 the words it was made of are still held", kept2.anchor.quote === "rather than a meter", kept2.anchor.quote);
    const cnt = await store.markCounts(ws);
    verdict("AC-2 an orphaned mark still counts as owed work", cnt.open >= 4 && cnt.orphaned >= 1, JSON.stringify(cnt));

    console.log("\nAC-7 a memo's unanswered question, and where its answer goes");
    await store.addMemo(ws, { turn: 1, startedAt: Date.now(), endedAt: Date.now(), headline: "drafted", sheets: [], files: [], assumptions: ["assumed the treasury"], questions: [{ asked: "where does the KCT actually go?", answered: null }], openItems: [], unread: true });
    const memoMark = await call("POST", "/api/marks/add", { sheetId: "memo:1", kind: "query", body: "answer: to the treasury, held and re-deployable", anchor: { type: "field", field: "questions", index: 0 } }, ws);
    verdict("a query can be pinned to a memo's question", memoMark.status === 201, memoMark.text);
    const offDesk = await refused("POST", "/api/marks/add", { sheetId: "memo:1", kind: "query", body: "x", anchor: { type: "field", field: "questions", index: 44 } }, ws);
    verdict("  and refuses a field that is not there", offDesk.status === 409, JSON.stringify(offDesk));
    const seated = boot.body.workspaces.find((w) => w.id === ws)?.attention;
    verdict("marking did not seat anyone or raise a need of its own", !seated?.need || seated.need === "turn", JSON.stringify(seated));

    console.log("\nAC-6 marks travel with their sheet");
    await call("DELETE", `/api/items/${sheet}`, undefined, ws); // take it off the desk
    const offNow = await store.getMarks(ws, { sheetId: sheet });
    verdict("shelving a sheet takes its margin with it", offNow.length === 0, `${offNow.length} still on the desk`);
    const shelvedAll = await store.getMarks(ws, { sheetId: sheet, shelved: true });
    verdict("  none of them destroyed — all still on the shelf", shelvedAll.length >= 3, `${shelvedAll.length}`);
    const trayNow = await call("GET", "/api/tray");
    const trayDesk = (trayNow.body.desks || []).find((d) => d.id === ws);
    verdict("and the tray stops showing what is put away", !trayDesk?.rows.some((r) => r.sheetId === sheet), JSON.stringify(trayDesk?.rows || []));
    const restored = await call("POST", "/api/shelf/restore", { all: true }, ws);
    verdict("putting it back restores the margin", restored.status === 200, restored.text);
    const backOn = await store.getMarks(ws, { sheetId: sheet });
    verdict("  every mark is back on the desk", backOn.length === shelvedAll.length, `${backOn.length}/${shelvedAll.length}`);

    console.log("\nfire: the margin on the assistant's paper goes, the human's stays");
    await store.addMemo(ws, { turn: 2, startedAt: Date.now(), endedAt: Date.now(), headline: "wrote the draft", sheets: [], files: [], assumptions: [], questions: [], openItems: [], unread: false });
    const paper = await store.addItem(ws, { kind: "artifact", title: "draft.md", relPath: "output/draft.md", size: 10, source: "agent", meta: null, turn: 2 });
    await fs.writeFile(path.join(store.wsDir(ws), "output/draft.md"), "# draft\n\nthe treasury claim sits here\n", "utf8");
    const onPaper = await call("POST", "/api/marks/add", { sheetId: paper.id, kind: "query", body: "sourced?", anchor: { quote: "the treasury claim sits here" } }, ws);
    const inv = await call("GET", "/api/fire/inventory", undefined, ws);
    verdict("the firing dialog says how many marks it will destroy", typeof inv.body.marks === "number" && inv.body.marks >= 1, JSON.stringify({ marks: inv.body.marks }));
    const fired = await call("POST", "/api/agent/fire", {}, ws);
    verdict("fire runs", fired.status === 200, fired.text);
    const gone = await store.getMarks(ws, { sheetId: onPaper.body?.mark?.sheetId || paper.id });
    verdict("AC-6 the assistant's paper's marks are destroyed with it", gone.length === 0, `${gone.length} left`);
    const survivors = await store.getMarks(ws);
    verdict("  and the human's own sheets keep theirs", survivors.some((x) => x.sheetId === sheet), `${survivors.length} survivors`);
    const memoMarks = await store.getMarks(ws, { sheetId: "memo:1" });
    verdict("  memo marks die with the memos they were written on", memoMarks.length === 0, `${memoMarks.length} left`);

    console.log("\nAC-9 the tray is a real list of what waits");
    const tray = await call("GET", "/api/tray");
    const mine = (tray.body.desks || []).find((d) => d.id === ws);
    verdict("the desk appears in the tray with a row per open mark", !!mine && mine.rows.length >= 1, JSON.stringify(mine?.rows?.length));
    verdict("every row names the desk it belongs to", (mine?.rows || []).every((r) => r.ws === ws && r.label));
    verdict("the tray counts what it lists, from the same rows", tray.body.count === tray.body.desks.reduce((n, d) => n + d.rows.length, 0), JSON.stringify({ count: tray.body.count }));
    verdict("  and a row says which pen wrote it", (mine?.rows || []).every((r) => r.kind !== "mark" || !!r.markKind), JSON.stringify((mine?.rows || []).map((r) => r.markKind)));
    const boot3 = await call("GET", "/api/boot");
    const row3 = boot3.body.workspaces.find((w) => w.id === ws);
    // the badge is the sum of these per-desk numbers; if boot omitted unread memos the button would
    // undercount the very list it opens, which is how a badge gets ignored
    verdict("boot carries every term the badge sums (marks + unread memos)", typeof row3?.marks === "number" && typeof row3?.unreadMemos === "number", JSON.stringify({ marks: row3?.marks, unreadMemos: row3?.unreadMemos }));
  } finally {
    const del = await call("POST", `/api/workspaces/${ws}/delete`);
    if (del.status !== 200) console.log(`  !! could not remove the scratch desk: ${del.text}`);
    if (wasActive) await call("POST", `/api/workspaces/${wasActive}/select`); // leave the human's tab where they left it
    console.log(`\nscratch desk removed (${del.status}), active desk restored`);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(`\nprobe died: ${e.message}`);
  process.exit(2);
});
