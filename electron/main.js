/* DeskWork desktop shell — Electron's main process.
   It owns exactly two things: seating the web server as a child process, and opening a window
   on it. Everything the app does is still done by the same zero-dependency server the web
   version runs; the shell adds no features, it just gives the desk a dock icon and a window.

   Dev:   npm run app:start   → runs against the repo's own workspaces/, logs/ … as usual
   Build: npm run app:dist    → dist/DeskWork-<version>-arm64.dmg

   Writable state (workspaces/, logs/, models/, vendor/, server/pi-home/) is redirected to the
   user's Application Support folder via DESKWORK_DATA — see the note in server/store.js. */

import { app, BrowserWindow, dialog, shell } from "electron";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer as netServer } from "node:net";
import { createWriteStream, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const execFileP = promisify(execFile);

const APP_ROOT = path.resolve(import.meta.dirname, ".."); // repo in dev, Resources/app packaged
const SERVER_ENTRY = path.join(APP_ROOT, "server/server.js");
const READY_TIMEOUT = 15_000;

let server = null;
let win = null;
let serverLog = null;
let quitting = false;
const stderrTail = []; // last few server error lines, for the crash dialog

/* GUI apps on macOS get a stub PATH (/usr/bin:/bin:…) — the assistants seat `pi` and shell out
   to `git`, so the child needs the PATH the human's shells actually have. Two sources, because
   neither alone is enough: a login shell misses what .zshrc adds (nvm init lives there, and pi
   is installed under a version manager), and an interactive shell can print stray output around
   the answer — hence the marker. Version-manager bin dirs are also probed directly, so a shell
   whose rc files fail entirely still yields a PATH where `pi` (and the `node` its shebang needs)
   can be found. */
const PATH_MARKER = "__DESKWORK_PATH__";

async function shellPath(flag) {
  try {
    const { stdout } = await execFileP("/bin/zsh", [flag, `printf '${PATH_MARKER}%s' "$PATH"`], { timeout: 7000 });
    const line = stdout.split("\n").map((l) => l.trim()).filter((l) => l.startsWith(PATH_MARKER)).pop();
    return line ? line.slice(PATH_MARKER.length) : "";
  } catch {
    return "";
  }
}

function probedDirs() {
  const home = os.homedir();
  const dirs = [
    "/opt/homebrew/bin", "/usr/local/bin", "/usr/local/sbin",
    path.join(home, ".local/bin"), path.join(home, "bin"),
    path.join(home, ".volta/bin"),
  ];
  // nvm-style layouts: every installed version's bin (pi may live under any of them)
  for (const root of [path.join(home, ".nvm/versions/node"), path.join(home, ".reflex/.nvm/versions/node")]) {
    try {
      for (const v of readdirSync(root)) dirs.push(path.join(root, v, "bin"));
    } catch { /* no such manager — fine */ }
  }
  return dirs.filter((d) => { try { return statSync(d).isDirectory(); } catch { return false; } });
}

async function discoverPath() {
  const [login, interactive] = await Promise.all([shellPath("-lc"), shellPath("-ic")]);
  const seen = new Set();
  return [interactive, login, process.env.PATH, probedDirs().join(path.delimiter)]
    .flatMap((p) => String(p || "").split(path.delimiter))
    .filter((p) => p && !seen.has(p) && seen.add(p))
    .join(path.delimiter);
}

/* 8787 when free (the port everyone knows), otherwise whatever the OS is holding open. */
function pickPort() {
  return new Promise((resolve) => {
    const probe = netServer();
    probe.once("error", () => {
      const fallback = netServer(); // let the OS choose
      fallback.once("error", () => resolve(8787)); // can't happen, but never hang the launch
      fallback.listen(0, "127.0.0.1", () => {
        const port = fallback.address().port;
        fallback.close(() => resolve(port));
      });
    });
    probe.listen(8787, "127.0.0.1", () => {
      probe.close(() => resolve(8787));
    });
  });
}

function startServer(port, childPath, dataDir) {
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1", // Electron's own binary doubles as the Node runtime — no system install needed
    DESKWORK_DATA: dataDir,
    PORT: String(port),
    PATH: childPath,
  };
  server = spawn(process.execPath, [SERVER_ENTRY], { cwd: APP_ROOT, env });
  const pipe = (stream, isErr) => stream.setEncoding("utf8").on("data", (chunk) => {
    if (serverLog) serverLog.write(chunk);
    if (isErr) {
      stderrTail.push(...chunk.split(/\r?\n/).filter(Boolean));
      while (stderrTail.length > 8) stderrTail.shift();
    }
  });
  pipe(server.stdout, false);
  pipe(server.stderr, true);
  server.once("exit", (code, signal) => {
    server = null;
    if (quitting) return;
    // The server owns all the state; without it the window is a photograph. Say why, then go.
    dialog.showErrorBox(
      "DeskWork's server stopped",
      `The workspace server exited (code ${code ?? "?"}${signal ? `, ${signal}` : ""}).\n\n` +
      (stderrTail.length ? stderrTail.join("\n") + "\n\n" : "") +
      "If another DeskWork server owns this data folder, quit that one first.");
    app.quit();
  });
}

