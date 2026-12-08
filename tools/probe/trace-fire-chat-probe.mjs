/* The three features as the page behaves them: the trace's way back down, the fire door, and the
   side chat's panel.

   The server halves are fire-probe.mjs and chat-probe.mjs. This one is about the screen: that a
   drawer which has stopped following says so and gets you back, that firing asks first with real
   numbers and then leaves the human's own sheets standing, and that a chat paints its conversation,
   keeps its answer when the panel is closed mid-stream, and never writes a line into the trace.

   Run it through the rig (it needs a real answer, so it spends a model call):
     ./kick.sh trace-fire-chat-probe.mjs                                          */
import { startChrome, connect, sleep } from "./cdp.mjs";
import { mkdirSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { Store } from "./server/store.js";

const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };
const api = (p, method = "GET", body, ws) =>
  fetch(`${BASE}${p}${ws ? `?ws=${ws}` : ""}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => { const j = await r.json().catch(() => null); if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(j)}`); return j; });

const store = new Store();
const desk = await api("/api/workspaces", "POST", { name: "Trace Chat Fire" });
const id = desk.id;
await store.loadRegistry();
const P = (...p) => path.join(store.wsDir(id), ...p);
import { writeFileSync, readFileSync } from "node:fs";
const put = (rel, txt) => { const p = P(...rel.split("/")); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, txt); };

// a desk with one paper of the assistant's, one of the human's, and a chat already underway
const humanNote = await api("/api/items/note", "POST", { title: "human note", body: "mine" }, id);
await store.addItem(id, { kind: "artifact", title: "paper.md", relPath: "findings/paper.md", size: 6, source: "agent", meta: { fresh: true }, turn: 1 });
put("findings/paper.md", "paper\n");
await store.addMemo(id, { turn: 1, startedAt: Date.now() - 5000, endedAt: Date.now(), headline: "wrote the paper", sheets: [], files: [], assumptions: [], questions: [], openItems: [], unread: true });
await store.appendChatLine(id, { ts: Date.now() - 4000, role: "you", text: "what does this repo do?" });
await store.appendChatLine(id, { ts: Date.now() - 3000, role: "waka", text: "It is a **desk** for one assistant.\n\n- paper\n- traces" });

const chrome = await startChrome(`${BASE}/?ws=${id}`);
const c = await connect("8899");
await sleep(1800);

/* ================= A · the way back to the bottom ================= */
const a1 = await c.js(`(() => {
  const host = document.querySelector('#trace');
  document.querySelector('#btnTrace').click();            // open the drawer
  for (let i = 0; i < 60; i++) addTrace({ t: "status", ts: Date.now(), text: "row " + i });
  return { open: !document.querySelector('#drawer').classList.contains('hidden'),
           rows: host.childElementCount,
           pinned: host.scrollHeight - host.scrollTop - host.clientHeight,
           btn: document.querySelector('#btnTraceBottom').classList.contains('hidden') };
})()`);
ok("opening the drawer shows a log pinned to its newest line", a1.open && a1.pinned <= 2 && a1.rows >= 60, JSON.stringify(a1));
ok("a followed drawer has no jump button to show", a1.btn === true);

const a2 = await c.js(`(async () => {
  const host = document.querySelector('#trace');
  host.scrollTop = 0;                                     // the human scrolled up to re-read
  host.dispatchEvent(new Event('scroll'));
  await new Promise(r => setTimeout(r, 50));
  const before = { top: host.scrollTop, hidden: document.querySelector('#btnTraceBottom').classList.contains('hidden') };
  for (let i = 0; i < 7; i++) addTrace({ t: "status", ts: Date.now(), text: "arrived while away " + i });
  await new Promise(r => setTimeout(r, 50));
  return { before, top: host.scrollTop, hidden: document.querySelector('#btnTraceBottom').classList.contains('hidden'),
           label: document.querySelector('#btnTraceBottom').textContent.trim() };
})()`);
ok("scrolled up: the button stays out of the way until something actually arrives", a2.before.hidden === true, JSON.stringify(a2.before));
ok("and the log grows underneath without moving the view", a2.top === a2.before.top, `${a2.before.top} → ${a2.top}`);
ok("the button appears with a count of what was missed", a2.hidden === false && /7 new/.test(a2.label), a2.label);

