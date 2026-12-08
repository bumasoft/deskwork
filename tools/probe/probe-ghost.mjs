/* Does the delete path leave the burned desk's live views behind?
   The delete handler always calls useDesk() with the id loadBoot() already moved
   this tab to — so useDesk takes its early-return shortcut and skips the whole
   per-tab reset. This probe plants the leftovers that reset would have cleared. */
import { startChrome, connect, sleep } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:8899";
const boot = async () => (await fetch(BASE + "/api/boot")).json();
const b = await boot();
const victim = b.workspaces[b.workspaces.length - 1];
console.log("burning:", victim.name, "| registry:", b.workspaces.map((w) => w.name).join(", "));

const chrome = await startChrome(`${BASE}/?ws=${victim.id}`);
const c = await connect("8899");
await sleep(1800);

// plant what a seated assistant leaves on a desk
const plant = `(() => {
  S.questions.set("ghostq", { title: "WHICH FILE? (planted question from the desk about to burn)", options: ["one", "two"] });
  renderQuestions();
  S.bubbleText = "PLANTED REPLY from the desk about to burn";
  S.streaming = false;
  showBubble(S.bubbleText, false);
  S.deskStates[${JSON.stringify(victim.id)}] = "working";
  return "planted";
})()`;
console.log("plant:", await c.js(plant));
await sleep(400);

const SNAP = `({
  chip: document.querySelector('#wsName').textContent,
  wsId: S.wsId,
  sheets: [...document.querySelectorAll('#stacks .sheet .title')].map(t=>t.textContent).slice(0,6).join(' | ') || '(none)',
  bubble: document.querySelector('#bubble').classList.contains('hidden') ? '(hidden)' : document.querySelector('#bubble').textContent.slice(0,50),
  questionCards: document.querySelectorAll('#questions > div').length,
  questionText: document.querySelector('#questions').textContent.slice(0,60),
  pill: document.querySelector('#pillText').textContent,
  agentLine: document.querySelector('#agentLine').textContent.slice(0,50)
})`;
console.log("BEFORE:", JSON.stringify(await c.js(SNAP)));

await c.js(`document.querySelector('#wsChip').click()`);
await sleep(250);
await c.js(`[...document.querySelectorAll('#wsMenu .witem.act')].find(x=>x.textContent.includes('delete this desk')).click()`);
await sleep(400);
await c.js(`document.querySelector('#askOk').click()`);
await sleep(2500);

const after = await c.js(SNAP);
console.log("AFTER :", JSON.stringify(after));
console.log("--- flow ---\n" + (await c.js("window.__T.slice(-14).join('\\n')")));
console.log("VERDICT question card survived:", /WHICH FILE/.test(after.questionText));
console.log("VERDICT reply bubble survived:", /PLANTED REPLY/.test(after.bubble));
const shot = await c.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
if (shot) writeFileSync("/tmp/kdbug/after-delete.png", Buffer.from(shot.data, "base64"));
c.ws.close();
chrome.kill();
