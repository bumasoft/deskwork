/* The side chat — a conversation that must leave no trace anywhere but in its own panel.

   One real pi process, one real answer, and the assertion that matters most: the desk the chat sits
   beside does not move. Every other promise the feature makes is a variation on that — no sheet, no
   memo, no plan, no trace row, no knock — so it is measured by diffing the desk's own /api/state
   before and after, rather than by hoping nothing was wired up.

   Run it through the rig (it spends a real model call and writes into the rig's copy of workspaces/):
     ./kick.sh chat-probe.mjs                                                   */
import { readFileSync, existsSync, readdirSync } from "node:fs";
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
  }).then(async (r) => {
    const j = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error(`${r.status} ${JSON.stringify(j)}`), { status: r.status });
    return j;
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* every frame the stream carries while the probe works, so "no trace" is about the whole wire */
const frames = [];
const ac = new AbortController();
const stream = (async () => {
  const res = await fetch(`${BASE}/api/events`, { signal: ac.signal });
  const rd = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const data = chunk.split("\n").find((l) => l.startsWith("data: "));
      if (data) { try { frames.push(JSON.parse(data.slice(6))); } catch {} }
    }
  }
})().catch(() => {});
void stream;

const store = new Store();
const desk = await api("/api/workspaces", "POST", { name: "Side Chat" });
const id = desk.id;
await store.loadRegistry();
const P = (...p) => path.join(store.wsDir(id), ...p);

// a human sheet on the desk first: the chat must not touch it, and its absence would hide a wipe
const note = await api("/api/items/note", "POST", { title: "leave me alone", body: "placed by hand" }, id);
void note;

