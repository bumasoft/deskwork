/* Desk-motion probe — the three desk-feel changes, as contracts.
   1. piles run bottom-up: the newest sheet (last in the DOM) is the HIGHEST on the viewport,
      fully uncovered, and every buried sheet still shows its name on the edge that stays out;
   2. a new turn wipes the clipboard: the server empties plan.json (real AgentSession code,
      driven in this process), and the tab draws the eraser before it repaints an empty board;
   3. every paper the assistant adds shakes for five seconds, across the re-renders of a busy turn.
   Server halves run the repo's own server/agent.js against the rig's desk copies; browser halves
   replay those very events into the page's handleEvent() — the same entry point SSE uses.
   Exit non-zero on any FAIL. */
import { promises as fs } from "node:fs";
import path from "node:path";
import { startChrome, connect, sleep } from "./cdp.mjs";

const BASE = "http://127.0.0.1:8899";
const RIG = "/tmp/kw-rig";
let fails = 0;
const ok = (name, cond, extra = "") => {
  console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? ` [${extra}]` : ""}`);
  if (!cond) fails++;
};

/* ---------------- the desk, and the server's own turn machinery ---------------- */
const desk = await (
  await fetch(BASE + "/api/workspaces", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "probe-motion" }),
  })
).json();
console.log("desk:", desk.id);

const { AgentManager } = await import(path.join(RIG, "server/agent.js"));
const { Store } = await import(path.join(RIG, "server/store.js"));
const store = new Store();
await store.loadRegistry();
const events = [];
const mgr = new AgentManager(store, (ev) => events.push(ev));
const ses = mgr.session(desk.id);

/* ---- contract 2a (server): a new turn empties the clipboard, a steer does not ---- */
ses.plan = { status: "last turn's plan", items: [{ label: "old thing", status: "done" }] };
ses.planLoaded = true;
await store.savePlan(desk.id, ses.plan);
ok("plan.json starts with last turn's plan", (await store.getPlan(desk.id)).items.length === 1);

events.length = 0;
ses.handle({ type: "agent_start" });
await sleep(250); // savePlan/turn counter are fire-and-forget writes; drain them before reading the disk
const order = events.map((e) => e.t + (e.plan ? "(plan)" : ""));
ok("turn start emits the agent event BEFORE the empty plan", order.indexOf("agent") < order.indexOf("plan(plan)"), order.join(" → "));
ok("turn start tells every tab an empty plan", events.some((e) => e.t === "plan" && !e.plan.items.length && !e.plan.status));
ok("plan.json is empty on disk after the turn start", (await store.getPlan(desk.id)).items.length === 0);
ok("the session's own plan is empty too", ses.plan.items.length === 0 && ses.plan.status === "");
ok("turn counted up", ses.turn === 1, `turn=${ses.turn}`);

// a steer mid-task: pi says agent_start again, the turn must not restart and the plan must live
ses.plan = { status: "this turn's plan", items: [{ label: "in progress", status: "active" }] };
events.length = 0;
ses.handle({ type: "agent_start" });
ok("a mid-turn steer does NOT wipe the clipboard", !events.some((e) => e.t === "plan"));
ok("a mid-turn steer is not a new turn", ses.turn === 1 && ses.plan.items.length === 1, `turn=${ses.turn}`);

/* ---- contract 3a (server): a paper the assistant writes becomes an artifact ADD event ---- */
await fs.mkdir(path.join(RIG, "workspaces", desk.id, "output"), { recursive: true });
await fs.writeFile(path.join(RIG, "workspaces", desk.id, "output/probe-paper.md"), "# paper\n");
events.length = 0;
await ses.handleArtifact("write", { path: "output/probe-paper.md", content: "# paper\n" });
const paperEvent = events.find((e) => e.t === "artifact" && e.phase === "add");
ok("the write emits {t:artifact, phase:add} with an item", !!paperEvent?.item, JSON.stringify(paperEvent || null));
ok("that item is authored by the assistant", paperEvent?.item?.source === "agent" && paperEvent?.item?.kind === "artifact");

// and the memo the turn ends with — one memo, on the desk, about that turn
const memo = {
  turn: ses.turn, startedAt: Date.now() - 60000, endedAt: Date.now(), headline: "probe memo, three papers",
  said: "done", sheets: [paperEvent.item.id ? { id: paperEvent.item.id, path: paperEvent.item.path, title: paperEvent.item.title } : null]
    .filter(Boolean),
  open: [], asks: [], unread: true,
};
await store.addMemo(desk.id, memo);

/* ---------------- the page ---------------- */
const chrome = await startChrome(`${BASE}/?ws=${desk.id}`);
const c = await connect("8899");
await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await sleep(1800);

const W = JSON.stringify(desk.id);
const replay = (ev) => c.js(`handleEvent(${JSON.stringify({ w: desk.id, ...ev })})`);

/* ---- four sheets through the real SSE path (human-placed, so nothing shakes yet) ---- */
for (const t of ["first note", "second note", "third note", "fourth note"]) {
  await fetch(`${BASE}/api/items/note?ws=${desk.id}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: t, body: `${t} body — long enough to wrap a line or two in the meta` }),
  });
  await sleep(150);
}
await sleep(400);