const a3 = await c.js(`(async () => {
  document.querySelector('#btnTraceBottom').click();
  await new Promise(r => setTimeout(r, 400));
  const host = document.querySelector('#trace');
  return { gap: Math.round(host.scrollHeight - host.scrollTop - host.clientHeight),
           hidden: document.querySelector('#btnTraceBottom').classList.contains('hidden') };
})()`);
ok("pressing it lands on the last line and clears the count", a3.gap <= 2 && a3.hidden === true, JSON.stringify(a3));

const a4 = await c.js(`(async () => {
  const host = document.querySelector('#trace');
  const last = () => host.lastElementChild.querySelector('.body').textContent;
  const seen = last();
  // a turn keeps writing while the human reads elsewhere, then a chip changes what the log holds
  host.scrollTop = 0; host.dispatchEvent(new Event('scroll'));
  for (let i = 0; i < 5; i++) addTrace({ t: "status", ts: Date.now(), text: "more ink " + i });
  await new Promise(r => setTimeout(r, 30));
  const midTop = host.scrollTop;
  document.querySelector('#chips .chip[data-f="tool"]').click();  // a chip change repaints from the server
  await new Promise(r => setTimeout(r, 900));
  return { seen, midTop, gapAfterChip: Math.round(host.scrollHeight - host.scrollTop - host.clientHeight),
           btnHidden: document.querySelector('#btnTraceBottom').classList.contains('hidden'), followed: null };
})()`);
ok("a filter change repaints the log at the bottom, following", a4.gapAfterChip <= 2 && a4.btnHidden === true, JSON.stringify(a4));

// back to the whole log, then flood it: the cap is what a followed drawer must survive without
// the human noticing — the count stays at the bottom, not somewhere in the middle
await c.js(`(async () => { document.querySelector('#chips .chip[data-f="all"]').click(); await new Promise(r => setTimeout(r, 700)); })()`);
const a5 = await c.js(`(async () => {
  const host = document.querySelector('#trace');
  const before = host.scrollHeight - host.scrollTop - host.clientHeight;
  for (let i = 0; i < 900; i++) addTrace({ t: "status", ts: Date.now(), text: "flood " + i });
  await new Promise(r => setTimeout(r, 300));
  return { before, rows: host.childElementCount,
           pinned: Math.round(host.scrollHeight - host.scrollTop - host.clientHeight),
           last: host.lastElementChild.querySelector('.body').textContent };
})()`);
ok("trimming old rows does not move a followed log", a5.rows <= 700 && a5.rows >= 890 - 200 && a5.pinned <= 2 && /flood 899/.test(a5.last), JSON.stringify(a5));
const a6 = await c.js(`(async () => {
  const host = document.querySelector('#trace');
  const btn = document.querySelector('#btnTraceBottom');
  host.scrollTop = 0;
  host.dispatchEvent(new Event('scroll'));
  await new Promise(r => setTimeout(r, 60));
  const away = { top: host.scrollTop, height: host.scrollHeight, view: host.clientHeight, hidden: btn.classList.contains('hidden'), filter: S.traceFilter };
  addTrace({ t: "status", ts: Date.now(), text: "one more" });
  await new Promise(r => setTimeout(r, 60));
  const shown = btn.textContent.trim();
  btn.click();
  await new Promise(r => setTimeout(r, 80));
  return { away, shown, top: host.scrollTop, last: host.lastElementChild.textContent.slice(0, 30), rows: host.childElementCount, pinned: Math.round(host.scrollHeight - host.scrollTop - host.clientHeight) };
})()`);
ok("a count kept while rows scrolled away underneath still means press-and-arrive",
  a6.away.height > a6.away.view + 200 && /1 new/.test(a6.shown) && a6.pinned <= 2 && /one more/.test(a6.last), JSON.stringify(a6));

/* ================= C · the side chat panel ================= */
const traceRowsBefore = await c.js(`document.querySelector('#trace').childElementCount`);
const c1 = await c.js(`(async () => {
  document.querySelector('#btnChat').click();
  await new Promise(r => setTimeout(r, 700));
  const rows = [...document.querySelectorAll('#chatLog .chatrow')];
  return {
    open: !document.querySelector('#chatpanel').classList.contains('hidden'),
    roles: rows.map(r => r.className.replace('chatrow ', '')),
    html: rows.map(r => r.querySelector('.said').innerHTML.slice(0, 60)),
    text: rows.map(r => r.querySelector('.said').textContent.trim()),
    state: document.querySelector('#chatStateText').textContent,
  };
})()`);
ok("the panel opens and paints the conversation from the log", c1.open && c1.roles.join(",") === "you,waka", JSON.stringify(c1.roles));
ok("the assistant's words are markdown, the human's are not", /<strong>desk<\/strong>|<b>desk<\/b>/.test(c1.html[1]) && !/[<>]/.test(c1.html[0]), JSON.stringify(c1.html));
ok("an empty conversation is not the desk's assistant state", c1.state === "not seated" || c1.state === "ready", c1.state);