const sent = (m) => api("/api/chat", "POST", { text: m }, id);
const until = async (what, fn, ms = 90000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${what}`);
};

/* ---- empty to begin with ---- */
const first = await api("/api/chat", "GET", undefined, id);
ok("a desk nobody has chatted at is off, with no messages", first.state === "off" && first.messages.length === 0, JSON.stringify(first));
ok("and it did not create a chat folder just to say so", !existsSync(P(".desk/chat/log.jsonl")));

/* ---- the desk, exactly as it was, before the conversation ---- */
const before = await api("/api/state", "GET", undefined, id);
const deskShape = (s) => JSON.stringify({
  items: s.items.map((x) => [x.id, x.kind, x.path, x.turn, x.size]),
  memos: s.memos,
  plan: s.plan,
  shelf: s.shelf,
  trace: s.trace,
  touched: s.touched.folders,
  agent: s.agent,
});

/* ---- ask it something ---- */
const SENTINEL = "vermillion-otter-42";
const question = `Reply with exactly this word and nothing else: ${SENTINEL}`;
frames.length = 0; // the seeding above put an item frame on the wire itself; what follows must be the chat's doing alone
await sent(question);

const said = await until("chat-say", async () => {
  const c = frames.filter((e) => e.t === "chat-say" && e.w === id);
  return c.length ? c[c.length - 1] : null;
});
ok("the answer arrives under its own name", !!said.text, JSON.stringify(said).slice(0, 160));
ok("and the answer is the one that was asked for", said.text.includes(SENTINEL), JSON.stringify(said.text).slice(0, 120));

const chatFrames = frames.filter((e) => String(e.t).startsWith("chat-"));
ok("it streamed something on the way", chatFrames.some((e) => e.t === "chat-delta") || chatFrames.some((e) => e.t === "chat-you"), JSON.stringify([...new Set(chatFrames.map((e) => e.t))]));
ok("every chat frame carries the desk it belongs to", chatFrames.every((e) => e.w === id));
ok("no desk-named frame was ever sent for a chat",
  !frames.some((e) => ["item", "memo", "plan", "say", "think", "tool", "delta", "artifact", "attention", "attention-nudge", "attention-clear", "toast"].includes(e.t) && e.w === id),
  JSON.stringify([...new Set(frames.filter((e) => e.w === id).map((e) => e.t))]));
ok("the desk assistant's state never moved", before.agent.state === "off" && frames.filter((e) => e.t === "agent" && e.w === id).length === 0);

const after = await api("/api/state", "GET", undefined, id);
ok("THE DESK DID NOT MOVE: /api/state is identical across a whole exchange",
  deskShape(before) === deskShape(after),
  deskShape(before) === deskShape(after) ? "" : `BEFORE ${deskShape(before).slice(0, 400)}\n  AFTER ${deskShape(after).slice(0, 400)}`);

/* ---- the log is the conversation, and nothing else ---- */
const log = (await api("/api/chat", "GET", undefined, id)).messages;
ok("the log holds the question and the answer, in that order",
  log.length === 2 && log[0].role === "you" && log[1].role === "waka" && log[0].text.includes(SENTINEL), JSON.stringify(log.map((l) => [l.role, String(l.text).slice(0, 24)])));
ok("the log is on disk under the chat's own folder", existsSync(P(".desk/chat/log.jsonl")));
ok("and nowhere that the desk reads: nothing under findings/ or output/",
  !existsSync(P("findings", "chat")) && !existsSync(P("output", "chat")));

const stateNow = await api("/api/state", "GET", undefined, id);
ok("the chat's own state is not in the desk's agent block", stateNow.agent.state === "off");
ok("the desk brief does not mention the chat folder", !(await store.brief(id)).includes(".desk/chat"));

/* ---- it remembers: a second message continues the same session ---- */
const sessionBefore = JSON.parse(readFileSync(P(".desk/chat/session.json"), "utf8")).sessionId;
ok("its memory lives under its own session dir, not pi's", existsSync(P(".desk/chat/sessions")));
ok("and not in server/pi-home/sessions", !readdirSync(path.resolve(import.meta.dirname, "server/pi-home/sessions"))
  .some((d) => { try { return readdirSync(path.resolve(import.meta.dirname, "server/pi-home/sessions", d)).some((f) => f.endsWith(`_${sessionBefore}.jsonl`)); } catch { return false; } }));

/* ---- clear: the panel forgets and so does the model ---- */
const cleared = await api("/api/chat/clear", "POST", undefined, id);
await sleep(300);
const gone = await api("/api/chat", "GET", undefined, id);
ok("clear empties the log", gone.messages.length === 0, JSON.stringify(gone.messages.map((m) => m.role)));
ok("clear reports forgetting a session file", cleared.ok && cleared.forgotten >= 1, JSON.stringify(cleared));
const sessionAfter = JSON.parse(readFileSync(P(".desk/chat/session.json"), "utf8")).sessionId;
ok("and the session id it seats next is a different one", sessionAfter !== sessionBefore);
const clearedDir = path.resolve(import.meta.dirname, "server/pi-home/chat-sessions-cleared", id);
ok("the old conversation was moved out of the workspace", existsSync(clearedDir) && readdirSync(clearedDir).some((f) => f.endsWith(`_${sessionBefore}.jsonl`)), clearedDir);
ok("out of pi's reach as well", !existsSync(P(".desk/chat/sessions")) || !readdirSync(P(".desk/chat/sessions")).some((d) => {
  try { return readdirSync(path.join(P(".desk/chat/sessions"), d)).some((f) => f.endsWith(`_${sessionBefore}.jsonl`)); } catch { return false; }
}));
ok("clearing the chat announced itself as a chat frame", frames.some((e) => e.t === "chat-cleared" && e.w === id));
ok("and emptied nothing on the desk — the human's sheet is still there",
  (await api("/api/state", "GET", undefined, id)).items.some((x) => x.kind === "note"));

/* ---- a chat survives the desk's own wipes, and a firing does not touch it ---- */
await sent("Reply with exactly one word: plum");
await until("the second answer", async () => ((await api("/api/chat", "GET", undefined, id)).messages.length >= 2 ? true : null));
const fired = await api("/api/agent/fire", "POST", undefined, id);
ok("firing the assistant destroys the desk's paper…", fired.ok && existsSync(P(".desk/trash.json")));
const stillThere = await api("/api/chat", "GET", undefined, id);
ok("…and leaves the side chat's conversation exactly where it was", stillThere.messages.length === 2, JSON.stringify(stillThere.messages.map((m) => m.role)));

/* ---- the routes refuse to guess ---- */
const emptyPost = await fetch(`${BASE}/api/chat?ws=${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "  " }) });
ok("an empty message is a 400, not a prompt", emptyPost.status === 400, String(emptyPost.status));
const noDesk = await fetch(`${BASE}/api/chat?ws=no-such-desk`);
ok("an unknown desk is a 404", noDesk.status === 404, String(noDesk.status));

ac.abort();
console.log(fails ? `\n${fails} FAILURE(S)` : "\nall green");
process.exit(fails ? 1 : 0);