/* The window should open when the desk is actually being served, not half a second before. */
function waitReady(port, deadline = Date.now() + READY_TIMEOUT) {
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = http.get({ host: "127.0.0.1", port, path: "/", timeout: 1500 }, (res) => {
        res.resume();
        resolve();
      });
      req.once("error", retry);
      req.once("timeout", () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() > deadline) return reject(new Error("server never answered on 127.0.0.1:" + port));
      setTimeout(tryOnce, 250);
    };
    tryOnce();
  });
}

function openWindow(port) {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    title: "DeskWork",
    show: false,
    backgroundColor: "#16161a",
    webPreferences: {
      // the page stays a plain web page; the one thing it may ask the shell is where a dropped
      // file really lives (electron/preload.cjs) — a browser cannot tell it, and a dropped folder
      // must be linked in place rather than copied onto the desk
      preload: path.join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
    },
  });
  win.once("ready-to-show", () => win.show());
  // anything that means to leave the app (docs, links) belongs in the real browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  win.on("closed", () => { win = null; });
  win.loadURL(`http://127.0.0.1:${port}/`);
}

/* The app used to be called KOINWork; the rename took the Application Support folder with it
   (userData derives from the app's name). A pre-rename install kept its desks under the old
   folder — the first DeskWork boot moves the server's own state across, so a rename never reads
   as data loss. Electron's own browser storage (Cache, Cookies, Service Worker…) is left where
   it is: permissions were accepted as reset with the new bundle identity, and copying an old
   browser profile forward would quietly re-import a service worker registered by the old app.
   A pre-set DESKWORK_DATA is someone's explicit choice — never second-guessed. */
function migrateLegacyData(dataDir) {
  if (process.env.DESKWORK_DATA) return;
  const OWNED = ["workspaces", "logs", "models", "vendor", "server"];
  try {
    const legacy = path.join(path.dirname(dataDir), "KOINWork");
    if (path.basename(dataDir) !== "DeskWork") return; // only the default, rename-derived folder migrates
    for (const name of OWNED) {
      const from = path.join(legacy, name);
      const to = path.join(dataDir, name);
      try { statSync(from); } catch { continue; } // nothing of ours to move
      try {
        statSync(to);
        continue; // already here (a DeskWork desk wins — never overwrite)
      } catch { /* not here yet — safe to move */ }
      renameSync(from, to);
      console.log(`[deskwork] migrated ${name}/ from the pre-rename KOINWork folder`);
    }
  } catch (e) {
    console.error("[deskwork] legacy data migration skipped:", e.message);
  }
}

async function main() {
  // the server's writable state goes to Application Support by default; a pre-set DESKWORK_DATA
  // overrides it, which is how a test can run the real app against a throwaway data dir
  const dataDir = process.env.DESKWORK_DATA ? path.resolve(process.env.DESKWORK_DATA) : app.getPath("userData");
  migrateLegacyData(dataDir);
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(path.join(dataDir, "logs"), { recursive: true });
  serverLog = createWriteStream(path.join(dataDir, "logs", "server-child.log"), { flags: "a" });

  const port = await pickPort();
  startServer(port, await discoverPath(), dataDir);
  await waitReady(port);
  openWindow(port);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  app.whenReady().then(main).catch((err) => {
    dialog.showErrorBox("DeskWork could not start", String(err?.stack || err));
    app.quit();
  });

  app.on("window-all-closed", () => app.quit());

  app.on("before-quit", () => {
    quitting = true;
    if (server) {
      server.kill("SIGTERM");
      setTimeout(() => { try { server && server.kill("SIGKILL"); } catch { /* gone */ } }, 3000).unref();
    }
    serverLog?.end();
  });
}