// a real question, sent through the panel, while the drawer watches
const c2 = await c.js(`(async () => {
  document.querySelector('#chatText').value = 'Reply with exactly one word: plum';
  document.querySelector('#chatForm').requestSubmit();
  await new Promise(r => setTimeout(r, 1200));
  return { typed: document.querySelector('#chatText').value,
           youRows: document.querySelectorAll('#chatLog .chatrow').length,
           youRow: [...document.querySelectorAll('#chatLog .chatrow')].map(r => r.className + ":" + r.textContent).join(" | ") };
})()`);
ok("Enter in the box sends, and the box empties itself", c2.typed === "", JSON.stringify(c2.typed));
ok("the question appears in the log immediately, before the answer",
  /waka/.test(c2.youRow) === true && /you/.test(c2.youRow) && c2.youRows === 3, JSON.stringify(c2).slice(0, 160));

const c3 = await c.js(`(async () => {
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    const rows = [...document.querySelectorAll('#chatLog .chatrow')];
    const last = rows.filter(r => r.classList.contains('waka')).pop();   // the human's own line says "plum" too
    if (last && /plum/i.test(last.textContent) && !last.classList.contains('live')) break;
    await new Promise(r => setTimeout(r, 300));
  }
  const k = [...document.querySelectorAll('#chatLog .chatrow.waka')].pop();
  return { rows: [...document.querySelectorAll('#chatLog .chatrow')].map(r => r.className.replace('chatrow ', '')),
           last: k ? k.querySelector('.said').textContent.trim() : "(no answer row)",
           live: document.querySelectorAll('#chatLog .chatrow.live').length };
})()`);
ok("the answer lands in the panel as its own row", /plum/i.test(c3.last) && c3.rows.filter((r) => r.startsWith("waka")).length === 2, JSON.stringify(c3));
ok("and no caret is left blinking", c3.live === 0);

const c4 = await c.js(`(() => {
  document.querySelector('#btnChatClose').click();          // close it mid-nothing
  return { closed: document.querySelector('#chatpanel').classList.contains('hidden') };
})()`);
await sleep(400);
const c5 = await c.js(`(async () => {
  document.querySelector('#btnChat').click();
  await new Promise(r => setTimeout(r, 800));
  return { rows: document.querySelectorAll('#chatLog .chatrow').length,
           text: [...document.querySelectorAll('#chatLog .chatrow .said')].map(n => n.textContent.trim()).join(" ⏎ ").slice(0, 160) };
})()`);
ok("reopening repaints the same conversation from the server's log", c5.rows === 4, JSON.stringify(c5).slice(0, 200));
ok("the closed panel missed nothing that the log kept", /plum/.test(c5.text), c5.text);

const c6 = await c.js(`document.querySelector('#trace').childElementCount`);
ok("THE TRACE GAINED NOTHING while a whole conversation happened", Number(c6) === Number(traceRowsBefore), `${traceRowsBefore} → ${c6}`);

const c7 = await api("/api/state", "GET", undefined, id);
ok("and the desk itself never heard about it", c7.memos.length === 1 && c7.items.length === 2 && c7.trace.length === 0,
  JSON.stringify({ memos: c7.memos.length, items: c7.items.length, trace: c7.trace.length }));

/* ================= B · the fire door ================= */
const b1 = await c.js(`(async () => {
  document.querySelector('#btnChatClose').click();
  document.querySelector('#btnTrace').click();              // the drawer is where both wipes live
  await new Promise(r => setTimeout(r, 100));
  const b = document.querySelector('#btnTraceFire');
  b.click();
  await new Promise(r => setTimeout(r, 600));
  return {
    danger: b.className.includes("danger"),
    beforeClear: document.querySelector('#btnTraceClear').className.includes("danger"),
    asked: !document.querySelector('#askScrim').classList.contains('hidden'),
    text: document.querySelector('#askText').textContent,
    okLabel: document.querySelector('#askOk').textContent.trim(),
    stillOnDesk: document.querySelectorAll('#stacks .sheet').length,
  };
})()`);
ok("firing is a danger button beside clearing traces", b1.danger && b1.beforeClear);
ok("it asks first", b1.asked);
ok("and the question names the counts off the desk, not off this tab's memory",
  /1 paper/.test(b1.text) && /1 turn memo/.test(b1.text) && /Your own 1 sheet stays/.test(b1.text), b1.text.slice(0, 260));
