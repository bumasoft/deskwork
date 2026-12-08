/* Streaming probe, live — the same claim end to end with the real assistant seated: the tab's
   Activity Trace fills in while it is still writing, and the line beside the names the state
   it is in. Runs a real `pi` child process against a THROWAWAY desk the rig creates and throws
   away (no items, no folder links: there is nothing here for the assistant to reach), so the
   only thing this probe can cost is the few hundred tokens its one-sentence answer needs.

   ./kick.sh stream-live-probe.mjs          # set LIVE_TIMEOUT_MS=… to widen the window
*/
import { startChrome, connect, sleep } from "./cdp.mjs";
import { mkdir, writeFile } from "node:fs/promises";
const BASE = "http://127.0.0.1:8899";
const BUDGET = Number(process.env.LIVE_TIMEOUT_MS || 75000);
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };
const post = async (p, body) => {
  const r = await fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  return r.json().catch(() => null);
};

const ws = await post("/api/workspaces", { name: "stream-live-probe" });
if (!ws?.id) { console.log("VERDICT FAIL — the rig could not create a throwaway desk"); process.exit(1); }
await startChrome(`${BASE}/?ws=${ws.id}`);
const c = await connect("8899");
await sleep(1500);

await post(`/api/agent/summon?ws=${ws.id}`, {
  instructions: "This is a test of the tab, not of the desk. Think about it for a moment, then answer in one short sentence: which is heavier, a kilogram of feathers or a kilogram of steel? Do not read, write, or run anything, and do not use any tool.",
});

const seen = { working: false, liveRows: 0, grewTo: 0, states: new Set(), lineMax: 0, samples: [] };
/* ./kick.sh stream-live-probe.mjs --shots — one frame of the line being written mid-turn, one
   after it settles: the pencil riding the ink, then gone. Written to /tmp/kw-rig/shots. */
const shots = process.argv.includes("--shots");
const shot = async (name, { tidy = false } = {}) => {
  if (!shots) return;
  if (tidy) {
    // the frames are for eyeballing the pen: a wide viewport, the note box folded away, no toasts
    await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await c.js(`(() => { setPadFold(true); document.querySelector('#toaster').innerHTML = ''; })()`);
    await sleep(200);
  }
  const b = await c.send("Page.captureScreenshot", { format: "png" });
  const dir = "/tmp/kw-rig/shots";
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/${name}.png`, Buffer.from(b.data, "base64"));
};
let settled = false;
const t0 = Date.now();
while (Date.now() - t0 < BUDGET && !settled) {
  const s = await c.js(`({
    state: S.agentState,
    line: document.querySelector('#agentLine').textContent,
    base: PEN.base, phase: S.streamPhase,
    live: [...document.querySelectorAll('#trace .te.live .body')].map(n => n.textContent.length),
    rows: document.querySelectorAll('#trace .te').length,
    kinds: [...document.querySelectorAll('#trace .te')].map(n => n.className.replace(' te', '').replace(' live', '')),
  })`);
  if (shots && !seen.shotLine && s.base && s.line !== s.base) {
    seen.shotLine = true; // the pen caught mid-sentence, the agent corner in the clear
    await shot("line-being-written", { tidy: true });
  }
  if (s.live.length && !seen.shotTrace) {
    seen.shotTrace = true;
    if (shots) { await shot("trace-streaming", { tidy: true }); await c.js(`document.querySelector('#drawer').classList.remove('hidden')`); await sleep(150); await shot("trace-streaming-open", { tidy: false }); }
  }
  if (s.state === "working") seen.working = true;
  if (s.live.length) { seen.liveRows++; seen.grewTo = Math.max(seen.grewTo, ...s.live); }
  if (s.state === "working" || s.line) seen.states.add(s.line.replace(/\.+$/, ""));
  if (s.base) seen.bases = (seen.bases || new Set()).add(s.base);
  if (s.phase) seen.phases = (seen.phases || new Set()).add(s.phase);
  seen.lineMax = Math.max(seen.lineMax, s.line.length);
  seen.samples.push({ t: Date.now() - t0, state: s.state, line: s.line, live: s.live, rows: s.rows });
  if (settled === false && seen.working && s.state === "idle") {
    seen.tail = (seen.tail || 0) + 1;
    if (seen.tail > 3) settled = true;
  }
  await sleep(250);
}
await post(`/api/agent/stop?ws=${ws.id}`); // send them away; the throwaway desk keeps nothing
// the pen gets to finish its sentence before the verdicts are read off it
await c.js(`(async () => { for (let i = 0; i < 120; i++) { if (PEN.shown >= penTarget().length && !PEN.live) break; await new Promise((r) => setTimeout(r, 50)); } return PEN.base; })()`);
await sleep(400);
await shot("settled-pencil-gone", { tidy: true });

// the line is caught mid-writing half the time, which is the whole point: a prefix counts
const writingThat = (s) => ["Thinking", "Writing the answer"].some((w) => new RegExp(`^${w}`, "i").test(s) || (s.length >= 5 && w.startsWith(s)));

const trace = await c.js(`[...document.querySelectorAll('#trace .te')].map(n => n.className + " | " + n.querySelector('.body').textContent.slice(0, 60))`);
const end = await c.js(`({ live: document.querySelectorAll('#trace .te.live').length, caret: document.querySelectorAll('#trace .caret').length, lifted: document.querySelector('#agentLine .pencil').classList.contains('lifted'), line: document.querySelector('#agentLine').textContent, bubble: document.querySelector('#bubble').textContent })`);

console.log("TRACE:", JSON.stringify(trace, null, 1));
console.log("LINES SEEN:", JSON.stringify([...seen.states]));
console.log("SENTENCES WRITTEN:", JSON.stringify([...(seen.bases || [])]), "phases:", JSON.stringify([...(seen.phases || [])]));
console.log("SAMPLES:", JSON.stringify(seen.samples.filter((s, i) => i % 4 === 0).map((s) => `${s.t}ms ${s.state} "${s.line}" rows=${s.rows} live=${s.live.join("/")}`), null, 1));

ok("the assistant was seated and worked", seen.working);
ok("a row was on the page while it was still being written", seen.liveRows > 0, `samples with a live row=${seen.liveRows}`);
ok("the ink really grew under our eyes", seen.grewTo > 3, `longest live row seen=${seen.grewTo} chars`);
ok("the line beside the gears named a state that is not a tool call", [...(seen.bases || [])].some(writingThat), JSON.stringify([...(seen.bases || [])]));
ok("the tab knew which block was being written", [...(seen.phases || [])].some((p) => p === "think" || p === "say"), JSON.stringify([...(seen.phases || [])]));
ok("the turn ended with nothing left mid-row", end.live === 0 && end.caret === 0, JSON.stringify(end));
ok("the pencil lifted once the settled line was in", end.lifted === true, JSON.stringify(end.line));
ok("no phantom characters in the reply (a block edge is not a character)", !end.bubble.includes("undefined"), JSON.stringify(end.bubble.slice(0, 60)));
const bad = c.logs.filter((l) => l.startsWith("EXCEPTION"));
ok("no exceptions on the page", bad.length === 0, bad.slice(0, 2).join(" | "));
console.log(fails ? `\n${fails} FAILED` : "\nthe real thing streams");
process.exit(fails ? 1 : 0);
