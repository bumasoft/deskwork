/* A folder dragged onto the desk JOINS IT, it is not refused.
   The bug the human reported: dropping a folder only warned "folder not copied — use the 🗂
   Folder button". A browser cannot read a dropped folder's absolute path, but the desktop shell
   can (webUtils.getPathForFile in electron/preload.cjs), and a folder on this desk has always been
   a path reference — the symlink under desk/folders/ — never a copy.
   What this probe drives is the real thing: the real Electron app (repo server + repo public/),
   a real directory on disk, and a real Chromium drop via Input.dispatchDragEvent — the same
   DataTransfer a Finder drag produces, with a real backing path. A synthetic File cannot prove
   this, because only a file that exists on disk has a path to read.
   The second half keeps the browser honest: the same drop in a plain headless Chrome has no path
   to read, so it is still refused — with a warning that says where to go instead.
   Usage: node tools/probe/folder-drop-probe.mjs        (needs the Electron dev dep; no rig setup) */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const require = createRequire(import.meta.url);
const ELECTRON = require("electron"); // the path to the binary, as electron's package exports it
// kick.sh copies the probes flat into the rig, one level above no repo at all: KW_ROOT names the app.
const REPO = process.env.KW_ROOT || path.resolve(import.meta.dirname, "../..");
const RIG = "/tmp/dw-drop-rig";
const DATA = path.join(RIG, "data");
const SRC = path.join(RIG, "my-repo");
const SRC2 = path.join(RIG, "second-book");
const LOOSE = path.join(RIG, "notes.txt");
const PORT = Number(process.env.CDP_PORT || 9000 + (process.pid % 900)); // the Electron window's debug port
const BROWSER_PORT = Number(process.env.DESK_BROWSER_PORT || 8000 + (process.pid % 900)); // a bare server for the browser half
const CHROME_PORT = PORT + 1; // never the shell's debug port: a dying Electron must not answer for Chrome
process.env.CDP_PORT = String(PORT); // cdp.mjs reads it once; the same port carries Chrome after Electron
const PROFILE = path.join(RIG, "profile"); // its own userData: never another dev Electron's lock

let fails = 0;
const ok = (n, c, x = "") => { console.log(`VERDICT ${c ? "PASS" : "FAIL"} — ${n}${x ? " · " + x : ""}`); if (!c) fails++; };

/* fixtures: two real folders (one with a file inside, so the link can be followed) and a loose file */
await fs.rm(RIG, { recursive: true, force: true });
await fs.mkdir(path.join(SRC, "lib"), { recursive: true });
await fs.writeFile(path.join(SRC, "lib", "main.js"), "export const hi = 1;\n");
await fs.mkdir(SRC2, { recursive: true });
await fs.writeFile(path.join(SRC2, "readme.md"), "# second book\n");
await fs.writeFile(LOOSE, "loose notes, copied onto the desk\n");

/* the real app, against a throwaway data folder — never the human's workspaces. Detached so the
   whole tree (the shell AND the server child it seats) can be put down in one signal. */
const app = spawn(ELECTRON, [`--user-data-dir=${PROFILE}`, `--remote-debugging-port=${PORT}`, path.join(REPO, "electron/main.js")], {
  env: { ...process.env, DESKWORK_DATA: DATA, DESKWORK_ASR_AUTOINSTALL: "0", DESKWORK_ALLOW_ANON: "1", CDP_PORT: String(PORT) },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
let appErr = "";
app.stderr.on("data", (d) => { appErr += d; });
let chrome = null;
let bareServer = null;
const cleanup = () => {
  const treeKill = (p) => { if (!p) return; try { process.kill(-p.pid, "SIGTERM"); } catch { try { p.kill("SIGTERM"); } catch { /* gone */ } } };
  treeKill(app);
  try { chrome?.kill("SIGTERM"); } catch { /* gone */ }
  treeKill(bareServer);
};
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { cleanup(); process.exit(1); });
const alarm = setTimeout(() => { console.log("VERDICT FAIL — the probe timed out"); cleanup(); process.exit(1); }, 150_000);
const step = (s) => console.log(`STEP — ${s}`);

const dead = async (base) => {
  for (let i = 0; i < 40; i++) {
    try { await fetch(base + "/api/workspaces", { signal: AbortSignal.timeout(400) }); } catch { return true; }
    await sleep(150);
  }
  return false;
};

/* find the window the app actually opened, on whatever port it chose (8787 may be taken by the
   human's running DeskWork — this probe must coexist with it) */
let page = null;
for (let i = 0; i < 160; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    page = list.find((t) => t.type === "page" && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url));
    if (page) break;
  } catch { /* not listening yet */ }
  await sleep(250);
}
if (!page) {
  console.log(`VERDICT FAIL — the app never opened a window\n${appErr.slice(-1500)}`);
  process.exit(1);
}
const BASE = new URL(page.url).origin;
step(`electron window on ${BASE}`);