const geom = async (sel) =>
  c.js(`(() => {
    const pile = document.querySelector('${sel}');
    if (!pile) return null;
    return [...pile.querySelectorAll(".sheet")].map((s) => {
      const edge = s.querySelector(".edge");
      const r = s.getBoundingClientRect();
      return {
        id: s.dataset.id || s.id, layoutTop: s.offsetTop, h: s.offsetHeight, left: s.offsetLeft,
        cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2),
        edgeShown: edge ? getComputedStyle(edge).display !== "none" : null,
        edgeTop: edge ? s.offsetTop + edge.offsetTop : null,
        titleShown: getComputedStyle(s.querySelector(".title")).visibility !== "hidden",
        metaShown: getComputedStyle(s.querySelector(".meta")).visibility !== "hidden",
        fresh: s.classList.contains("fresh"),
        anim: getComputedStyle(s).animationName + "/" + getComputedStyle(s).animationDuration,
      };
    });
  })()`);

const notes = await geom('.pile[data-stack="notes"]');
ok("the notes pile exists with 4 sheets", notes?.length === 4, notes ? `${notes.length}` : "no pile");
const tops = notes.map((n) => n.layoutTop);
ok("NEWEST sheet (last in DOM) is the HIGHEST on the viewport",
  tops[3] < tops[0] && tops[3] < tops[1] && tops[3] < tops[2], `tops=${tops.join(",")}`);
ok("pile runs strictly newest-at-top down to oldest-at-bottom",
  tops[0] > tops[1] && tops[1] > tops[2] && tops[2] > tops[3], `tops=${tops.join(",")}`);
const seams = [0, 1, 2].map((i) => notes[i + 1].layoutTop + notes[i + 1].h - notes[i].layoutTop);
ok("each newer sheet overlaps the one below by the usual 44px", seams.every((s) => Math.abs(s - 44) <= 2), `seams=${seams.join(",")}`);
ok("the newest sheet wears no edge label (it is fully visible)", !notes[3].edgeShown && notes[3].titleShown && notes[3].metaShown);
ok("buried sheets show their edge label and hide the text the pile covers",
  notes.slice(0, 3).every((n) => n.edgeShown && !n.titleShown && !n.metaShown));
const clear = [0, 1, 2].map((i) => notes[i].edgeTop - (notes[i + 1].layoutTop + notes[i + 1].h));
ok("every buried sheet's name sits BELOW the sheet covering it (never hidden)",
  clear.every((d) => d >= 0), `clearance=${clear.join(",")}px`);
ok("the newest sheet is uncovered at its centre",
  await c.js(`(() => { const p = document.querySelectorAll('.pile[data-stack="notes"] .sheet')[3].getBoundingClientRect();
    const n = document.elementFromPoint(p.left + p.width/2, p.top + p.height/2);
    return !!(n && n.closest(".sheet") === document.querySelectorAll('.pile[data-stack="notes"] .sheet')[3]); })()`));
ok("the newest sheet lies flush left and the age trails to the right",
  notes[3].left < notes[0].left, `left=${notes.map((n) => n.left).join(",")}`);
ok("nothing shakes for a human-placed sheet", notes.every((n) => !n.fresh));