ok("the confirm button says what it is", /Burn!/.test(b1.okLabel), b1.okLabel);

const b2 = await c.js(`(async () => {
  document.querySelector('#askCancel').click();
  await new Promise(r => setTimeout(r, 200));
  return { sheets: document.querySelectorAll('#stacks .sheet').length, papers: document.querySelectorAll('#stacks .stack .sheet[data-kind="artifact"]').length };
})()`);
ok("cancelling destroyed nothing", existsSync(P("findings/paper.md")) && b2.sheets >= 2, JSON.stringify(b2));

const b3 = await c.js(`(async () => {
  document.querySelector('#btnTraceFire').click();
  await new Promise(r => setTimeout(r, 500));
  document.querySelector('#askOk').click();                  // Burn!
  await new Promise(r => setTimeout(r, 1500));
  return {
    toasts: [...document.querySelectorAll('#toaster .toast')].map(t => t.textContent).join(" || "),
    agentStack: [...document.querySelectorAll('#stacks .stack')].map(s => s.querySelector('h2')?.textContent.trim()).filter(Boolean),
    papers: [...document.querySelectorAll('#stacks .sheet')].map(s => s.textContent).join(" | ").slice(0, 120),
    traceRows: document.querySelector('#trace').childElementCount,
    plan: document.querySelector('#planList').children.length,
    shelfBadge: document.querySelector('#shelfN').textContent,
  };
})()`);
ok("firing says what it destroyed", /fired — 1 paper and 1 turn memo destroyed/.test(b3.toasts), b3.toasts.slice(0, 200));
ok("the assistant's papers are gone from the desk", !/paper\.md/.test(b3.papers), b3.papers);
ok("the turn memo is gone with them", !b3.agentStack.some((h) => /Papers/i.test(h)) || !/wrote the paper/.test(b3.papers), JSON.stringify(b3.agentStack));
ok("the human's own sheet is still on the desk", /human note/.test(b3.papers), b3.papers);
ok("the clipboard came off", b3.plan === 0, String(b3.plan));
ok("the drawer emptied itself", b3.traceRows === 0, String(b3.traceRows));

const b4 = await api("/api/state", "GET", undefined, id);
ok("and the server agrees: one sheet, no memos, no trace", b4.items.length === 1 && b4.memos.length === 0 && b4.trace.length === 0,
  JSON.stringify({ items: b4.items.map((i) => i.kind), memos: b4.memos.length }));
ok("the human's file survived on disk", existsSync(P("desk", "notes", "human note.md")));
ok("the assistant's did not", !existsSync(P("findings/paper.md")));
const b5 = await api("/api/chat", "GET", undefined, id);
ok("firing left the side chat's history where it was", b5.messages.length === 4, JSON.stringify(b5.messages.map((m) => m.role)));

/* ================= the chat clears itself ================= */
const c8 = await c.js(`(async () => {
  document.querySelector('#btnChat').click();
  await new Promise(r => setTimeout(r, 600));
  document.querySelector('#btnChatClear').click();
  await new Promise(r => setTimeout(r, 300));
  const asked = !document.querySelector('#askScrim').classList.contains('hidden');
  const text = document.querySelector('#askText').textContent;
  document.querySelector('#askOk').click();
  await new Promise(r => setTimeout(r, 700));
  return { asked, text, rows: document.querySelectorAll('#chatLog .chatrow').length,
           hint: document.querySelector('#chatLog .chatempty')?.textContent.slice(0, 40) || "",
           toasts: [...document.querySelectorAll('#toaster .toast')].map(t => t.textContent).join(" || ") };
})()`);
ok("clearing the chat asks first, and says the assistant forgets too", c8.asked && /forgets/.test(c8.text), c8.text.slice(0, 160));
ok("then the panel is empty with a line about it", c8.rows === 0 && /Nothing said yet/.test(c8.hint), JSON.stringify(c8).slice(0, 180));
const c9 = await api("/api/chat", "GET", undefined, id);
ok("the log is gone from the desk too", c9.messages.length === 0);

rmSync(P(".desk/chat"), { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILURE(S)` : "\nall green");
process.exit(fails ? 1 : 0);
