/* AC-7 · the Attention Ledger, both halves.

   Server half (no browser, no pi process): the ledger file is the memory the notification layer
   reads, so it is tested as a contract of its own — priority, the seq that every claim is keyed on,
   a need that has not moved staying quiet, a need that *comes back* arriving on the seq the human
   already saw, and the questions a live session holds reaching it through the real ask path.

   Browser half: an unanswered question knocks again on the ladder and stops the instant it is
   answered. The ladder is measured once for real (the 60 s rung) and asserted for the rest, because
   a probe that waits four hours for the hourly rung is a probe nobody runs.

   Run it through the rig — it writes real desk files, into the rig's copy of workspaces/:
     ./kick.sh attention-ledger-probe.mjs                                    */
import { startChrome, connect, sleep } from "./cdp.mjs";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { Store } from "./server/store.js";
import { AgentManager } from "./server/agent.js";
import { ATTENTION_LADDER } from "./server/agent.js";

const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

const newDesk = async (name) =>
  (await fetch(BASE + "/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) })).json();

/* ================= the ledger itself, on a desk of its own =================
   The desk is created through the running server, and this Store instance only ever reads the
   registry — the registry is the server's in-memory copy to write, and two processes editing it is
   the corruption the server's own lock exists to prevent. */
const store = new Store();
const emitted = [];
const mgr = new AgentManager(store, (ev) => emitted.push(ev));
const desk = await newDesk("Ledger Contract");
await store.loadRegistry();
const rawLedger = (id) => {
  try { return JSON.parse(readFileSync(path.join(store.wsDir(id), ".desk/attention.json"), "utf8")); } catch { return null; }
};
const wireQuiet = () => { emitted.length = 0; };
const lastWire = () => emitted[emitted.length - 1] || {};

await store.recomputeAttention(desk.id, []);
ok("a desk that wants nothing says so without a seq", (await store.attentionFor(desk.id)) === null);

const memo = (turn, headline) => store.addMemo(desk.id, { turn, endedAt: Date.now(), headline, sheets: [], files: [], unread: true });
await memo(7, "the migration is applied");
let out = await mgr.touchAttention(desk.id, []);
ok("an unread memo is a need", out?.rec?.need === "turn" && out.rec.turn === 7, JSON.stringify(out?.rec));
ok("and the wire carries it, with a seq to claim on",
  lastWire().t === "attention" && lastWire().seq === 1 && lastWire().w === desk.id, JSON.stringify(lastWire()));
ok("the need is on disk, where a dead tab can still find it",
  (await store.attentionFor(desk.id))?.headline === "the migration is applied");

wireQuiet();
out = await mgr.touchAttention(desk.id, []);
ok("recomputing a need that has not moved emits nothing at all", out?.changed === false && emitted.length === 0, JSON.stringify({ out, emitted: emitted.length }));

await memo(8, "and the probes are green");
out = await mgr.touchAttention(desk.id, []);
ok("a second unread memo behind the first is not new news", out?.changed === false, JSON.stringify(out?.rec));
await store.markMemoRead(desk.id, 7);
out = await mgr.touchAttention(desk.id, []);
ok("reading the oldest one moves the need to the next, with a new seq",
  out?.changed === true && out.rec.need === "turn" && out.rec.turn === 8 && out.rec.seq === 2, JSON.stringify(out?.rec));

/* a question, arriving the way pi's ask_user arrives: through the session that holds it */
const session = mgr.session(desk.id);
const beforeAsk = emitted.length;
session.handle({ type: "extension_ui_request", method: "select", id: "q-99", title: "which of the two routes?", options: ["ledger", "poll"] });
await sleep(250);
const asked = (emitted.slice(beforeAsk).find((e) => e.t === "attention")) || {};
ok("an ask from the assistant outranks the note waiting to be read",
  asked.t === "attention" && asked.need === "question" && asked.questionId === "q-99" && asked.turn === null, JSON.stringify(asked));
ok("and the question itself is on the wire, so a banner can land on it", asked.headline === "which of the two routes?");

await store.markMemoRead(desk.id, 8);
out = await mgr.touchAttention(desk.id, session.openQuestions());
ok("with the memos read, the question is the only need left", out?.changed === false && out.rec.need === "question", JSON.stringify(out?.rec));

session.answer({ id: "q-99", value: "ledger", cancelled: false });
await sleep(250);
const cleared = emitted.find((e) => e.t === "attention-clear") || {};
ok("answering it clears the desk", cleared.t === "attention-clear" && cleared.need === "question", JSON.stringify(cleared));
ok("and the file says quiet, with a seq past the need it closed",
  (await store.attentionFor(desk.id)) === null && rawLedger(desk.id)?.seq === cleared.seq && rawLedger(desk.id)?.was === "question", JSON.stringify(rawLedger(desk.id)));

/* the one need memos cannot describe */
out = await mgr.touchAttention(desk.id, [], { need: "error", headline: "pi exited 1 mid-turn" });
ok("a process that died mid-task is the loudest need there is", out?.rec?.need === "error", JSON.stringify(out?.rec));
await memo(9, "a note left before the crash");
out = await mgr.touchAttention(desk.id, []);
ok("and it is not displaced by a memo while it stands", out?.changed === false && out.rec.need === "error", JSON.stringify(out?.rec));
out = await mgr.touchAttention(desk.id, [], false);
ok("closing the error lets the memo speak", out?.rec?.need === "turn" && out.rec.turn === 9, JSON.stringify(out?.rec));
await store.markMemoRead(desk.id, 9);
await mgr.touchAttention(desk.id, []);

/* a need that goes away and comes back must not knock twice for news that was never new */
await memo(20, "the report is drafted");
const announced = await mgr.touchAttention(desk.id, []);
const q2 = mgr.session(desk.id);
q2.questions.set("q-20", { title: "ship it?", options: [] });
const displaced = await mgr.touchAttention(desk.id, q2.openQuestions());
q2.questions.delete("q-20");
const returned = await mgr.touchAttention(desk.id, q2.openQuestions());
ok("a need that returns unchanged carries the seq it was announced at, not a fresh one",
  announced.rec.need === "turn" && displaced.rec.need === "question" && returned.rec.need === "turn"
  && returned.rec.seq === announced.rec.seq && returned.rec.seq !== displaced.rec.seq,
  `announced=${announced.rec.seq} displaced=${displaced.rec.seq} returned=${returned.rec.seq}`);
/* The frame still goes out — the tab has to learn the need came back — but it goes out on the old
   seq, which is the key every claim was written against, so no second banner is owed. */
const sameSeq = emitted.filter((e) => e.t === "attention" && e.seq === announced.rec.seq);
ok("and the wire carries that old seq, which is the key a claim is keyed on",
  sameSeq.length === 2 && sameSeq.every((e) => e.need === "turn" && e.turn === 20),
  JSON.stringify(sameSeq.map((e) => `${e.need}@${e.seq}`)));

/* ================= the ladder, and a worker that stops when it is answered =================
   The rungs are the server's (see ATTENTION_LADDER); kick.sh may shrink them through
   DESKWORK_ATTENTION_LADDER so this finishes in seconds, while the assertion below still reads the
   ladder the shipped server keeps when that variable is unset. */
rmSync("/tmp/kdbug/chrome-profile-9333", { recursive: true, force: true });
const home = await newDesk("Ladder Home");
const away = await newDesk("Ladder Waiting");
const b0 = await (await fetch(BASE + "/api/boot")).json();
for (const w of b0.workspaces) {
  if (w.id === home.id || w.id === away.id) continue;
  const m = await (await fetch(`${BASE}/api/memos?ws=${w.id}`)).json();
  for (const memo3 of m.memos || []) {
    if (memo3.unread) await fetch(`${BASE}/api/memo/read?ws=${w.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn: memo3.turn }) });
  }
}

await startChrome("about:blank");
let c = await connect("");
await c.send("Browser.setPermission", { permission: { name: "notifications" }, setting: "granted", origin: BASE });
await c.send("Page.navigate", { url: `${BASE}/?ws=${home.id}` });
await sleep(2600);

const need = async (ws, body) => (await fetch(`${BASE}/api/probe/need?ws=${ws}`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
})).json();
const armed = async () => (((await (await fetch(`${BASE}/api/attention`)).json()).armed || {})[away.id] || []);
/* Every banner the worker puts up reports itself to the server — that is the knock log's whole
   purpose — so a re-presented banner is counted there rather than by a Chrome-only property. */
const posted = async () => (((await (await fetch(`${BASE}/api/notify/log`)).json()).log || [])
  .filter((r) => r.ws === away.id && /posted/.test(r.outcome || "")).length);

const src = readFileSync("./server/agent.js", "utf8").replace(/\s+/g, " ");
ok("the ladder the server keeps is 1 min, 5 min, 15 min, then hourly up to three more times",
  src.includes("[60e3, 5 * 60e3, 15 * 60e3, 60 * 60e3, 120 * 60e3, 180 * 60e3]"), ATTENTION_LADDER.join(","));
/* Spaced, never stacked: three timers armed for the same instant is three banners in one second about
   one need — a storm wearing a reminder's clothes. */
ok("and no two rungs ever land in the same moment",
  ATTENTION_LADDER.every((ms, i) => i === 0 || ms > ATTENTION_LADDER[i - 1]), ATTENTION_LADDER.join(","));

await need(away.id, { need: "question", qid: "q-1", title: "shall I ship the ledger?" });
await sleep(1600);
const t0 = await posted();
const a0 = await armed();
/* One rung may already have been paid by the time the banner's own report comes back — at a 3-second
   ladder that is a race with the browser, not a defect. What must hold: one knock, and a schedule of
   later rungs, in order, still owing. */
ok("the question knocks once, and the ladder behind it is owing in order",
  t0 === 1 && a0.length >= ATTENTION_LADDER.length - 1 && a0[0] > 0
  && a0.every((v, i) => i === 0 || v > a0[i - 1]), JSON.stringify({ t0, a0 }));

/* The windows sit in the middle of each gap, not right after a rung: a timer that fires a half-second
   late is the ladder working, and a probe that measures on the boundary only proves its own timing. */
await sleep(ATTENTION_LADDER[0] + (ATTENTION_LADDER[1] - ATTENTION_LADDER[0]) / 2);
const t1 = await posted();
ok("an unanswered question knocks itself again on the first rung", t1 === t0 + 1, `${t0} → ${t1} posts`);
await sleep((ATTENTION_LADDER[2] - ATTENTION_LADDER[1]) / 2);
const t2 = await posted();
ok("and again on the second — the ladder runs, it does not stop after one rung", t2 === t1 + 1, `${t1} → ${t2} posts`);
ok("while it runs, the reminders it still owes are counted openly", (await armed()).length >= 1, JSON.stringify(await armed()));

await need(away.id, { need: "answer", qid: "q-1" });
await sleep(900);
ok("answering it stops the reminders within a second", (await armed()).length === 0, JSON.stringify(await armed()));
const tAfter = await posted();
await sleep((ATTENTION_LADDER[2] ?? 0) - (ATTENTION_LADDER[1] ?? 0) + 2000); // past the rung that would have fired next
ok("and nothing at all is posted for a need that closed", (await posted()) === tAfter, `${tAfter} → ${await posted()} posts`);

const thrown = ((await (await fetch(`${BASE}/api/notify/log`)).json()).log || []).filter((r) => r.outcome === "throw");
ok("and none of it threw", thrown.length === 0, JSON.stringify(thrown.slice(0, 2)));

console.log(fails ? `\n${fails} FAIL` : "\nall passed");
process.exit(fails ? 1 : 0);