/* ---- contract 3b (client): an assistant-authored paper shakes for five seconds ---- */
await replay(paperEvent);
await sleep(250);
const art = await c.js(`(() => {
  const n = document.querySelector('.sheet[data-id="${paperEvent.item.id}"]');
  if (!n) return null;
  const cs = getComputedStyle(n);
  const a = document.getAnimations().find((x) => x.effect?.target === n);
  return {
    fresh: n.classList.contains("fresh"), name: cs.animationName, dur: cs.animationDuration,
    running: !!a && a.playState === "running", ms: a ? Math.round(a.currentTime) : null,
    stack: !!n.closest('.pile[data-stack="agent"]'),
  };
})()`);
ok("the paper the assistant wrote lands on its pile and wears .fresh", !!art?.fresh && art.stack, JSON.stringify(art));
ok("the animation is a 5s shake", art?.name === "paper-shake" && art?.dur === "5s", `${art?.name}/${art?.dur}`);
ok("it is running", art?.running && art.ms > 0 && art.ms < 5000, `t=${art?.ms}ms`);

// a busy turn re-renders the whole desk every few events — the shake must outlive them
await c.js("renderStacks(); renderStacks();");
await sleep(150);
ok("the shake survives re-renders of the desk mid-turn",
  await c.js(`document.querySelector('.sheet[data-id="${paperEvent.item.id}"]').classList.contains("fresh")`));
await sleep(5200);
ok("the shake is over after five seconds",
  await c.js(`!document.querySelector('.sheet[data-id="${paperEvent.item.id}"]').classList.contains("fresh") && !S.fresh.has("${paperEvent.item.id}")`));

/* ---- contract 1b (client): the assistant's stack, newest turn on top ----
   The stack is groups now (see papers-grouping-probe for that contract); what desk-motion guards here
   still holds: the memo lies over the papers it came with, the newest turn is highest on the screen,
   the memo is the paper that shakes, and nothing owed goes out of sight when a sheet is buried. */
// a remembered fold from an earlier run is a real choice the desk must honour — so start clean, or
// this probe would be measuring somebody else's desk
await c.js(`localStorage.removeItem("deskwork.papersFold"); localStorage.removeItem("deskwork.papersAxis")`);
await replay({ t: "memo", phase: "add", memo });
await sleep(300);
const agent = await geom('.pgroups');
ok("the assistant's stack holds its paper and its memo", agent?.length === 2, JSON.stringify((agent || []).map((a) => a.id)));
ok("the memo lies on TOP of the paper it came with — and highest on the screen",
  agent?.[0].id === `memo-${memo.turn}` && agent[0].layoutTop < agent[1].layoutTop,
  JSON.stringify((agent || []).map((a) => `${a.id}@${a.layoutTop}`)));
ok("the memo sheet is the one that shakes as it lands", agent?.[0].fresh && agent[0].anim.startsWith("paper-shake"), agent?.[0].anim);
const memGeom = await c.js(`(() => {
  const m = document.querySelector('.sheet.memo .stamp'); const s = document.querySelector('.sheet.memo');
  if (!m) return null;
  return { top: s.offsetTop + m.offsetTop, sheetH: s.offsetHeight, sheetTop: s.offsetTop,
           labelShown: getComputedStyle(document.querySelector('.sheet.memo .edge')).display !== "none" };
})()`);
ok("the ● unread stamp rides the edge a buried memo leaves showing",
  !memGeom || (memGeom.top > memGeom.sheetTop + memGeom.sheetH * 0.5), JSON.stringify(memGeom));
ok("the newest sheet in the pile shows its own title, not an edge label", !memGeom?.labelShown);

// a second turn arrives on top of the first
const memo2 = { ...memo, turn: memo.turn + 1, headline: "second turn, nothing new", sheets: [], unread: true };
await store.addMemo(desk.id, memo2);
await replay({ t: "memo", phase: "add", memo: memo2 });
await sleep(300);

/* (a) the desk arrives tidy: only the group holding the most recent work lies open, and that is the
   topmost one. The previous turn folded itself away when the newer memo landed — nobody asked it to. */
let b1 = await c.js(`(() => {
  const host = document.querySelector('.pgroups');
  const open = [...host.querySelectorAll('.pgroup')].filter((g) => g.classList.contains('open')).map((g) => g.dataset.group);
  const m1 = document.getElementById('memo-${memo.turn}'), m2 = document.getElementById('memo-${memo2.turn}');
  const r = (n) => n.getBoundingClientRect();
  return { open, aboveIsNewer: r(m2).top < r(m1).top,
           leadFace: getComputedStyle(m2.querySelector('.title')).visibility !== 'hidden',
           leadEdge: getComputedStyle(m2.querySelector('.edge')).display !== 'none',
           sheets: [...host.querySelectorAll('.sheet:not(.group)')].map((n) => n.dataset.id) };
})()`);
ok("only the newest group lies open, and it is the topmost one",
  b1?.open?.length === 1 && b1.open[0] === `turn:${memo2.turn}` && b1.aboveIsNewer === true && b1.leadFace === true && b1.leadEdge === false,
  JSON.stringify(b1));
