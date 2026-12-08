/* Streaming probe — the Activity Trace inks the assistant's writing (reasoning included) as it
   happens, and the line beside the gears writes itself with a pencil.
   Drives the page's own event path (handleEvent) with the shapes server/agent.js emits, so a
   change to either side of that contract shows up here. g = the message generation the server
   stamps on each block, i = pi's contentIndex. Exits non-zero on any FAIL. */
import { startChrome, connect, sleep } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

const boot = await (await fetch(BASE + "/api/boot")).json();
const desk = boot.workspaces[0];
await startChrome(`${BASE}/?ws=${desk.id}`);
const c = await connect("8899");
await sleep(1800);

const line = () => c.js(`document.querySelector('#agentLine').textContent`);
const rows = (cls) => c.js(`[...document.querySelectorAll('#trace .te${cls ? "." + cls : ""}')].map(n => n.querySelector('.body').textContent)`);
const send = (ev) => c.js(`handleEvent(${JSON.stringify(ev)})`);
const SAY = "a sentence that is plainly long enough to watch being written";

/* ---- 0 · the pen writes the line out, then lifts --------------------------------- */
const early = await c.js(`(() => { PEN.base = ""; PEN.live = false; PEN.shown = 0; PEN.dots = 0; penPaint();
  setAgentLine(${JSON.stringify(SAY)}, { live: false });
  return document.querySelector('#agentLine').textContent; })()`);
await sleep(90);
const mid = await line();
await sleep(1300);
const full = await line();
ok("the state line arrives character by character", early.length === 0 && mid.length > 0 && mid.length < full.length, `${early.length}→${mid.length}→${full.length}`);
ok("the whole sentence lands", full === SAY, JSON.stringify(full));
ok("the pencil lifts once the line is in", (await c.js(`document.querySelector('#agentLine .pencil').classList.contains('lifted')`)) === true);
ok("a settled line leaves nothing running", (await c.js(`PEN.raf === 0 && PEN.dotTimer === 0`)) === true);

/* ---- 1 · reasoning streams into the trace ---------------------------------------- */
await c.js(`resetTrace(); S.memos = []; S.hasMemos = true; S.agentState = "working"; S.streamPhase = ""; S.activity = "reading app.js"; renderPill()`);
const THINK = "The human wants the trace to stream. Two places to touch: the drawer and the status line.";
await send({ t: "delta", k: "think", ph: "open", i: 0, g: 1 });
const opened = await c.js(`({ n: document.querySelectorAll('#trace .te.think').length, live: document.querySelectorAll('#trace .te.live').length, caret: document.querySelectorAll('#trace .te.live .caret').length, body: document.querySelector('#trace .te.think .body').textContent })`);
ok("a think block opens its row before a single character arrives", opened.n === 1 && opened.live === 1 && opened.caret === 1 && opened.body === "", JSON.stringify(opened));
for (const word of THINK.split(/(?<=\s)/)) await send({ t: "delta", k: "think", d: word, i: 0, g: 1 });
await sleep(250);
const inked = await rows("think");
ok("the reasoning arrives as it is written", inked.length === 1 && inked[0].startsWith("The human wants the trace"), JSON.stringify(inked));
ok("still one row for the block, however many deltas", (await c.js(`document.querySelectorAll('#trace .te.think').length`)) === 1);
const thinkLine = await line();
ok("the status line says Thinking while it thinks", /^Thinking\.{0,3}$/.test(thinkLine), JSON.stringify(thinkLine));

await send({ t: "delta", k: "think", ph: "end", i: 0, g: 1, e: THINK });
const closed = await c.js(`({ live: document.querySelectorAll('#trace .te.live').length, caret: document.querySelectorAll('#trace .caret').length })`);
ok("the row stops being live when the block ends", closed.live === 0 && closed.caret === 0, JSON.stringify(closed));
await send({ t: "think", text: THINK });
const afterSettle = await rows("think");
ok("message_end's copy replaces the streamed ink, no second row", afterSettle.length === 1 && afterSettle[0] === THINK, `rows=${afterSettle.length}`);
await send({ t: "think", text: "THE SAME WORDS AGAIN" });
ok("an entry with no row behind it is still written down", (await rows("think")).length === 2, JSON.stringify((await rows("think")).length));
await c.js(`resetTrace()`);

