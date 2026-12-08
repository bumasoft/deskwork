import { startChrome, connect, sleep } from "./cdp.mjs";
const b = await (await fetch("http://127.0.0.1:8899/api/boot")).json();
const ws = b.workspaces.find((w) => w.name === (process.env.DESK_NAME || "")) || b.workspaces[0];
if (!ws) { console.error("measure: the rig has no desks — start it with ./kick.sh"); process.exit(1); }
const chrome = await startChrome(`http://127.0.0.1:8899/?ws=${ws.id}`);
const c = await connect("8899");
await sleep(2000);
console.log(await c.js(`JSON.stringify([...document.querySelectorAll('#stacks .sheet')].map(s => {
  const r = s.getBoundingClientRect();
  const st = s.querySelector('.stamp');
  const o = s.querySelector('.op');
  const rm = s.querySelector('.rm');
  const box = (n) => n ? (n.getBoundingClientRect(), {x: Math.round(n.getBoundingClientRect().x - r.x), r: Math.round(n.getBoundingClientRect().right - r.right), b: Math.round(n.getBoundingClientRect().bottom - r.bottom), w: Math.round(n.getBoundingClientRect().width), h: Math.round(n.getBoundingClientRect().height)}) : null;
  return { cls: s.className, card: {w: Math.round(r.width), h: Math.round(r.height)}, stamp: box(st), stampText: st && st.textContent, op: box(o), rm: box(rm), overflow: getComputedStyle(s).overflow };
}), null, 1)`));
c.ws.close(); chrome.kill();