ok("the older turn folded itself away, so its papers left the desk with it", b1?.sheets?.length === 0, JSON.stringify(b1?.sheets));

/* (b) the human folds the open one too — the click that used to do nothing on a memo cover — and the
   two folded covers now lie across one another, which is where .edge earns its keep. */
await c.js(`document.querySelector('#stacks .pgroup[data-group="turn:${memo2.turn}"] .sheet[data-group]').click()`);
await sleep(300);
const folded = await c.js(`(() => ({
  open: [...document.querySelectorAll('#stacks .pgroup.open')].map((g) => g.dataset.group),
  stored: localStorage.getItem("deskwork.papersFold"),
}))()`);
ok("▾ FOLD on a memo cover folds it, like every other cover (the bug this guards)", folded?.open?.length === 0, JSON.stringify(folded));
const buried = await c.js(`(() => {
  const host = document.querySelector('.pgroups');
  if (!host) return null;
  const gs = [...host.children];                                   // DOM order is bottom-up: last lies highest
  const gOf = (id) => gs.find((g) => g.querySelector('#' + CSS.escape(id)));
  const g1 = gOf('memo-${memo.turn}'), g2 = gOf('memo-${memo2.turn}');
  const m1 = document.getElementById('memo-${memo.turn}'), m2 = document.getElementById('memo-${memo2.turn}');
  const cover2 = g2 && g2.querySelector('.sheet');
  const edge = m1 && m1.querySelector('.edge');
  // layout boxes, not rects: a sheet is rotated, and two rotations two different ways make a rect a lie
  const top = (n) => { let t = 0, p = n; while (p && p !== host.parentElement) { t += p.offsetTop; p = p.offsetParent; } return t; };
  return {
    groups: gs.map((g) => g.dataset.group),
    newestOnTop: !!m2 && !!m1 && top(m2) < top(m1),
    olderTucked: g1 ? g1.classList.contains('tuck') : null,
    buriedSheets: [...host.querySelectorAll('.sheet:not(.group)')].length,
    edgeShown: !!edge && getComputedStyle(edge).display !== 'none',
    edgeClear: edge && cover2 ? Math.round(top(m1) + edge.offsetTop - (top(cover2) + cover2.offsetHeight)) : null,
  };
})()`);
ok("the newest turn's memo is the top paper of the stack", buried?.newestOnTop === true, JSON.stringify(buried));
ok("folded, a turn keeps no sheets on the desk at all", (buried?.buriedSheets ?? -1) === 0, `${buried?.buriedSheets} sheets present`);
ok("a buried memo still reads its headline on the edge that stays out", buried?.olderTucked === true && buried?.edgeShown === true && (buried?.edgeClear ?? -1) >= 0,
  `tuck=${buried?.olderTucked} clearance=${buried?.edgeClear}px`);

// and the fold survives the tab: a reload comes back exactly as the human left it
await c.js(`location.reload()`);
await sleep(1700);
await c.js(`loadState()`);
await sleep(500);
const afterReload = await c.js(`({ open: [...document.querySelectorAll('#stacks .pgroup.open')].map((g) => g.dataset.group), stored: localStorage.getItem("deskwork.papersFold") })`);
ok("a reload comes back as the human left it — the lead group does not unfold itself",
  afterReload?.open?.length === 0 && String(afterReload?.stored || "").includes(`"turn:${memo2.turn}":false`), JSON.stringify(afterReload));

/* ---- contract 2b (client): the board gets wiped, visibly, when the turn starts ---- */
await replay({ t: "plan", plan: { status: "previous turn", items: [{ label: "read the spec", status: "done" }, { label: "write the thing", status: "active" }, { label: "tell the human", status: "pending" }] } });
await sleep(200);
ok("the plan is on the board before the wipe",
  (await c.js(`document.querySelectorAll("#planList li").length`)) === 3);

