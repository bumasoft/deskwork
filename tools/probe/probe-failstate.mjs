/* Case (c): the state load fails decisively → empty desk + error toast with Retry, never stale papers.
   Run with FAIL_STATE_WS=deskwork-mtlvfz1a (the tab's own desk). */
import { startChrome, connect, sleep } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8899";
const b = await (await fetch(BASE + "/api/boot")).json();
/* This probe needs a desk whose *own* state load can be failed, which means the rig has to be told
   the id before the server boots: run it as FAIL_STATE_WS=<desk id>. The desk it was written against
   is long gone from the registry, so it takes any desk that is there — and if the registry came up
   empty (a rig that restarted under it), it makes one rather than crashing on undefined. */
const want = process.env.FAIL_STATE_WS || "";
const desk = b.workspaces.find((w) => w.id === want) || b.workspaces[0];
const target = desk || await (await fetch(BASE + "/api/workspaces", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Fail State Probe" }),
})).json();
const chrome = await startChrome(`${BASE}/?ws=${target.id}`);
const c = await connect("8899");
await sleep(1800);
const sheetsBefore = await c.js("[...document.querySelectorAll('#stacks .sheet .title')].length");
// re-enter the same desk authoritatively while the rig is set to answer its first state load with 500
await sleep(1200); // let the boot retry chain settle with the real state first
const painted = await c.js("[...document.querySelectorAll('#stacks .sheet .title')].length");
console.log("painted before the decisive failure:", painted);
await c.js(`switchDesk(S.wsId, { reason: "probe" })`);
await sleep(900);
const snap = await c.js(`({
  sheets: [...document.querySelectorAll('#stacks .sheet .title')].length,
  ghostDesk: !!document.querySelector('.ghost-desk'),
  toasts: [...document.querySelectorAll('#toaster .toast')].map(t=>t.textContent).join(" ; "),
  retry: !!document.querySelector('#toaster .toast .undo'),
})`);
console.log("sheetsBefore:", sheetsBefore, "AFTER failed load:", JSON.stringify(snap));
console.log("VERDICT desk space cleared (no stale papers, silent or otherwise):", (snap.sheets === 0 || snap.ghostDesk) ? "PASS" : "FAIL");
console.log("VERDICT error toast named:", /couldn't load this desk/.test(snap.toasts) ? "PASS" : "FAIL", "·", snap.toasts.slice(0, 90));
console.log("VERDICT Retry offered:", snap.retry ? "PASS" : "FAIL");
// click Retry — the rig only fails the first hit, so this must paint the real desk
if (snap.retry) {
  await c.js(`document.querySelector('#toaster .toast .undo').click()`);
  await sleep(900);
  const after = await c.js("[...document.querySelectorAll('#stacks .sheet .title')].length");
  console.log("VERDICT Retry repaints:", after > 0 ? `PASS (${after} sheets)` : `FAIL (${after})`);
}
c.ws.close();
chrome.kill();
