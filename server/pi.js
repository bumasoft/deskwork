/* ---- seating a pi process, and hearing from it ----
   DeskWork speaks to pi over its RPC mode: one child process per conversation, JSONL in on stdin,
   JSONL out on stdout. The desk assistant has always had that process; the side chat now seats one
   of its own, and both need the same four uninteresting things done exactly the same way — an
   isolated config home, a filtered environment, a stdout framed into events, and a session file that
   can be moved out of pi's reach when the human asks it to forget.

   Those live here so there is one implementation of each. The two callers differ in what they do
   with the events, which is the only place they should differ. */

import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { promises as fs } from "node:fs";

import { binDir as cuaDriverBinDir } from "./computer.js";
import { PI_MAX_EXCLUSIVE, PI_MIN, piVersionOk } from "./pi-version.js";

export const ROOT = path.resolve(import.meta.dirname, "..");
const DATA = process.env.DESKWORK_DATA ? path.resolve(process.env.DESKWORK_DATA) : ROOT; // packaged-app redirect, see store.js
export const EXT = path.join(ROOT, "server/deskwork.ts");
export const PROMPT = path.join(ROOT, "server/prompt.md");
export const CHAT_PROMPT = path.join(ROOT, "server/chat-prompt.md");
export const TEAM_PROMPT = path.join(ROOT, "server/team-prompt.md");
export const PI_HOME = path.join(DATA, "server/pi-home");
export const SESSIONS = path.join(PI_HOME, "sessions");
export const FORGOTTEN = path.join(PI_HOME, "sessions-cleared");
// where a cleared side chat's memory goes: outside the workspace for the same reason the desk's
// does — an amnesiac session must not be able to read its own forgotten memory back off the desk
export const CHAT_FORGOTTEN = path.join(PI_HOME, "chat-sessions-cleared");
export const SKILL = path.join(ROOT, "skills/deskwork-desk");
export const BROWSER_SKILL = path.join(ROOT, "skills/dev-browser");
export const COMPUTER_SKILL = path.join(ROOT, "skills/computer-use");
// loaded with --import ahead of pi's entry so a bundled child never checks in with LaunchServices;
// see the note in the file itself and in piRuntime below
const DOCK_GUARD = path.join(ROOT, "server/pi-dock-guard.js");

export const ENV_ALLOW = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TERM", "LANG", "LC_ALL"];

/* ---- which pi, and is it one we know? ----
   The app ships its own copy (vendor/pi, pinned in server/pi-version.js) so a Mac with no Node, no
   Homebrew and no pi can still seat the assistant. The repair action cannot write into the signed app
   bundle, so it fetches into the data folder instead — checked first, so a repair takes effect without
   touching the signature. A power user can point DESKWORK_PI_BIN at any CLI, and a system `pi` is the
   last resort for development checkouts that never ran `npm run fetch:pi`.

   A bundled pi is a JavaScript entry, so it runs on the runtime we already have: Electron's own Node
   through ELECTRON_RUN_AS_NODE when packaged, plain node under `npm start`. That is why bundling costs
   no second interpreter. */
const APP_VENDOR = path.join(ROOT, "vendor/pi");
const DATA_VENDOR = path.join(DATA, "vendor/pi");

function scriptIn(dir) {
  const entry = path.join(dir, "dist/bundle/cli.js");
  return existsSync(entry) ? entry : "";
}

export function piRuntime() {
  const override = process.env.DESKWORK_PI_BIN;
  if (override) return { source: "override", cmd: override, baseArgs: [], env: {} };
  for (const dir of [DATA_VENDOR, APP_VENDOR]) {
    const script = scriptIn(dir);
    if (script) {
      const electron = Boolean(process.versions.electron);
      return {
        source: dir === APP_VENDOR ? "bundled" : "repaired",
        script,
        cmd: process.execPath,
        /* Under Electron the child is the app's own bundled binary, and macOS gives a process that
           changes its title from inside a bundle a Dock icon of its own — one per seated assistant.
           The guard swallows pi's cosmetic `process.title` set so the child stays out of the Dock.
           Skipped when the file is missing (a repair or a partial install): a Dock icon beats a
           child that will not start. */
        baseArgs: electron && existsSync(DOCK_GUARD)
          ? ["--import", pathToFileURL(DOCK_GUARD).href, script]
          : [script],
        env: electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
      };
    }
  }
  return { source: "system", cmd: "pi", baseArgs: [], env: {} };
}