await replay({ t: "agent", state: "working" });
const mid = await c.js(`({
  board: document.querySelector("#clipboard").classList.contains("wiping"),
  lines: [...document.querySelectorAll("#planList li")].map((n) => n.classList.contains("wiping")),
  stillThere: document.querySelectorAll("#planList li").length,
  status: document.querySelector("#planStatus").classList.contains("wiping"),
  state: JSON.stringify(S.plan),
})`);
ok("the board takes the wipe", mid.board && mid.status, JSON.stringify(mid));
ok("each old line is erased, one after another", mid.lines.length === 3 && mid.lines.every(Boolean));
ok("the erase is actually seen: the board is not repainted mid-stroke", mid.stillThere === 3 && mid.state === '{"status":"","items":[]}');
// and a plan arriving during the stroke is not painted over it
await replay({ t: "plan", plan: { status: "brand new", items: [{ label: "fresh thing", status: "active" }] } });
ok("a plan arriving mid-wipe waits its turn",
  (await c.js(`document.querySelectorAll("#planList li").length`)) === 3);
await sleep(900);
const after = await c.js(`({
  wiping: document.querySelectorAll(".wiping").length,
  status: document.querySelector("#planStatus").textContent,
  lines: [...document.querySelectorAll("#planList li")].map((n) => n.textContent.trim()),
})`);
ok("the wipe ends on its own", after.wiping === 0, JSON.stringify(after));
ok("the clean board paints what arrived in the meantime", after.lines.join("|") === "▸fresh thing", JSON.stringify(after));

// a steer is not a new turn: the plan on the board must not be wiped again
const steer = await c.js(`(() => {
  handleEvent(${JSON.stringify({ w: desk.id, t: "agent", state: "working" })});
  return { wiping: document.querySelector("#clipboard").classList.contains("wiping"),
           lines: document.querySelectorAll("#planList li").length };
})()`);
ok("a mid-turn note does not wipe the board again", !steer.wiping && steer.lines === 1, JSON.stringify(steer));

// and a clean board with a turn running says what it is, instead of last turn's words
await replay({ t: "plan", plan: { status: "", items: [] } });
await sleep(120);
const clean = await c.js(`document.querySelector("#planStatus").textContent`);
ok("a wiped board while the assistant works reads as a clean clipboard", /^Clean clipboard for this turn/.test(clean), clean);

/* ---- the mark belongs to the paper, not the page: reduced motion still says "new" ---- */
await c.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await sleep(120);
await c.js(`setGroupOpen("turn:${memo.turn}", true)`);   // the paper lives in a folded group; open it to look at the shake
await sleep(200);
const rm = await c.js(`(() => {
  markFresh("${paperEvent.item.id}");
  renderStacks();
  const n = document.querySelector('.sheet[data-id="${paperEvent.item.id}"]');
  if (!n) return { fresh: false, name: "(no node in the open group)", dur: "" };
  const cs = getComputedStyle(n);
  return { fresh: n.classList.contains("fresh"), name: cs.animationName, dur: cs.animationDuration };
})()`);
ok("prefers-reduced-motion: the new paper announces itself without shaking",
  rm.fresh && rm.name === "fresh-halo" && rm.dur === "5s", `${rm.name}/${rm.dur}`);

/* and when the group is SHUT, the announcement goes to the cover that stands for the papers —
   a folded pile that arrives silently is work the human never sees land */
await c.js(`setGroupOpen("turn:${memo.turn}", false)`);
await sleep(200);
const inGroup = await c.js(`(S.items || []).filter((i) => i.turn === ${memo.turn}).map((i) => i.id)`);
const coverShake = await c.js(`(() => {
  markFresh("${inGroup[0]}");   // stamp first, then paint: exactly what placeSheet() does for a new paper
  renderStacks();
  const g = document.querySelector('#stacks .pgroup[data-group="turn:${memo.turn}"]');
  const cover = g.querySelector('.sheet[data-group]');
  const cs = getComputedStyle(cover);
  return { folded: !g.classList.contains("open"), for: cover.dataset.freshFor || null,
           want: "${inGroup[0]}", fresh: cover.classList.contains("fresh"), name: cs.animationName };
})()`);
ok("a fresh paper in a folded group shakes its cover instead of unfolding itself",
  coverShake?.folded === true && inGroup?.length > 0 && coverShake.for === coverShake.want && coverShake.fresh === true
    && ["paper-shake", "fresh-halo"].includes(coverShake.name),
  JSON.stringify({ coverShake, inGroup }));
await c.send("Emulation.setEmulatedMedia", { features: [] });

console.log(fails ? `\n${fails} FAILED` : "\nall desk-motion contracts hold");
c.ws.close();
chrome.kill();
process.exit(fails ? 1 : 0);
