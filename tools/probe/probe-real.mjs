/* Delete-a-desk probe against copies of the human's real desks.
   --victim=last|first|indexN   which desk in registry order gets burned
   --tabs=N                     how many tabs sit on that desk
   --throttle=N                 CPU throttle rate in the deleting tab
   --full                       dump the whole trace log
*/
import { startChrome, connect, sleep } from "./cdp.mjs";

const BASE = "http://127.0.0.1:8899";
const CDP = `http://127.0.0.1:${process.env.CDP_PORT || 9333}`;
const arg = (k, d) => { const m = process.argv.find((a) => a.startsWith(`--${k}=`)); return m ? m.split("=")[1] : d; };
const post = async (p, body) => {
  const r = await fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  return r.ok ? await r.json() : { error: await r.text(), status: r.status };
};
const boot = async () => (await fetch(BASE + "/api/boot")).json();

const b = await boot();
console.log("registry:", b.workspaces.map((w) => w.name).join(" | "), "active:", b.activeId);
const vi = { last: b.workspaces.length - 1, first: 0 }[arg("victim", "last")] ?? Number(arg("victim"));
const victim = b.workspaces[vi];
const tabsN = Number(arg("tabs", "1"));
const chrome = await startChrome(`${BASE}/?ws=${victim.id}`);
const tabs = [];
for (let i = 0; i < tabsN; i++) {
  if (i > 0) { await (await fetch(`${CDP}/json/new?${BASE}/?ws=${victim.id}`, { method: "PUT" })).json(); await sleep(800); }
  const list = await (await fetch(`${CDP}/json/list`)).json();
  const pages = list.filter((t) => t.type === "page" && t.url.includes("8899"));
  const p = pages[pages.length - 1 - (tabsN - 1 - i)] || pages[i]; // stable pairing
  const ws = new WebSocket(p.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pend = new Map(); const logs = [];
  ws.onmessage = (m) => { const msg = JSON.parse(m.data);
    if (msg.id && pend.has(msg.id)) { const { res, rej } = pend.get(msg.id); pend.delete(msg.id); msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result); }
    else if (msg.method === "Runtime.exceptionThrown") logs.push("EXCEPTION: " + (msg.params.exceptionDetails.exception?.description || "").split("\n")[0]); };
  ws.onclose = () => {};
  const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; pend.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
  await send("Runtime.enable"); await send("Page.enable");
  const js = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  tabs.push({ js, send, logs, ws });
}
const A = tabs[0];
if (Number(arg("throttle", "0")) > 0) await A.send("Emulation.setCPUThrottlingRate", { rate: Number(arg("throttle")) });
await sleep(2000);

const SNAP = `({
  chip: document.querySelector('#wsName').textContent,
  wsId: S.wsId, wsName: S.ws && S.ws.name,
  stacks: [...document.querySelectorAll('#stacks .stack h2')].map(h => h.textContent.replace(/\\s+/g,' ')).join(' // '),
  sheets: [...document.querySelectorAll('#stacks .sheet .title')].map(t => t.textContent).slice(0,8).join(' | ') || '(none)',
  bubble: document.querySelector('#bubble').classList.contains('hidden') ? '(hidden)' : document.querySelector('#bubble').textContent.slice(0,60),
  questions: document.querySelectorAll('#questions .qcard').length,
  plan: [...document.querySelectorAll('#planList li')].map(l=>l.textContent).slice(0,3).join(' / ') || '(empty)',
  pill: document.querySelector('#pillText').textContent,
  agentLine: document.querySelector('#agentLine').textContent.slice(0,60),
  traceHead: ((document.querySelector("#trace .te")||{}).textContent||"").slice(0,60),
  traceLines: document.querySelectorAll('#trace .te').length,
  shelf: document.querySelector('#shelfN').textContent,
  toasts: [...document.querySelectorAll('#toaster .toast')].map(t=>t.textContent.slice(0,80)).join(' ; ') || '(none)'
})`;
const before = await A.js(SNAP);
console.log("BEFORE:", JSON.stringify(before, null, 0));

await A.js(`document.querySelector('#wsChip').click()`);
await sleep(250);
await A.js(`[...document.querySelectorAll('#wsMenu .witem.act')].find(x=>x.textContent.includes('delete this desk')).click()`);
await sleep(500);
await A.js(`document.querySelector('#askOk').click()`);
await sleep(3000);

const after = await A.js(SNAP);
console.log("AFTER :", JSON.stringify(after, null, 0));
const sameDesk = (after.wsId||'').startsWith(victim.id);
const stale = sameDesk ? "wsId still the burned desk"
  : (after.sheets === before.sheets && after.sheets !== "(none)" ? "SAME SHEETS AS THE BURNED DESK: " + after.sheets : "");
const ghostBits = [];
if (after.plan !== "(empty)" && after.plan === before.plan) ghostBits.push("plan unchanged");
if (after.bubble !== "(hidden)" && after.bubble === before.bubble) ghostBits.push("bubble unchanged: " + after.bubble.slice(0,40));
if (after.questions && after.questions === before.questions) ghostBits.push("questions " + after.questions);
if (after.traceHead && after.traceHead === before.traceHead) ghostBits.push("trace content unchanged");
const ghost = ghostBits.length > 0;
console.log("GHOST leftovers from the burned desk:", ghost ? ghostBits.join(" ; ") : "no");
console.log("STALE STACKS:", stale || "no");
console.log("server active:", (await boot()).activeId);
console.log("exceptions:", A.logs.slice(-6));
if (arg("full", "0") === "1") console.log("--- trace ---\n" + (await A.js("window.__T.join('\\n')")));
for (const t of tabs) t.ws.close();
chrome.kill();
