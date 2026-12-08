// Sanity harness: drive a real AgentSession (via AgentManager.session) through a
// fake pi turn and check that the snapshot carries the in-flight ink a mid-turn joiner needs.
import { AgentManager } from "../server/agent.js";

const emitted = [];
const mgr = new AgentManager({
  wsDir: () => "/tmp/fake-ws", savePlan: async () => {}, appendTrace: async () => {},
  recomputeAttention: async () => null, saveTurnCounter: async () => {},
}, (ev) => emitted.push(ev));
const s = mgr.session("ws-test");
s.trace = () => {}; // keep the disk trace out of this: we are testing the live copy

const upd = (aeType, extra) => s.handle({ type: "message_update", assistantMessageEvent: { contentIndex: 0, type: aeType, ...extra } });

// turn 1: think block streams, then ends; text block streams (still open)
s.handle({ type: "agent_start" });
s.handle({ type: "message_start" });
upd("thinking_start", {});
upd("thinking_delta", { delta: "I should look at the drawer logic. " });
upd("thinking_delta", { delta: "Then the bubble." });

let snap = s.snapshot();
console.assert(snap.state === "working", "state working");
console.assert(snap.streaming === true, "streaming true");
console.assert(snap.live.length === 1, "one live block");
console.assert(snap.live[0].k === "think" && snap.live[0].ph === "open", "open think block");
console.assert(snap.live[0].text === "I should look at the drawer logic. Then the bubble.", "think text so far");
console.assert(snap.activity === "settling in at the desk…", "activity line carried");

upd("thinking_end", { content: "I should look at the drawer logic. Then the bubble. (settled)" });
upd("text_start", {});
upd("text_delta", { delta: "Here is the first half of the answer." });

snap = s.snapshot();
console.assert(snap.live.length === 2, "think ended + say open");
console.assert(snap.live[0].ph === "end" && snap.live[0].text.includes("(settled)"), "ended think keeps final text");
console.assert(snap.live[1].k === "text" && snap.live[1].ph === "open", "say block open");
console.assert(snap.live[1].text === "Here is the first half of the answer.", "say text so far");

// the client joins mid-turn and paints from snapshot.live — keys must match the delta frames
const frames = emitted.filter((e) => e.t === "delta");
for (const f of frames) {
  const b = snap.live.find((x) => x.k === (f.k === "think" ? "think" : "text") && x.i === (f.i ?? 0) && x.g === (f.g ?? 0));
  console.assert(b, `snapshot block exists for delta frame i=${f.i} g=${f.g} k=${f.k}`);
}

// message settles: live empties, lastSay + disk trace take over
s.handle({ type: "message_end", message: { role: "assistant", timestamp: 1, content: [{ type: "text", text: "Here is the first half of the answer. And the second." }] } });
snap = s.snapshot();
console.assert(snap.live.length === 0, "live cleared at message_end");
console.assert(snap.lastSay === "Here is the first half of the answer. And the second.", "lastSay settled");

// a tool runs between messages: the activity line follows
s.handle({ type: "tool_execution_start", toolName: "read", toolCallId: "t1", args: { path: "public/app.js" } });
console.assert(s.snapshot().activity === "reading app.js", "activity follows the tool");

// a second message streams (gen bump) — new open block, old gen blocks not resurrected
s.handle({ type: "message_start" });
upd("thinking_start", {});
upd("thinking_delta", { delta: "second message thinking" });
snap = s.snapshot();
console.assert(snap.live.length === 1 && snap.live[0].g === 2, "new generation tracked");

// turn ends: everything dries (state lowered first so finishTurn's disk work is skipped here)
s.state = "idle";
s.handle({ type: "agent_settled" });
snap = s.snapshot();
console.assert(snap.live.length === 0, "turn end dries the ink");

// long-block cap: text past LIVE_INK_CAP is head-truncated, never grown further
{
  const s2 = mgr.session("ws-test2");
  s2.trace = () => {};
  s2.handle({ type: "agent_start" });
  s2.handle({ type: "message_start" });
  const upd2 = (aeType, extra) => s2.handle({ type: "message_update", assistantMessageEvent: { contentIndex: 0, type: aeType, ...extra } });
  upd2("text_start", {});
  const chunk = "x".repeat(5000);
  for (let i = 0; i < 6; i++) upd2("text_delta", { delta: chunk }); // 30000 chars
  const b = s2.snapshot().live[0];
  console.assert(b.text.length === 20000, `head cap at 20000, got ${b.text.length}`);
}

console.log("all assertions passed");
