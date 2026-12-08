/* Pasted pictures do not overwrite one another — and the paths that place ONE picture still place it.
   The bug: the browser hands a clipboard image the generic name "image.png", so a second paste landed on
   the first sheet's bytes and the desk showed one picture where two were pasted. The fix is in
   server/store.js writeFileItem and is NAME-AGNOSTIC — any duplicate basename in a directory is
   uniquified — which is what the human confirmed from the margin ("the fix is name-agnostic").
   What the fix was accepted WITHOUT was this: the paste and drop paths, exercised in a real page. Only
   the upload route had been driven end to end. This probe is that gap, closed — and it stays as the
   regression guard, because a paste that silently overwrites is data loss with a smile on it.
   Usage: ./kick.sh image-paste-probe.mjs                                            */
import { promises as fs } from "node:fs";
import path from "node:path";
import { startChrome, connect, sleep } from "./cdp.mjs";

const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (n, c, x = "") => { console.log(`VERDICT ${c ? "PASS" : "FAIL"} — ${n}${x ? " · " + x : ""}`); if (!c) fails++; };

async function api(p, method = "GET", body) {
  const r = await fetch(BASE + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}

const desk = (await api("/api/workspaces", "POST", { name: "probe-paste" })).json;
const W = desk.id;

const chrome = await startChrome(`${BASE}/?ws=${W}`);
const c = await connect("8899");
await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await sleep(1500);
await c.js(`loadState()`);
await sleep(500);

/* A paste, as the browser delivers one: a ClipboardEvent whose clipboardData carries Files.
   `bytes` is what each picture actually holds — proven at the other end, out of the raw route. */
const feed = (kind, files) => c.js(`(async () => {
  const dt = new DataTransfer();
  for (const f of ${JSON.stringify(files)}) {
    const u8 = new Uint8Array(f.bytes);
    dt.items.add(new File([u8], f.name, { type: "image/png" }));
  }
  const ev = ${kind === "paste"
      ? `new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })`
      : `new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true })`};
  window.dispatchEvent(ev);
  return dt.files.length;
})()`);

const items = async () => (await api(`/api/state?ws=${W}`)).json?.items || [];
const bytesOf = async (id) => new Uint8Array(await (await fetch(`${BASE}/api/items/${id}/raw?ws=${W}`)).arrayBuffer());

// one paste, TWO clipboard images, both named the way a clipboard names them
const A = { name: "image.png", bytes: [1, 2, 3, 4] };
const B = { name: "image.png", bytes: [9, 8, 7, 6] };
let n = await feed("paste", [A, B]);
await sleep(900);
let its = await items();
ok("one paste of two same-named clipboard images lands TWO sheets", n === 2 && its.length === 2, `${n} pasted → ${its.length} sheets`);
ok("they are two different sheets of paper", new Set(its.map((i) => i.path)).size === 2, its.map((i) => i.path).join(" | "));
const got = [];
for (const it of its) got.push(Array.from(await bytesOf(it.id)).join(","));
ok("the first paste is not the second paste's bytes", got.includes("1,2,3,4") && got.includes("9,8,7,6"), got.join(" / "));

// a second paste, same generic name, a while later — the overwrite the human reported
await feed("paste", [{ name: "image.png", bytes: [5, 5, 5] }]);
await sleep(800);
its = await items();
ok("a later paste with the same clipboard name adds a sheet instead of overwriting", its.length === 3, `${its.length} sheets`);
const paths = its.map((i) => i.path.split("/").pop());
ok("and the name is uniquified on the desk: image.png, image-2.png, image-3.png",
  JSON.stringify([...paths].sort()) === JSON.stringify(["image-2.png", "image-3.png", "image.png"]), paths.join(" | "));
const all3 = [];
for (const it of its) all3.push(Array.from(await bytesOf(it.id)).join(","));
ok("all three pictures survive with their own bytes", all3.includes("1,2,3,4") && all3.includes("9,8,7,6") && all3.includes("5,5,5"), all3.join(" / "));

// the drop path, same file twice: the fix was never exercised there either
await feed("drop", [{ name: "shot.png", bytes: [7, 7] }, { name: "shot.png", bytes: [3, 3] }]);
await sleep(900);
its = await items();
const shotPaths = its.filter((i) => /(^|\/)shot(-\d+)?\.png$/.test(i.path)).map((i) => i.path.split("/").pop());
ok("two dropped files of one name become two sheets", new Set(shotPaths).size === 2 && shotPaths.length === 2, shotPaths.join(" | "));
const shotBytes = [];
for (const it of its.filter((i) => /shot/.test(i.path))) shotBytes.push(Array.from(await bytesOf(it.id)).join(","));
ok("dropped bytes are preserved on both sheets", shotBytes.includes("7,7") && shotBytes.includes("3,3"), shotBytes.join(" / "));

// the single-sheet paths the fix must not have disturbed
const before = its.length;
await feed("paste", [{ name: "one.png", bytes: [4, 4] }]);
await sleep(800);
its = await items();
const one = its.find((i) => /one(-\d+)?\.png$/.test(i.path));
ok("a lone paste still places exactly one sheet, unchanged", its.length === before + 1 && one && one.path.endsWith("one.png"), its.map((i) => i.path.split("/").pop()).join(" | "));
ok("…with its bytes intact", (await bytesOf(one.id)).join(",") === "4,4");

const logged = (c.logs || []).filter((l) => /^EXCEPTION/.test(l));
ok("the page threw nothing while pasting and dropping", logged.length === 0, logged.slice(0, 2).join(" | "));

c.ws.close();
try { chrome.kill(); } catch {}
console.log(`\n${fails === 0 ? "ALL VERDICTS PASSED" : fails + " VERDICT(S) FAILED"}`);
process.exit(fails ? 1 : 0);
