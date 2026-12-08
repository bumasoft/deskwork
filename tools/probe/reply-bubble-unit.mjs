/* reply-bubble-unit.mjs — the reply a turn ended with, and how long it lives.

   The human's complaint: a finished answer vanished from the bubble, leaving only "The assistant left
   a memo on top of the pile." — and it did not always happen. The cause was the browser: a desk switch
   wiped the bubble, and coming back found only the memo's line. The contract now is a sentence of the
   server's state, so it is tested here directly:

     node tools/probe/reply-bubble-unit.mjs        # exit 0 when every verdict passed

   snapshots are the whole surface the browser reads for this; nothing is reconstructed from the trace.
   No rig, no Chrome, no server — run it straight from the repo. */
import { AgentManager } from "../../server/agent.js";

let pass = 0;
let fail = 0;
const verdict = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  ok    ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`); }
};

/* Enough of a store for a session to be seated and a turn to begin: snapshot() itself never touches
   disk, and startTurn only counts the turn and talks to the ledger, both of which are stubbed. */
const store = { wsDir: () => {}, saveTurnCounter: () => Promise.resolve() };
const mgr = new AgentManager(store, () => {});
mgr.touchAttention = async () => {};

/* a desk nobody has seated */
const empty = mgr.snapshot("desk-a");
verdict("an unseated desk serves an empty reply", empty.state === "off" && empty.lastSay === "", JSON.stringify(empty));

/* a seated assistant that has said nothing yet */
const s = mgr.session("desk-a");
s.trace = () => {};
verdict("a seated assistant starts with no reply", mgr.snapshot("desk-a").lastSay === "");

/* the turn ends: the reply is what the bubble will show again after a switch */
s.lastSay = "here is the answer you have not had time to read";
verdict("the reply the turn ended with rides in the snapshot", mgr.snapshot("desk-a").lastSay === "here is the answer you have not had time to read");

/* and it belongs to its desk alone */
verdict("another desk never inherits the reply", mgr.snapshot("desk-b").lastSay === "");

/* the next turn is the one thing that takes it away */
s.startTurn();
verdict("the next turn clears the reply", mgr.snapshot("desk-a").lastSay === "", JSON.stringify(mgr.snapshot("desk-a").lastSay));

console.log(`\n${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);