let versionCache = null;

/* `pi --version` is cheap and cached: one call per server boot, and again after a repair. */
export async function piVersion({ refresh = false } = {}) {
  if (versionCache && !refresh) return versionCache;
  const rt = piRuntime();
  versionCache = await new Promise((resolve) => {
    execFile(rt.cmd, [...rt.baseArgs, "--version"], { env: { ...process.env, ...rt.env }, timeout: 8000 }, (err, stdout) => {
      if (err) {
        resolve({
          ok: false,
          source: rt.source,
          version: "",
          reason: err.code === "ENOENT" ? "assistant_missing" : "assistant_broken",
          detail: err.message,
        });
        return;
      }
      const version = String(stdout).trim().split("\n").pop() || "";
      resolve({ ok: true, source: rt.source, version, versionOk: piVersionOk(version), reason: "", detail: "" });
    });
  });
  return versionCache;
}

/* The one sentence a person sees when the assistant cannot take a seat. It says where the fix is
   before it says what broke; the technical detail belongs in Settings ▸ Diagnostics, not in a toast. */
export function seatMessage(status) {
  if (status.reason === "assistant_version") {
    return "the assistant this build expects is a different version — open Settings ▸ Diagnostics and choose re-fetch the assistant";
  }
  if (status.reason === "assistant_missing") {
    return "this copy of the app has no assistant inside it — open Settings ▸ Diagnostics and choose re-fetch the assistant";
  }
  return "the assistant would not start — open Settings ▸ Diagnostics and choose re-fetch the assistant";
}

export async function piStatus({ refresh = false } = {}) {
  const v = await piVersion({ refresh });
  if (!v.ok) {
    return {
      ...v,
      ready: false,
      hint:
        v.source === "system"
          ? "there is no bundled copy and no pi on PATH — the app was built without one, or this is a dev checkout that never ran npm run fetch:pi"
          : v.source === "override"
            ? `DESKWORK_PI_BIN points at something that does not run (${v.detail})`
            : "the copy that is here did not start — the repair action can fetch a fresh one",
    };
  }
  if (!v.versionOk) {
    return {
      ...v,
      ready: false,
      reason: "assistant_version",
      hint: `this app is built for pi ${PI_MIN} up to ${PI_MAX_EXCLUSIVE}; ${v.version} answered instead`,
    };
  }
  return { ...v, ready: true, hint: "" };
}

export async function ensurePiHome() {
  // Isolated PI_CODING_AGENT_DIR: our own settings (no user packages like the
  // MCP adapter), sessions stored locally, auth/models symlinked from the
  // user's pi install so credentials stay out of our repo and env.
  await fs.mkdir(PI_HOME, { recursive: true });
  const userDir = path.join(os.homedir(), ".pi/agent");
  for (const f of ["auth.json", "models.json", "models-store.json"]) {
    try {
      const target = path.join(userDir, f);
      await fs.access(target);
      const ours = path.join(PI_HOME, f);
      try {
        await fs.lstat(ours);
      } catch {
        await fs.symlink(target, ours);
      }
    } catch {}
  }
  let settings = null;
  try {
    settings = JSON.parse(await fs.readFile(path.join(userDir, "settings.json"), "utf8"));
  } catch {}
  try {
    await fs.access(path.join(PI_HOME, "settings.json"));
  } catch {
    const ours = {
      defaultProvider: settings?.defaultProvider || "anthropic",
      defaultModel: settings?.defaultModel || "claude-sonnet-4-20250514",
      defaultThinkingLevel: "low",
      quietStartup: true,
      theme: "dark",
    };
    await fs.writeFile(path.join(PI_HOME, "settings.json"), JSON.stringify(ours, null, 2));
  }
  return PI_HOME;
}