const { connect, connectOn, startChrome } = await import("./cdp.mjs");
const c = await connect("127.0.0.1");
await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

const api = async (p, method = "GET", body) => {
  const r = await fetch(BASE + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

const desk = (await api("/api/workspaces", "POST", { name: "probe-folder-drop" })).json;
const W = desk.id;
await c.send("Page.navigate", { url: `${BASE}/?ws=${W}` });
for (let i = 0; i < 60; i++) {
  const up = await c.js(`typeof S !== "undefined" && S.wsId === ${JSON.stringify(W)}`).catch(() => false);
  if (up) break;
  await sleep(250);
}
await sleep(600);

/* one real drop: the paths go over CDP as a Finder drag's file list would */
async function drop(paths) {
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await c.send("Input.dispatchDragEvent", { type, x: 720, y: 420, data });
  }
  await sleep(900); // the POST, the SSE event, the paint
}
const items = async () => ((await api(`/api/state?ws=${W}`)).json?.items || []);
const toasts = () => c.js(`[...document.querySelectorAll(".toast")].map((n) => n.textContent)`);
const clearToasts = () => c.js(`document.querySelectorAll(".toast").forEach((n) => n.remove())`);

/* 1 · a folder alone becomes ONE folder sheet, pointing at where it lives */
await drop([SRC]);
let its = await items();
const folder = its.find((i) => i.kind === "folder");
ok("a dropped folder lands on the desk as a sheet", its.length === 1 && !!folder, `${its.length} sheet(s)`);
ok("it is the same folder, by its real path — not a copy", folder?.meta?.ref === SRC && folder?.path?.startsWith("desk/folders/"),
  `${folder?.title} → ${folder?.meta?.ref}`);
const linkAbs = path.join(DATA, "workspaces", W, folder?.path || "");
const linkStat = await fs.lstat(linkAbs).catch(() => null);
ok("the sheet is a symlink at the source, so the repo stays where the human keeps it",
  !!linkStat?.isSymbolicLink() && (await fs.realpath(linkAbs).catch(() => "")) === (await fs.realpath(SRC)), linkAbs);
const filesDir = await fs.readdir(path.join(DATA, "workspaces", W, "desk/files")).catch(() => []);
ok("nothing was copied onto the desk in its place", filesDir.length === 0, filesDir.join(", ") || "desk/files is empty");
ok("the desk says it is linked, not that it was refused",
  (await toasts()).some((t) => /linked onto the desk/.test(t)) && !(await toasts()).some((t) => /not copied/.test(t)),
  (await toasts()).join(" | "));
ok("the sheet is on the desk, not only in the ledger",
  await c.js(`[...document.querySelectorAll(".sheet .title")].some((n) => n.textContent === "my-repo")`));
await clearToasts();

/* 2 · a mixed drop: the file is copied in, the folder is linked — one gesture, both placed */
await drop([SRC2, LOOSE]);
its = await items();
const f2 = its.find((i) => i.kind === "folder" && i.meta?.ref === SRC2);
const file = its.find((i) => i.kind === "file");
ok("a folder and a file dropped together both land, each the way it should",
  !!f2 && !!file && its.length === 3, its.map((i) => `${i.kind}:${i.title}`).join(", "));
const raw = file ? await (await fetch(`${BASE}/api/items/${file.id}/raw?ws=${W}`)).text() : "";
ok("the dropped file's bytes are its own", raw === "loose notes, copied onto the desk\n", JSON.stringify(raw));
await clearToasts();

/* 3 · one gesture cannot link the same folder twice */
const before = (await items()).length;
await drop([SRC2, SRC2]);
its = await items();
ok("dropping one folder twice in the same gesture still links it once", its.length === before + 1,
  `${before} → ${its.length} sheets`);
await clearToasts();

/* 4 · an internal sheet drag (text only) is not paper for the desk — never scolds, and never lets
       the browser perform the default drop (a dragged link must not navigate the window away) */
const n0 = (await items()).length;
const notCancelled = await c.js(`(() => {
  const dt = new DataTransfer();
  dt.setData("text/plain", ${JSON.stringify(folder?.id || "x")});
  return window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
})()`);
await sleep(500);
const scold = (await toasts()).filter((t) => /nothing to place/.test(t));
ok("dragging a sheet around places nothing, says nothing, and never performs the browser's default drop",
  (await items()).length === n0 && scold.length === 0 && notCancelled === false,
  `${scold.join(" | ") || "quiet"} · dispatchEvent=${notCancelled}`);
await clearToasts();

/* 5 · in a plain browser tab there is no path to read. The same drop must still be refused, and
       say the one true thing: the 🗂 button is how a folder gets linked there. */
cleanup(); // the shell and the server it seated
step("browser half: bare server + headless Chrome");
if (!(await dead(BASE))) {
  console.log("VERDICT FAIL — the Electron app's server would not go away");
  process.exit(1);
}
bareServer = spawn(process.execPath, [path.join(REPO, "server/server.js")], {
  env: { ...process.env, PORT: String(BROWSER_PORT), DESKWORK_DATA: DATA, DESKWORK_ASR_AUTOINSTALL: "0", DESKWORK_ALLOW_ANON: "1" },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
let serverErr = "";
bareServer.stderr.on("data", (d) => { serverErr += d; });
const B2 = `http://127.0.0.1:${BROWSER_PORT}`;
step(`bare server starting on ${B2}`);
let up = false;
for (let i = 0; i < 80; i++) {
  try { await (await fetch(B2 + "/api/workspaces")).json(); up = true; break; } catch { await sleep(250); }
}
if (!up) {
  console.log(`VERDICT FAIL — a bare server never came up\n${serverErr.slice(-1200)}`);
  process.exit(1);
}
step("bare server up — starting headless Chrome");
const b2 = await (await fetch(B2 + "/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "probe-browser-folder-drop" }) })).json();
chrome = await startChrome(`${B2}/?ws=${b2.id}`, CHROME_PORT);
step("chrome up — connecting");
const cb = await connectOn(CHROME_PORT, "127.0.0.1");
step("connected — waiting for the page");
await cb.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
for (let i = 0; i < 60; i++) {
  const ready = await cb.js(`typeof S !== "undefined" && S.wsId === ${JSON.stringify(b2.id)}`).catch(() => false);
  if (ready) break;
  await sleep(250);
}
await sleep(400);
step("page ready — dropping the folder");
const data = { items: [], files: [SRC], dragOperationsMask: 1 };
for (const type of ["dragEnter", "dragOver", "drop"]) await cb.send("Input.dispatchDragEvent", { type, x: 720, y: 420, data });
await sleep(1200);
const bItems = (await (await fetch(`${B2}/api/state?ws=${b2.id}`)).json())?.items || [];
const bToasts = await cb.js(`[...document.querySelectorAll(".toast")].map((n) => n.textContent)`);
ok("in a plain browser a dropped folder is still not copied", bItems.length === 0, `${bItems.length} sheet(s)`);
ok("and the warning names the 🗂 Folder button instead of pretending", bToasts.some((t) => /not copied/.test(t) && /Folder button/.test(t)),
  bToasts.join(" | ") || "(no toast)");
ok("the browser page threw nothing", !(cb.logs || []).some((l) => /EXCEPTION/.test(l)), (cb.logs || []).join(" | "));

cleanup();
clearTimeout(alarm);
console.log(fails ? `\n${fails} FAILED` : "\nall verdicts passed");
process.exit(fails ? 1 : 0);