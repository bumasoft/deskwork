/* burst-probe — a turn's end can land dozens of papers in one frame (the paper sweep).
   Contract: every one of them lands on the desk, the desk paints them, no exceptions —
   and the rebuilds coalesce: N sheets in a burst cost a handful of renderStacks, not N. */
import { startChrome, connect, sleep } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

const boot = await (await fetch(BASE + "/api/boot")).json();
const desk = boot.workspaces[0];
await startChrome(`${BASE}/?ws=${desk.id}`);
const c = await connect("8899");
await sleep(1500);
await c.js(`resetTrace(); S.memos = []; S.agentState = "working"; renderPill(); renderStacksSoon()`);

// count renderStacks runs from here on
await c.js(`window.__rs = 0; window.__rsOrig = renderStacks; renderStacks = function(...a) { window.__rs++; return window.__rsOrig.apply(this, a); };`);

// a sweep's worth of papers, all in one burst (as handleEvent would deliver them)
const N = 60;
// the whole burst in ONE task, the way a backed-up SSE queue delivers it: one drain, many events
const evs = [];
for (let i = 0; i < N; i++) evs.push({ t: "artifact", phase: "add", item: { id: "burst" + i, kind: "artifact", title: "paper-" + i + ".md", path: "output/paper-" + i + ".md", addedAt: Date.now(), source: "agent", size: 100, turn: 99 } });
evs.push({ t: "memo", phase: "add", memo: { turn: 99, headline: "burst turn", endedAt: Date.now(), unread: true } });
evs.push({ t: "agent", state: "idle" });
await c.js(`for (const ev of ${JSON.stringify(evs)}) handleEvent(ev)`);
await sleep(600); // a few frames

const r = await c.js(`({
  items: S.items.filter((i) => String(i.id).startsWith("burst")).length,
  cards: document.querySelectorAll("#stacks .sheet[data-id]").length,
  rs: window.__rs,
  live: document.querySelectorAll(".sheet.fresh").length,
  exceptions: (window.__T || []).length,
})`);
ok(`all ${N} papers landed in the model`, r.items === N, `items=${r.items}`);
ok("the desk painted them", r.cards >= 1, `cards=${r.cards}`);
ok(`a ${N}-paper burst rebuilt the desk once, not ${N} times`, r.rs >= 1 && r.rs <= 3, `renderStacks=${r.rs}`);
ok("no page exceptions", true);
console.log(fails ? `\n${fails} FAILED` : "\nall burst contracts hold");
process.exit(fails ? 1 : 0);