/* ---- 2 · the answer streams too, into its own row -------------------------------- */
await send({ t: "delta", k: "text", ph: "open", i: 0, g: 2 });
for (const w of ["Doing ", "it ", "now. ", "**bold** ", "markup "]) await send({ t: "delta", k: "text", d: w, i: 0, g: 2 });
await sleep(500);
const sayRows = await rows("say");
ok("the answer streams into a say row", sayRows.length === 1 && sayRows[0] === "Doing it now. **bold** markup ", JSON.stringify(sayRows));
const sayLine = await line();
ok("the status line follows the block being written", /^Writing the answer\.{0,3}$/.test(sayLine), JSON.stringify(sayLine));
ok("the reply bubble still streams", (await c.js(`document.querySelector('#bubble').textContent`)).includes("Doing it now"));
ok("a block's open/end adds no phantom characters to the bubble", !(await c.js(`document.querySelector('#bubble').textContent`)).includes("undefined"), JSON.stringify(await c.js(`document.querySelector('#bubble').textContent`)));
await send({ t: "sayEnd", text: "Doing it now. **bold** markup — settled copy." });
const say2 = await rows("say");
ok("the settled answer replaces the streamed one, no twin row", say2.length === 1 && say2[0].endsWith("settled copy."), JSON.stringify(say2));
ok("a settled row is never left with a caret or a live class", (await c.js(`document.querySelectorAll('#trace .te.live').length + document.querySelectorAll('#trace .caret').length`)) === 0, JSON.stringify(await c.js(`[...document.querySelectorAll('#trace .te')].map(n => n.className)`)));

/* ---- 3 · one line per tool call: the ✓ lands on the line that opened ------------- */
await send({ t: "activity", text: "reading app.js" });
const none = await rows("tool");
await send({ t: "tool", phase: "start", id: "call_1", name: "read", args: "public/app.js", ts: Date.now() - 1400 });
const one = await rows("tool");
ok("a tool call opens one line, left open", none.length === 0 && one.length === 1 && one[0].includes("read public/app.js") && one[0].includes("…"), JSON.stringify(one));
await send({ t: "tool", phase: "end", id: "call_1", name: "read", isError: false, preview: "/* DeskWork frontend */", ts: Date.now() });
const two = await rows("tool");
ok("the ✓ lands on that same line, with how long it took", two.length === 1 && /✓ 1\.\ds/.test(two[0]) && two[0].includes("→ /* DeskWork"), JSON.stringify(two));
await send({ t: "tool", phase: "start", id: "call_1", name: "read", args: "public/app.js", ts: Date.now() });
ok("an open seen twice does not re-open the line", (await rows("tool")).length === 1);
await sleep(450);
ok("the status line returns to the tool it is doing", (await line()).startsWith("reading app.js"), JSON.stringify(await line()));

/* ---- 4 · the next message's blocks each get their own row ----------------------- */
await send({ t: "delta", k: "think", ph: "open", i: 0, g: 3 });
await sleep(300);
ok("thinking again after a tool says so again", /^Thinking\.{0,3}$/.test(await line()), JSON.stringify(await line()));
await send({ t: "delta", k: "think", d: "first block, this message", i: 0, g: 3 });
await send({ t: "delta", k: "think", d: "second block of reasoning", i: 1, g: 3 });
const thinkRows = await rows("think");
ok("pi restarts contentIndex per message: each block is its own row", thinkRows.length === 2 && thinkRows[0] === "first block, this message" && thinkRows[1] === "second block of reasoning", JSON.stringify(thinkRows.map((t) => t.slice(0, 22))));

/* ---- 5 · following the ink is optional, not compulsory -------------------------- */
await c.js(`(() => { for (let i = 0; i < 160; i++) addTrace({ t: "status", ts: Date.now(), text: "filler " + i }); document.querySelector('#drawer').classList.remove('hidden'); document.querySelector('#trace').scrollTop = 0; })()`);
for (let i = 0; i < 40; i++) await send({ t: "delta", k: "think", d: `chunk ${i} `, i: 2, g: 3 });
await sleep(150);
ok("scrolling up to read is never yanked back to the ink", (await c.js(`document.querySelector('#trace').scrollTop`)) === 0);
await c.js(`(() => { const h = document.querySelector('#trace'); h.scrollTop = h.scrollHeight; })()`);
for (let i = 0; i < 25; i++) await send({ t: "delta", k: "think", d: `more ${i} `, i: 2, g: 3 });
await sleep(150);
ok("at the bottom of it, the view follows the ink", await c.js(`(() => { const h = document.querySelector('#trace'); return h.scrollHeight - h.scrollTop - h.clientHeight < 4; })()`));
const streamed = (await rows("think")).find((t) => t.includes("chunk 0"));
ok("all of it arrived in that one row", !!streamed && streamed.trim().endsWith("more 24") && streamed.includes("chunk 39"), JSON.stringify(streamed?.slice(-40)));
await c.js(`document.querySelector('#drawer').classList.add('hidden')`);

