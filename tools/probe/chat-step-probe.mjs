/* The side chat's step bubble — the fix for the empty answer bubble.

   Before: a text block's `open` frame (which carries no characters) built an empty waka row with
   a caret, so the human watched a blank bubble appear, then fill. Thinking and tool calls showed only
   in the header pill, never in the log.

   After: one step bubble says what is happening — "thinking…" / "reading a file…" / "running a
   command…" — in the row the answer will occupy, and the first characters replace it in place. An
   empty answer row is never built.

   Drives the page's own handleEvent with the shapes server/chat.js emits. No pi process, no model
   call, no Chrome network to :8787. Exits non-zero on any FAIL. */
import { startChrome, connect, sleep } from "./cdp.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import { withToken } from "./apitoken.mjs";

const BASE = "http://127.0.0.1:8899";
const shots = process.argv.includes("--shots");
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

const boot = await (await fetch(BASE + "/api/boot", { headers: withToken() })).json();
const desk = boot.workspaces[0];
await startChrome(`${BASE}/?ws=${desk.id}`);
const c = await connect("8899");
await sleep(1800);
await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

async function shot(name) {
  if (!shots) return;
  await c.js(`document.querySelector('#toaster').innerHTML = ''`);
  await sleep(200);
  const b = await c.send("Page.captureScreenshot", { format: "png" });
  const dir = "/tmp/kw-rig/shots";
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/${name}.png`, Buffer.from(b.data, "base64"));
}
const send = (ev) => c.js(`handleEvent(${JSON.stringify(ev)})`);
/* one snapshot of the chat log in the shape the assertions ask about */
const Q = () => c.js(`(() => ({
  rows: [...document.querySelectorAll('#chatLog .chatrow.waka')],
  live: document.querySelectorAll('#chatLog .chatrow.waka.live').length,
  step: document.querySelectorAll('#chatLog .said .md.step').length,
  caret: document.querySelectorAll('#chatLog .caret').length,
  empties: [...document.querySelectorAll('#chatLog .chatrow.waka')].filter(n => (n.querySelector('.said')?.textContent || '').trim() === '').length,
  texts: [...document.querySelectorAll('#chatLog .chatrow.waka .said')].map(n => n.textContent),
  pill: document.querySelector('#chatStateText').textContent,
}))()`);

// the panel open, then a clean log: nothing the rig desk happened to have chatted before
await c.js(`openChat()`);
await sleep(1600);
await c.js(`resetChatViews()`);

/* ---- 1 · a prompt starts one step bubble, never an empty answer ---------------- */
await send({ t: "chat-you", text: "what is in server/chat.js?" });
await send({ t: "chat-state", state: "working", activity: "" });
let q = await Q();
ok("working begins with one live waka bubble", q.rows.length === 1 && q.live === 1, JSON.stringify(q));
ok("that bubble is a step line, not an empty answer", q.step === 1 && q.caret === 1, JSON.stringify(q));
ok("and the step says it is thinking", q.texts[0] === "thinking…", JSON.stringify(q.texts));
ok("the header pill says the same thing", q.pill === "thinking…", JSON.stringify(q.pill));
ok("NO EMPTY ANSWER BUBBLE is ever created", q.empties === 0, JSON.stringify(q));
await shot("chat-step-thinking");

/* ---- 2 · reasoning keeps the one step, it does not open a row of its own -------- */
await send({ t: "chat-delta", k: "think", ph: "open", i: 0, g: 1 });
for (let i = 0; i < 25; i++) await send({ t: "chat-delta", k: "think", d: "reasoning token ", i: 0, g: 1 });
await send({ t: "chat-delta", k: "think", ph: "end", i: 0, g: 1, e: "reasoning token ".repeat(25) });
await sleep(200);
q = await Q();
ok("a long think never becomes a second row", q.rows.length === 1 && q.step === 1, JSON.stringify(q));
ok("reasoning is not printed into the chat", q.texts[0] === "thinking…", JSON.stringify(q.texts[0]));

/* ---- 3 · a tool call renames the step in place --------------------------------- */
await send({ t: "chat-state", state: "working", activity: "read" });
q = await Q();
ok("a tool call updates the standing step, not a new one", q.rows.length === 1 && q.step === 1, JSON.stringify(q));
ok("the step names the tool in plain words", q.texts[0] === "reading a file…", JSON.stringify(q.texts[0]));
ok("the pill names it too", q.pill === "reading a file…", JSON.stringify(q.pill));
await shot("chat-step-tool");

/* ---- 4 · a text block opening with no characters must NOT blank the bubble ------ */
await send({ t: "chat-delta", k: "text", ph: "open", i: 1, g: 1 });
q = await Q();
ok("text open adds no second row", q.rows.length === 1 && q.live === 1, JSON.stringify(q));
ok("text open does not blank the step into an empty bubble", q.texts[0] === "reading a file…" && q.empties === 0, JSON.stringify(q));
await shot("chat-step-held-not-empty");

/* ---- 5 · the first characters replace the step where it stands ------------------ */
await send({ t: "chat-delta", k: "text", d: "The ", i: 1, g: 1 });
await sleep(140); // the ink paints on the next frame
q = await Q();
ok("the answer takes over the step's own row", q.rows.length === 1 && q.step === 0 && q.live === 1, JSON.stringify(q));
ok("the step's words give way to the answer's", q.texts[0] === "The ", JSON.stringify(q.texts[0]));
ok("the caret stays with the streaming answer", q.caret === 1, JSON.stringify(q));

await send({ t: "chat-delta", k: "text", d: "answer is 42.", i: 1, g: 1 });
await sleep(140);
q = await Q();
ok("the ink keeps arriving in that one row", q.rows.length === 1 && q.texts[0] === "The answer is 42.", JSON.stringify(q.texts[0]));
await shot("chat-step-became-answer");

/* a tool state arriving mid-answer must not open a step beside the live answer */
await send({ t: "chat-state", state: "working", activity: "grep" });
q = await Q();
ok("a tool while the answer streams opens no step beside it", q.rows.length === 1 && q.step === 0, JSON.stringify(q));

/* ---- 6 · end + message_end settle the row, no caret, no twin ------------------- */
await send({ t: "chat-delta", k: "text", ph: "end", i: 1, g: 1, e: "The answer is 42." });
await send({ t: "chat-say", text: "The answer is 42." });
q = await Q();
ok("the settled answer is one row, not a twin", q.rows.length === 1 && q.texts[0] === "The answer is 42.", JSON.stringify(q.texts));
ok("a settled row carries no caret and no live class", q.live === 0 && q.caret === 0 && q.step === 0, JSON.stringify(q));

/* ---- 7 · a later tool opens a fresh step, and the old answer stays ------------- */
await send({ t: "chat-state", state: "working", activity: "bash" });
q = await Q();
ok("a second step opens as its own row beside the settled answer", q.rows.length === 2 && q.step === 1 && q.live === 1, JSON.stringify(q));
ok("it names the second tool", q.texts[1] === "running a command…", JSON.stringify(q.texts));

await send({ t: "chat-delta", k: "text", ph: "open", i: 0, g: 2 });
q = await Q();
ok("the second text open does not blink the second bubble empty", q.rows.length === 2 && q.texts[1] === "running a command…", JSON.stringify(q.texts));

await send({ t: "chat-delta", k: "text", d: "Done.", i: 0, g: 2 });
await sleep(140);
await send({ t: "chat-say", text: "Done." });
q = await Q();
ok("two exchanges leave two settled rows and nothing live", q.rows.length === 2 && q.live === 0 && q.step === 0 && q.caret === 0 && q.empties === 0, JSON.stringify(q));
ok("the first answer survived the second", q.texts[0] === "The answer is 42." && q.texts[1] === "Done.", JSON.stringify(q.texts));

/* ---- 8 · the turn settles clean ------------------------------------------------ */
await send({ t: "chat-state", state: "idle" });
q = await Q();
ok("idle takes the step with it", q.live === 0 && q.step === 0 && q.pill === "ready", JSON.stringify(q));

const logs = c.logs.filter((l) => l.startsWith("EXCEPTION"));
ok("no page exception through the whole flow", logs.length === 0, logs.join(" | ").slice(0, 300));

console.log(fails ? `\n${fails} FAILURE(S)` : "\nall green");
process.exit(fails ? 1 : 0);