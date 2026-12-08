/* The Out-Tray's "mark all read", at one desk and across the whole house.
   The contract the buttons were built to keep:
     · the sweep reads unread MEMOS and takes MARK ROWS out of the tray — and it invents no state to do it:
       a swept mark is `seen`, the margin's own folded-away status, which is why the tray reads one truth
       (`isOpen`) and not two files that have to agree;
     · being seen is not being answered: the closing line belongs to the DESK (`resolution.by: "desk"`), so
       no mark becomes `awaitAgent`, my summoning brief never claims a sentence the human never wrote, and
       the margin says what actually happened — "seen — read in the out-tray";
     · a held QUESTION never moves — that row waits on a sentence, and no button may pass itself off as
       having heard one; and a mark the human settled by hand is not this button's to reopen;
     · a per-desk button touches one desk, a foreign one included, and does not reach into the desk this tab
       happens to be looking at;
     · the ledger moves with the memos: a desk whose last unread memo went read stops wanting, the desk next
       door keeps wanting;
     · undo puts the dot back on exactly the memos and the marks this sweep took, and on nothing that was
       already read or settled before it;
     · the number on the button is the number of rows in the tray, before the sweep and after it. */
import { startChrome, connect, sleep } from "./cdp.mjs";
import fs from "node:fs";
import path from "node:path";
let fails = 0;
const ok = (n, c, x = "") => { console.log(`VERDICT ${c ? "PASS" : "FAIL"} — ${n}${x ? " · " + x : ""}`); if (!c) fails++; };
const B = "http://127.0.0.1:8899";
const RIG = "/tmp/kw-rig";
async function api(p, method = "GET", body) {
  const r = await fetch(B + p, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const post = (p, b) => api(p, "POST", b || {});
const { Store } = await import(path.join(RIG, "server/store.js"));
const store = new Store();
// the desks are made over HTTP after this instance first reads the registry, so in-process reads refresh it
const sMarks = async (id) => { store.registry = null; await store.loadRegistry(); return store.getMarks(id); };
const sCounts = async (id) => { store.registry = null; await store.loadRegistry(); return store.markCounts(id); };
const sBrief = async (id) => { store.registry = null; await store.loadRegistry(); return store.brief(id); };

/* ---------- the world: three desks this probe owns, every other desk silenced first ---------- */
const boot0 = await (await fetch(`${B}/api/boot`)).json();
for (const w of boot0.workspaces || []) {
  const memos = (await (await fetch(`${B}/api/memos?ws=${w.id}`)).json()).memos || [];
  for (const m of memos.filter((x) => x.unread)) await post(`/api/memo/read?ws=${w.id}`, { turn: m.turn });
}
const mk = async (name) => (await post("/api/workspaces", { name })).json;
const A = await mk("tray-sweep-A");
const Bs = await mk("tray-sweep-B");
const C = await mk("tray-sweep-C");
const memo = (id, turn, headline) => post(`/api/probe/need?ws=${id}`, { need: "memo", turn, headline });

const sheetA = (await post(`/api/items/note?ws=${A.id}`, { title: "sheet A", body: "This line is wrong about the retry. The retry note assumes a live queue that nobody proved." })).json;
const sheetB = (await post(`/api/items/note?ws=${Bs.id}`, { title: "sheet B", body: "The assistant guessed the port and never checked it. It reads as fact." })).json;
const addMark = (id, sheetId, quote, body, kind = "objection", author = "human") =>
  post(`/api/marks/add?ws=${id}`, { sheetId, kind, author, body, anchor: { type: "span", quote } });

await memo(A.id, 71, "the first thing done at A");
await memo(A.id, 72, "the second thing done at A");
await memo(A.id, 73, "the thing at A that was read before anyone swept");
await post(`/api/memo/read?ws=${A.id}`, { turn: 73 }); // read by hand, before any sweep touches this desk
const mA = (await addMark(A.id, sheetA.id, "This line is wrong about the retry", "this line is wrong about the retry")).json.mark;
const mA2 = (await addMark(A.id, sheetA.id, "The retry note assumes a live queue", "assumes a live queue nobody proved", "doubt", "agent")).json.mark;
await memo(Bs.id, 8, "the only thing done at B");
const mB = (await addMark(Bs.id, sheetB.id, "The assistant guessed the port", "guessed the port and never checked it", "doubt", "agent")).json.mark;
await post(`/api/probe/need?ws=${Bs.id}`, { need: "question", qid: "probe-q", title: "which tray?" });
await memo(C.id, 9, "the only thing done at C");

const tray = async () => (await (await fetch(`${B}/api/tray`)).json()).desks || [];
const deskOf = (desks, id) => desks.find((d) => d.id === id) || null;
const kinds = (desks, id) => (deskOf(desks, id)?.rows || []).map((r) => r.kind).sort().join(",");
const needOf = async (id) => {
  const all = (await (await fetch(`${B}/api/attention`)).json()).desks || [];
  return (all.find((d) => d.id === id)?.attention || {}).need || null;
};
const rows = (desks) => desks.reduce((n, d) => n + d.rows.length, 0);
const trayReadable = (row) => row.kind !== "question";

/* ---------- 1 · what the tray lists before anything is swept ---------- */
let d = await tray();
ok("A lists its two unread memos and its two open marks", kinds(d, A.id) === "mark,mark,memo,memo", kinds(d, A.id));
ok("B lists its memo, its mark and the question it holds", kinds(d, Bs.id) === "mark,memo,question", kinds(d, Bs.id));
ok("C lists its one memo", kinds(d, C.id) === "memo", kinds(d, C.id));
ok("the button counts the rows the tray lists", (await api("/api/tray")).json.count === rows(d));

/* ---------- 2 · one desk's button: its rows go, its neighbours are untouched ---------- */
let r = await post(`/api/tray/read-all?ws=${A.id}`, { ws: A.id });
ok("the desk sweep reports the memos AND the mark rows it took", r.json?.memos === 2 && r.json?.marks === 2 && r.json.swept[A.id].memos.join() === "71,72" && [mA.id, mA2.id].every((x) => r.json.swept[A.id].marks.includes(x)), JSON.stringify(r.json));
d = await tray();
ok("a desk with nothing left waiting has no section at all", deskOf(d, A.id) === null, JSON.stringify(deskOf(d, A.id)));
ok("another desk's unread memo survived this sweep", kinds(d, C.id) === "memo", kinds(d, C.id));
ok("the untouched desk still wants its memo read", (await needOf(C.id)) === "turn", String(await needOf(C.id)));

/* ---------- 3 · ONE truth: the swept mark is `seen`, and being seen is not being answered ---------- */
const swept = (await sMarks(A.id)).filter((x) => x.id === mA.id || x.id === mA2.id);
ok("both marks are now `seen`, the desk's own folded-away state", swept.length === 2 && swept.every((x) => x.status === "seen"), swept.map((x) => x.status).join());
ok("the closing line is the DESK's, never the human's", swept.every((x) => x.resolution?.by === "desk" && x.resolution?.via === "out-tray" && x.resolution?.note === "read in the out-tray"), JSON.stringify(swept.map((x) => x.resolution)));
const cntA = await sCounts(A.id);
ok("so the card's pen and the tray agree: nothing open, nothing waiting", cntA.open === 0 && cntA.awaiting === 0 && Object.keys(cntA.bySheet).length === 0, JSON.stringify(cntA));
const briefA = await sBrief(A.id);
ok("the brief names no answer the human never wrote", !/they answered/.test(briefA) && !/OPEN MARKS/.test(briefA), briefA.split("\n").filter((l) => /sheet A/.test(l)).join(" | ").slice(0, 160));
const bootA = (await (await fetch(`${B}/api/boot`)).json()).workspaces.find((w) => w.id === A.id);
ok("boot agrees with the tray, not with a second copy of it", bootA.marks === 0 && bootA.unreadMemos === 0, JSON.stringify({ marks: bootA.marks, unreadMemos: bootA.unreadMemos }));

/* ---------- 4 · undo puts back exactly what this sweep took ---------- */
r = await post("/api/tray/unread", { swept: { [A.id]: { memos: [71, 72], marks: [mA.id, mA2.id] } } });
ok("the undo re-lights the memos and reopens the marks", r.json?.memos === 2 && r.json?.marks === 2, JSON.stringify(r.json));
d = await tray();
ok("the desk is back with all four rows", kinds(d, A.id) === "mark,mark,memo,memo", kinds(d, A.id));
const backA = (await sMarks(A.id)).filter((x) => x.id === mA.id || x.id === mA2.id);
ok("reopened cleanly: open again, and no `seen` residue in the margin", backA.every((x) => x.status === "open" && !x.resolution && !x.workedAt), JSON.stringify(backA.map((x) => [x.status, x.resolution])));
ok("and the hand-read memo was never disturbed", !(deskOf(d, A.id)?.rows || []).some((x) => x.turn === 73));
r = await post(`/api/tray/read-all?ws=${A.id}`, { ws: A.id });
ok("sweeping again takes the same four and reaches for nothing else", r.json?.memos === 2 && r.json?.marks === 2, JSON.stringify(r.json));

/* ---------- 5 · the question row outlives the sweep; so does a mark the human settled by hand ---------- */
await post("/api/tray/unread", { swept: { [A.id]: { memos: [71, 72], marks: [mA.id] } } }); // back to a readable pile: mA open again
await post(`/api/marks/status?ws=${A.id}`, { id: mA2.id, status: "seen", note: "I checked it myself, leave it closed" }); // by the human, with their words
d = await tray();
ok("a mark the human settled has already left the tray", kinds(d, A.id) === "mark,memo,memo", kinds(d, A.id));
r = await post(`/api/tray/read-all?ws=${A.id}`, { ws: A.id });
ok("the sweep takes only what was still waiting", r.json?.memos === 2 && r.json?.marks === 1 && r.json.swept[A.id].marks.join() === mA.id, JSON.stringify(r.json));
r = await post("/api/tray/unread", { swept: { [A.id]: { memos: [71, 72], marks: [mA.id, mA2.id] } } });
ok("the undo reopens its own mark and leaves the human's settled", r.json?.marks === 1 && r.json.swept[A.id].marks.join() === mA.id, JSON.stringify(r.json));
const hand = (await sMarks(A.id)).find((x) => x.id === mA2.id);
ok("and keeps the human's own words as the reason it closed", hand.status === "seen" && hand.resolution?.by === "human" && /leave it closed/.test(hand.resolution?.note || ""), JSON.stringify(hand.resolution));
await post(`/api/marks/status?ws=${A.id}`, { id: mA2.id, status: "open" }); // put it back open for the rest of the run

r = await post(`/api/tray/read-all?ws=${Bs.id}`, { ws: Bs.id });
ok("B's memo and mark row went, its question did not", r.json?.memos === 1 && r.json?.marks === 1, JSON.stringify(r.json));
d = await tray();
ok("B keeps exactly the row that wants an answer", kinds(d, Bs.id) === "question", kinds(d, Bs.id));

/* ---------- 6 · a mark on paper that is put away is not the tray's to sweep ---------- */
await post(`/api/tray/read-all?ws=${A.id}`, { ws: A.id }); // everything at A is `seen` from here
await api(`/api/items/${sheetA.id}?ws=${A.id}`, "DELETE"); // the paper goes up…
r = await post(`/api/tray/read-all?ws=${A.id}`, { ws: A.id });
ok("a sweep while its sheet is on the shelf moves nothing", r.json?.memos === 0 && r.json?.marks === 0, JSON.stringify(r.json));
await post(`/api/shelf/restore?ws=${A.id}`, { id: sheetA.id }); // …and comes back, exactly as settled as it went
d = await tray();
ok("a settled mark does not come back just because its paper did", !(deskOf(d, A.id)?.rows || []).some((x) => x.mark === mA.id), JSON.stringify(deskOf(d, A.id)));
await post(`/api/tray/unread`, { swept: { [A.id]: { memos: [71, 72], marks: [mA.id, mA2.id] } } }); // open them again for the counts below

/* ---------- 7 · the body's desk wins; an unknown desk is refused ---------- */
r = await post(`/api/tray/read-all?ws=${A.id}`, { ws: C.id }); // ?ws= lies; the body names the desk
ok("the desk named in the body wins over the tab's own", r.json?.memos === 1 && !!r.json.swept[C.id] && !r.json.swept[A.id], JSON.stringify(r.json));
ok("the foreign desk is the one that emptied", deskOf(await tray(), C.id) === null);
r = await post(`/api/tray/read-all?ws=${A.id}`, { ws: "no-such-desk" });
ok("a desk that is not in the registry is refused, not swept", r.status === 404, String(r.status));

/* ---------- 8 · the head-line button: every desk, every readable row, questions standing ---------- */
d = await tray();
const wantMemos = d.reduce((n, x) => n + x.rows.filter((y) => y.kind === "memo").length, 0);
const wantMarks = d.reduce((n, x) => n + x.rows.filter((y) => y.kind === "mark" || y.kind === "orphaned").length, 0);
r = await post("/api/tray/read-all", { all: true });
ok("the house sweep took every unread memo on every desk", r.json?.memos === wantMemos, `${r.json?.memos} of ${wantMemos}`);
ok("…and every open mark row", r.json?.marks === wantMarks, `${r.json?.marks} of ${wantMarks}`);
d = await tray();
ok("nothing readable is left anywhere", d.every((x) => !x.rows.some(trayReadable)));
ok("the held question outlived it", kinds(d, Bs.id) === "question", kinds(d, Bs.id));
const t2 = await api("/api/tray");
ok("the number on the button is the number of rows left", t2.json.count === d.reduce((n, x) => n + x.rows.length, 0) && t2.json.count === rows(d), String(t2.json.count));
ok("no desk reports unread memos or open marks any more", (await (await fetch(`${B}/api/boot`)).json()).workspaces.every((w) => !w.unreadMemos && !w.marks));
const r2 = await post("/api/tray/read-all", { all: true });
ok("a second sweep says it moved nothing", r2.json?.memos === 0 && r2.json?.marks === 0, JSON.stringify(r2.json));
const r3 = await post("/api/tray/unread", { swept: {} });
ok("an undo with nothing in it moves nothing", r3.json?.memos === 0 && r3.json?.marks === 0, JSON.stringify(r3.json));

/* ---------- 9 · the client half: buttons, counts, the toast, its undo, and the margin's own words ---------- */
await post("/api/tray/unread", { swept: { [A.id]: { memos: [71, 72], marks: [mA.id, mA2.id] } } });
await post(`/api/memo/read?ws=${A.id}`, { turn: 72 }); // A: two open marks + one unread memo
await memo(Bs.id, 10, "the second thing done at B");    // B: a readable row beside its question
const chrome = await startChrome(`${B}/?ws=${A.id}`);
const c = await connect("8899");
await sleep(2200);
await c.send("Emulation.setDeviceMetricsOverride", { width: 980, height: 900, deviceScaleFactor: 1, mobile: false });
const shot = async (n) => {
  const { data } = await c.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(`/tmp/kw-rig/tray-${n}.png`, Buffer.from(data, "base64")); // eyeball the buttons themselves
};
await c.js(`loadState()`);
await sleep(700);
await c.js(`openTray()`);
await sleep(700);
await shot("1-open");
const labels = await c.js(`[...document.querySelectorAll('#trayBody .trayclear')].map(b=>b.textContent)`);
const want = (await tray()).filter((x) => x.rows.some(trayReadable)).length + 1; // one per desk with readable rows, one on the head line
ok("a button appears exactly where there is something to read, and it counts itself", labels.length === want && /mark all read \(4\)/.test(labels[0]), labels.join(" | "));
// the foreign desk's own button, beside a question row the button must leave alone
await c.js(`[...document.querySelectorAll('#trayBody .traydesk')].find(s=>/tray-sweep-B/.test(s.textContent)).querySelector('.trayclear').click()`);
await sleep(1100);
const toastText = await c.js(`[...document.querySelectorAll('#toaster .toast')].map(t=>t.textContent).join(' ; ')`);
ok("the toast names the memo it read, the desk, and the question it could not answer", /1 memo read at .tray-sweep-B./.test(toastText) && /1 question still waiting, and that wants an answer, not a click/.test(toastText), toastText.slice(0, 200));
d = await tray();
ok("and B is left with exactly the row that wants an answer", kinds(d, Bs.id) === "question", kinds(d, Bs.id));
// the desk this tab sits at: sweep, then prove the mark is `seen` where settled marks live — the sheet's margin
await c.js(`openTray()`);
await sleep(600);
await c.js(`document.querySelector('#trayBody .trayhead .trayclear').click()`);
await sleep(1400);
d = await tray();
ok("the house sweep left only the rows that want an answer", d.every((x) => !x.rows.some(trayReadable)) && kinds(d, Bs.id) === "question", JSON.stringify(d.map((x) => x.id + ":" + kinds(d, x.id))));
await c.js(`openTray()`);
await sleep(700);
const listed = await c.js(`document.querySelectorAll('#trayBody .trayrow').length`);
const badge = await c.js(`document.querySelector('#trayN').textContent`);
ok("the badge and the list are one measurement after the sweep", Number(badge) === listed && listed > 0, `${badge} vs ${listed}`);
ok("no read button is offered once nothing is left to read", (await c.js(`document.querySelectorAll('#trayBody .trayclear').length`)) === 0);
await shot("2-after-every-desk");
await c.js(`closeScrim('#trayScrim'); openViewer(${JSON.stringify(sheetA.id)})`);
await sleep(1200);
const margin = await c.js(`document.querySelector('#viewerBody')?.innerText || ''`);
ok("the sheet's own margin says what happened, in the desk's words", /seen — read in the out-tray/.test(margin), margin.split("\n").filter((l) => /seen/.test(l)).join(" | ").slice(0, 160));
// undo the house sweep from the toast
await c.js(`closeScrim('#viewerScrim')`);
await c.js(`[...document.querySelectorAll('#toaster .toast button')].pop().click()`);
await sleep(1400);
d = await tray();
ok("undo: A's memo and both its mark rows are back on the tray", kinds(d, A.id) === "mark,mark,memo", kinds(d, A.id));
const errs = (c.logs || []).filter((l) => /^EXCEPTION/.test(l));
ok("the page never threw", errs.length === 0, errs.slice(0, 3).join(" | "));

c.ws.close();
try { chrome.kill(); } catch {}
console.log(fails ? `\n${fails} VERDICT(S) FAILED` : "\nALL VERDICTS PASSED");
process.exit(fails ? 1 : 0);