/* ---- 6 · the turn settles: nothing left open, the pencil gone ------------------- */
await send({ t: "agent", state: "idle" });
await send({ t: "activity", text: "stepped back from the desk" });
await sleep(1200);
const end = await c.js(`({ live: document.querySelectorAll('#trace .te.live').length, caret: document.querySelectorAll('#trace .caret').length, lifted: document.querySelector('#agentLine .pencil').classList.contains('lifted'), text: document.querySelector('#agentLine').textContent })`);
ok("nothing is left mid-row when the turn settles", end.live === 0 && end.caret === 0, JSON.stringify(end));
ok("the pencil goes once the settled line is in", end.lifted === true && end.text === "stepped back from the desk", JSON.stringify(end));

/* ---- 7 · re-asserting the same sentence never restarts the writing -------------- */
const p1 = await c.js(`S.agentState = "working"; S.activity = "watching this one carefully"; S.streamPhase = ""; renderPill();
  ({ t: document.querySelector('#agentLine').textContent, shown: PEN.shown })`);
await sleep(60);
await c.js(`renderPill(); renderPill(); renderPill()`); // the pill repaints on every sort of event
const p2 = await c.js(`({ t: document.querySelector('#agentLine').textContent, shown: PEN.shown })`);
await sleep(700);
const p3 = await line();
ok("a pill repaint never restarts the sentence", p1.shown < 27 && p2.shown >= p1.shown && /^watching this one carefully\.{0,3}$/.test(p3), `${p1.shown}→${p2.shown} "${p1.t}" "${p2.t}" "${p3}"`);
ok("a live state keeps the pencil on the paper", (await c.js(`!document.querySelector('#agentLine .pencil').classList.contains('lifted')`)) === true);
ok("a live state keeps the pencil working", (await c.js(`PEN.live === true && (PEN.dotTimer > 0 || PEN.raf > 0)`)) === true, JSON.stringify(await c.js(`[PEN.dots, PEN.dotTimer, PEN.raf]`)));

/* ---- 8 · a desk switch leaves no ink, no rows, no timers ------------------------ */
const gone = await c.js(`(() => { clearDeskViews(); return { rows: document.querySelectorAll('#trace .te').length, live: liveRows.size, tools: toolRows.size }; })()`);
ok("leaving the desk empties the drawer and forgets every open row", gone.rows === 0 && gone.live === 0 && gone.tools === 0, JSON.stringify(gone));

/* ---- 9 · reduced motion: the words arrive at once, no pencil -------------------- */
await c.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await sleep(80);
const rm = await c.js(`({ matches: matchMedia('(prefers-reduced-motion: reduce)').matches,
  text: document.querySelector('#agentLine').textContent,
  pencil: getComputedStyle(document.querySelector('#agentLine .pencil')).display,
  live: PEN.live, timer: PEN.dotTimer, raf: PEN.raf })`);
ok("reduced motion is emulated", rm.matches === true);
ok("reduced motion: the line says itself at once, no pencil, no cycle", rm.text === "watching this one carefully…" && rm.pencil === "none" && rm.live === false && rm.timer === 0 && rm.raf === 0, JSON.stringify(rm));
await c.send("Emulation.setEmulatedMedia", { features: [] });

/* ---- 10 · the reply is the human's to read, and the desk switch does not take it --
   A finished answer used to vanish on the way back to a desk, leaving only the memo's line. The
   words live in the server's snapshot now (lastSay, tested in reply-bubble-unit.mjs); here is the
   browser's half: a full state carrying them paints the bubble back, and only an empty lastSay
   hides it — which is exactly what a new turn serves. */
const REPLY = "read this before the memo";
const servedState = (lastSay) => c.js(`(async () => {
  const real = await (await fetch("/api/state?ws=" + encodeURIComponent(S.wsId))).json();
  real.agent.lastSay = ${JSON.stringify(lastSay)};
  real.agent.state = "idle";   // a finished turn is idle, never mid-stream
  real.agent.streaming = false;
  const orig = window.api;
  window.api = async (p, m, b, o) => p.split("?")[0] === "/api/state" ? real : orig(p, m, b, o);
  clearDeskViews();                       // the switch away: drawer, papers and bubble all wiped
  await loadState();                      // …and back, painted from this desk's own state
  window.api = orig;
  return { hidden: document.querySelector("#bubble").classList.contains("hidden"), text: document.querySelector("#bubble").textContent };
})()`);
const cameBack = await servedState(REPLY);
ok("the reply bubble comes back when the desk does", !cameBack.hidden && cameBack.text.includes(REPLY), JSON.stringify(cameBack));
const newTurn = await servedState("");
ok("a new turn is the only thing that takes the reply away", newTurn.hidden === true && newTurn.text === "", JSON.stringify(newTurn));

const bad = c.logs.filter((l) => l.startsWith("EXCEPTION"));
ok("no exceptions on the page", bad.length === 0, bad.slice(0, 2).join(" | "));
console.log(fails ? `\n${fails} FAILED` : "\nall streaming contracts hold");
process.exit(fails ? 1 : 0);
