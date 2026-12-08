/* Item 2, the client half: the shelf-empty dialog must NAME the orphans it will sweep,
   and the result toast must count what it swept. */
import fs from "node:fs/promises";
import path from "node:path";
import { startChrome, connect, sleep } from "./cdp.mjs";
let fails = 0;
const ok = (n, c, x = "") => { console.log(`VERDICT ${c ? "PASS" : "FAIL"} — ${n}${x ? " · " + x : ""}`); if (!c) fails++; };
const BASE = "http://127.0.0.1:8899";
async function api(p, method = "GET", body) {
  const r = await fetch(BASE + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const desk = (await api("/api/workspaces", "POST", { name: "probe-orphan-ui" })).json;
const id = desk.id;
const D = `/tmp/kw-rig/workspaces/${id}`;
await fs.mkdir(`${D}/output/probes`, { recursive: true });
await fs.writeFile(`${D}/output/settings-dialog.png`, "png");
await fs.writeFile(`${D}/output/probes/probe-client.mjs`, "// probe");
await fs.writeFile(`${D}/findings/loose.md`, "loose");
await fs.writeFile(`${D}/output/y.txt`, "y");
await fs.writeFile(`${D}/output/z.txt`, "z");

await api(`/api/items/note?ws=${id}`, "POST", { title: "a sheet", body: "x" });
await api(`/api/items/clear?ws=${id}`, "POST", { stack: null }); // one sheet waits on the shelf
const chrome = await startChrome(`${BASE}/?ws=${id}`);
const c = await connect("8899");
await sleep(2000);
await c.js(`loadState()`);
await sleep(600);
console.log("leftovers seen by the client:", await c.js(`(S.leftovers || []).length`));
await c.js(`document.querySelector('#btnShelf').click()`);
await sleep(300);
await c.js(`document.querySelector('#shelfEmpty').click()`);
await sleep(700); // the dialog fetches the leftover list before it can speak
const dlg = await c.js(`document.querySelector('#askText').textContent`);
ok("dialog names the orphans, up to 3 plus a count", /output\/settings-dialog\.png/.test(dlg) && /output\/probes\/probe-client\.mjs/.test(dlg) && /\(2 more\)/.test(dlg), dlg.slice(0, 200));
ok("dialog promises the desk itself is untouched", /Nothing on the desk changes\./.test(dlg), "");
await c.js(`document.querySelector('#askOk').click()`);
await sleep(1500);
const toast = await c.js(`[...document.querySelectorAll('#toaster .toast')].map(t=>t.textContent).join(' ; ')`);
ok("result toast counts destroyed sheets and swept files", /swept 5|swept\b.*5|5 leftover|5 files/s.test(toast) && /emptied/.test(toast.toLowerCase()), toast.slice(0, 160));
const left = await c.js(`(S.leftovers || []).length`);
ok("leftovers recount to zero after the sweep", left === 0, String(left));
const dirs = await c.js(`1`); // placeholder to keep connection warm
await fs.stat(`${D}/output/probes`).then(() => ok("pruned the emptied nested dir", false, "output/probes still exists"), () => ok("pruned the emptied nested dir", true));
await fs.stat(`${D}/output`).then(() => ok("top paper folders survive", true), () => ok("top paper folders survive", false));
c.ws.close(); chrome.kill();
console.log(fails ? `\n${fails} FAILURE(S)` : "\nall item-2 client verdicts passed");
process.exit(fails ? 1 : 0);
