/* Streaming probe, server half — what the pi RPC bridge hands the browser while the assistant
   writes, and what it keeps out of the trace file. Drives AgentSession.handle directly with the
   event shapes in pi's docs/rpc.md: no pi process, no desk, no writes (the store is a stub).

   node tools/probe/stream-server-probe.mjs          (runs against the repo as it stands) */
import { AgentManager } from "../../server/agent.js";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

const traced = [];
const emitted = [];
const store = {
  wsDir: () => "/tmp/kw-rig",
  getPlan: async () => ({ status: "", items: [] }),
  lastTurn: async () => 0,
  getOrCreateSessionId: async () => "probe-session",
  effectiveSettings: async () => ({ model: null, thinking: null, from: {} }),
  savePlan: async () => {},
  saveTurnCounter: async () => {},
  appendTrace: async (id, e) => { traced.push(e); },
};
const mgr = new AgentManager(store, (ev) => emitted.push(ev));
const s = mgr.session("probe-desk");
s.state = "working";
s.turn = 1;

const msg = (events) => {
  s.handle({ type: "message_start" });
  for (const e of events) s.handle({ type: "message_update", assistantMessageEvent: e });
};

/* ---- a message that reasons, then answers --------------------------------------- */
msg([
  { type: "thinking_start", contentIndex: 0 },
  { type: "thinking_delta", contentIndex: 0, delta: "Two places " },
  { type: "thinking_delta", contentIndex: 0, delta: "to touch." },
  { type: "thinking_end", contentIndex: 0, content: "Two places to touch." },
  { type: "text_start", contentIndex: 1 },
  { type: "text_delta", contentIndex: 1, delta: "Doing " },
  { type: "text_delta", contentIndex: 1, delta: "it now." },
  { type: "text_end", contentIndex: 1, content: "Doing it now." },
]);
s.handle({
  type: "message_end",
  message: { role: "assistant", timestamp: Date.now(), content: [{ type: "thinking", thinking: "Two places to touch." }, { type: "text", text: "Doing it now." }] },
});

const d = emitted.filter((e) => e.t === "delta");
const think = d.filter((e) => e.k === "think");
const say = d.filter((e) => e.k === "text");
ok("reasoning streams to the tab: open, two deltas, end", think.length === 4 && think[0].ph === "open" && think[1].d === "Two places " && think[2].d === "to touch." && think[3].ph === "end", JSON.stringify(think));
ok("the answer streams the same way", say.length === 4 && say[0].ph === "open" && say[1].d === "Doing " && say[3].ph === "end", JSON.stringify(say));
ok("every block carries its contentIndex and its message generation", think.every((e) => e.i === 0 && e.g === 1) && say.every((e) => e.i === 1 && e.g === 1), JSON.stringify([think[0], say[0]]));
ok("an end event carries that block's own final text", think[3].e === "Two places to touch." && say[3].e === "Doing it now.");
ok("events are tagged with the desk they belong to", emitted.every((e) => e.w === "probe-desk"));

const streamed = d.map((e) => (e.d || "")).join("");
ok("the ink the tab receives is the whole block", streamed === "Two places to touch.Doing it now.", JSON.stringify(streamed));

const thinkTrace = traced.filter((e) => e.t === "think");
const sayTrace = traced.filter((e) => e.t === "say");
ok("one trace line per finished block, not one per token", thinkTrace.length === 1 && sayTrace.length === 1, JSON.stringify(traced.map((e) => e.t)));
ok("the stored block is the whole text", thinkTrace[0]?.text === "Two places to touch." && sayTrace[0]?.text === "Doing it now.");
ok("the tab is told the settled block too", emitted.some((e) => e.t === "think" && e.text === "Two places to touch.") && emitted.some((e) => e.t === "sayEnd" && e.text === "Doing it now."));

/* ---- the next message of the same turn ----------------------------------------- */
const gBefore = think[0].g;
emitted.length = 0;
msg([
  { type: "thinking_start", contentIndex: 0 },
  { type: "thinking_delta", contentIndex: 0, delta: "again" },
]);
const again = emitted.filter((e) => e.t === "delta");
ok("pi restarts contentIndex per message: the generation moves with it", again.every((e) => e.i === 0 && e.g === gBefore + 1), JSON.stringify(again));

/* ---- an empty delta is not an event -------------------------------------------- */
emitted.length = 0;
s.handle({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "" } });
s.handle({ type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: "{\"path\":" } });
ok("an empty delta and tool-call chatter are not forwarded as ink", emitted.filter((e) => e.t === "delta").length === 0, JSON.stringify(emitted));

console.log(fails ? `\n${fails} FAILED` : "\nthe bridge streams what it should and stores what it should");
process.exit(fails ? 1 : 0);