export async function hasDir(p) {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/* The environment a seated pi gets: the allow-list and nothing else, so a stray secret in the
   server's env cannot leak into a prompt or a `bash` call. `desk` is omitted on purpose for the
   side chat — see server/chat-prompt.md for what that buys and what it does not.

   Computer Use travels two ways, because it has to be believed in two places:
     · DESKWORK_COMPUTER_USE is what the seated extension reads to decide whether a `bash` call that
       names the driver is refused (server/deskwork.ts) — the child cannot change its own permission,
       because the value is fixed at spawn like the model is
     · the driver's own directory goes on PATH whether the switch is on or off. A Dock-launched
       server inherits a PATH with no ~/.local/bin in it, and when the switch is off the assistant
       should meet the guard's sentence — "Computer Use is switched off" — not a `command not found`
       that sends it hunting for another way in.
*/
export async function piEnv({ apiBase, apiToken, desk, computerUse = false } = {}) {
  const home = await ensurePiHome();
  const env = {};
  for (const k of ENV_ALLOW) if (process.env[k]) env[k] = process.env[k];
  env.PI_CODING_AGENT_DIR = home;
  // which server owns this desk, and which desk it is: the desk skill's helper reads these
  // instead of guessing a port, so it can never write into a desk the human is not looking at
  if (apiBase) env.DESKWORK_API = apiBase;
  if (apiToken) env.DESKWORK_API_TOKEN = apiToken; // the desk's own token — the helper and curl both use it
  if (desk) env.DESKWORK_DESK = desk;
  env.DESKWORK_COMPUTER_USE = computerUse ? "on" : "off";
  try {
    const dir = await cuaDriverBinDir();
    if (dir) {
      const onPath = String(env.PATH || "").split(path.delimiter).filter(Boolean);
      if (!onPath.includes(dir)) env.PATH = [dir, ...onPath].join(path.delimiter);
    }
  } catch { /* a PATH this wide is not worth failing a spawn over */ }
  return env;
}

export function spawnRpc({ args, cwd, env }) {
  const rt = piRuntime();
  const proc = spawn(rt.cmd, [...rt.baseArgs, ...args], { cwd, env: { ...env, ...rt.env }, stdio: ["pipe", "pipe", "pipe"] });
  /* A spawn that never starts (pi missing from PATH, say) emits 'error' — and an unlistened
     'error' event is a process-fatal uncaught exception that would take the whole server down.
     This net keeps the server alive; callers add their own listener to tell the human. */
  proc.on("error", (err) => console.error(`[deskwork] seating pi failed (${rt.source}):`, err.message));
  return proc;
}

/* stdout, framed. pi writes one JSON object per line; a partial line is not an event, and a line
   that is not JSON is not either. Returns nothing — the caller owns the process and its state. */
export function onRpcLines(proc, onLine) {
  const decoder = new StringDecoder("utf8");
  let buf = "";
  proc.stdout.on("data", (chunk) => {
    buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      let line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line.trim()) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      try { onLine(ev); } catch (e) { console.error("[deskwork] handler error", e); }
    }
  });
}

/* SIGTERM, then SIGKILL three seconds later if it is still there. The caller nulls its own
   reference first, so an intentional kill does not look like a crash to whoever is watching. */
export function killRpc(proc) {
  try { proc.kill("SIGTERM"); } catch {}
  setTimeout(() => { try { proc.kill("SIGKILL"); } catch {} }, 3000);
}

/* pi keeps each conversation in <sessionsDir>/<sanitised-cwd>/<timestamp>_<sessionId>.jsonl. That
   file *is* its memory, so forgetting means moving it out of reach — into a sibling folder rather
   than into the workspace, where the next (amnesiac) assistant could simply read it back. */
export async function sessionFilesFor(sessionId, sessionsDir = SESSIONS) {
  if (!sessionId) return [];
  const suffix = `_${sessionId}.jsonl`;
  const found = [];
  const queue = [sessionsDir];
  for (let depth = 0; depth < 4 && queue.length; depth++) {
    for (const dir of queue.splice(0, queue.length)) {
      let ents = [];
      try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) queue.push(abs);
        else if (e.isFile() && e.name.endsWith(suffix)) found.push(abs);
      }
    }
  }
  return found;
}

/* Move a conversation's session files out of pi's reach. The caller names the destination in full
   (the desk and the chat keep different piles) and the tree to search, because a chat's sessions do
   not live under server/pi-home at all. */
export async function setSessionAside(sessionId, destDir, sessionsDir = SESSIONS) {
  const moved = [];
  for (const file of await sessionFilesFor(sessionId, sessionsDir)) {
    const to = path.join(destDir, path.basename(file));
    try {
      await fs.mkdir(destDir, { recursive: true });
      await fs.rename(file, to);
      moved.push(to);
    } catch (e) {
      console.error(`[deskwork] could not set the session aside: ${e.message}`);
    }
  }
  return moved;
}
