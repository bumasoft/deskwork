/* ---------------- the assistant's browser: dev-browser on this machine ----------------
   Why this exists: DeskWork's assistant can run a browser and look at what it did — navigate,
   snapshot the accessibility tree, click by ref, screenshot, verify. That is `dev-browser`, a
   separate program (github.com/sawyerhood/dev-browser), not a dependency of this app.

   Three things this file owns:
     · knowing whether the CLI is here *and usable*, which is more than "a file exists": the
       version matters, because 0.2.x speaks a different API from 1.x and the bundled skill is
       written against 1.x
     · installing it when the human (or the assistant) asks — one job, one log, exactly the
       command shown before it is run
     · what it needs that is not itself: a Chrome to drive

   Nothing here installs on its own. whisper.cpp bootstraps at boot because dictation is a
   feature the human presses without thinking about; a browser CLI is only wanted the moment
   someone asks for browser work, so it is installed on demand — from the Settings panel, or by
   the assistant through POST /api/tools/install when it first needs one. That was the human's
   call, and it is the reason there is no bootstrapOnBoot() in this file.

   Whisper's shape is deliberate here (see server/tooljob.js): status() carries the install job,
   so the panel can poll one endpoint and never track progress in its own memory.
*/
import { realpath, readFile, readdir, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";

const execFileP = promisify(execFile);
import { makeJob, canRun, hasCommand, binDirs } from "./tooljob.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const BIN = "dev-browser";
// The major version the bundled skill's examples are written against. 0.2.x is a different world
// (QuickJS helpers, snapshotForAI, page.cua), so "installed" and "usable here" are separate answers.
const SKILL_MAJOR = 1;
// npm's `latest` tag is still the 0.2 line; the 1.x line the README and the bundled skill speak is
// published under `next`. The channel is pinned here rather than left to `latest`, and
// DESKWORK_BROWSER_VERSION says what a click installs, so a stable 1.x release is a one-line change.
const CHANNEL = process.env.DESKWORK_BROWSER_VERSION || "next";
const SPEC = `${BIN}@${CHANNEL}`;
const STATE_DIR = process.env.DEV_BROWSER_HOME || path.join(os.homedir(), ".dev-browser");
const job = makeJob("browser");
const log = job.note;

/* The 1.x state directory is DEV_BROWSER_HOME (default ~/.dev-browser/v1); the old 0.2 state sat
   one level up, which is how you can tell an installation from an upgrade at a glance. */
function stateRoot() {
  const v1 = process.env.DEV_BROWSER_HOME ? STATE_DIR : path.join(STATE_DIR, "v1");
  return { home: STATE_DIR, v1 };
}

/* ---- where the binary could be ----
   `npm install -g` writes into whatever prefix npm is configured with, which is often *not* the
   prefix some earlier CLI was installed under (nvm, mise, a user prefix, a Dock-launched server
   with a two-entry PATH). So finding the binary and knowing where an install would put it are
   two separate questions, and the panel says which is which. */
async function askQuiet(cmd, args, timeout = 6000) {
  try {
    const { stdout } = await execFileP(cmd, args, { timeout });
    return String(stdout).trim() || null;
  } catch { return null; }
}
/* Ask each package manager where its own global bin is — queried, never guessed. The whole point
   is that one machine can hold a binary installed under a prefix npm no longer uses. */
async function globalBinDirs() {
  const out = [];
  if (await hasCommand("npm")) {
    const prefix = await askQuiet("npm", ["config", "get", "prefix"]);
    if (prefix && path.isAbsolute(prefix)) out.push(path.join(prefix, "bin"));
  }
  if (await hasCommand("pnpm")) {
    const dir = await askQuiet("pnpm", ["bin", "-g"]);
    if (dir && path.isAbsolute(dir)) out.push(dir);
  }
  if (await hasCommand("bun")) {
    const dir = await askQuiet("bun", ["pm", "-g", "bin"]);
    if (dir && path.isAbsolute(dir)) out.push(dir);
  }
  return out;
}

/* One binary per machine is the tidy case. A node user with nvm, or a mise shim, or a prefix that
   changed its mind, can hold dev-browser in two places at once — and then "is it installed?" is the
   wrong question; "which one answers first, and what version is it?" is the right one. So the probe
   collects every candidate and picks the newest, rather than trusting directory order. */
async function allBins() {
  const wanted = process.env.DESKWORK_BROWSER_BIN;
  if (wanted) return (await canRun(wanted)) ? [{ path: wanted, version: await versionOf(wanted) }] : []; // an explicit path that does not run is an answer, not a hint
  const hits = [];
  for (const dir of await binDirs(await globalBinDirs())) {
    const p = path.join(dir, BIN);
    if (await canRun(p)) hits.push(p);
  }
  const seen = new Set();
  const out = [];
  for (const p of hits) {
    let key = p;
    try { key = await realpath(p); } catch { /* keep the path we were given */ }
    if (seen.has(key)) continue; // two symlinks to one binary is one install, not two
    seen.add(key);
    out.push({ path: p, version: await versionOf(p) });
  }
  return out;
}
function isNewer(a, b) {
  const pa = String(a || "").split(".").map(Number);
  const pb = String(b || "").split(".").map(Number);
  if (!pa.length || pa.some(Number.isNaN)) return false; // an unknown version never wins
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}
async function findBins() {
  const bins = await allBins();
  let best = null;
  for (const b of bins) if (!best || isNewer(b.version, best.version)) best = b;
  return { list: bins, best };
}
async function findBin() {
  const { best } = await findBins();
  return best ? best.path : null;
}

/* ---- which version is it, when the binary may not know ----
   0.2.x has no version flag at all (`--version` and `-V` both error), so the version comes from
   the package.json the npm install left next to the binary. Only if that fails do we ask the
   binary — 1.x answers `-V`. */
const verCache = new Map(); // bin -> version (the answer never changes while the file is there)
async function packageVersion(bin) {
  let real = bin;
  try { real = await realpath(bin); } catch { /* a copy we cannot resolve; the given path still works */ }
  let dir = path.dirname(real);
  for (let up = 0; up < 5 && dir && dir !== path.sep; up++) {
    try {
      const pkg = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8"));
      if (pkg.name === BIN && pkg.version) return String(pkg.version);
    } catch { /* not the package directory, keep walking up */ }
    dir = path.dirname(dir);
  }
  return null;
}
async function versionOf(bin) {
  if (!bin) return null;
  if (verCache.has(bin)) return verCache.get(bin);
  let v = await packageVersion(bin);
  if (!v) {
    const r = await job.runStep(BIN, ["-V"], { timeout: 8000 });
    const m = String(r.tail || "").match(/(\d+\.\d+\.\d+)/);
    if (r.code === 0 && m) v = m[1];
  }
  verCache.set(bin, v);
  return v;
}
function majorOf(v) {
  const m = /^\d+/.exec(String(v || ""));
  return m ? Number(m[0]) : null;
}

/* ---- the browser it drives ----
   dev-browser looks for Chrome in this order (docs/help.md, `help config`); the same list is
   checked here so the panel can promise "no Chrome download needed" honestly, or say a ~150 MB
   download is what the button will do. */
const SYSTEM_CHROME = {
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "~/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ],
  linux: ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/google/chrome/chrome"],
  other: [],
};
async function readConfig() {
  const { v1 } = stateRoot();
  for (const p of [path.join(v1, "config.json"), path.join(STATE_DIR, "config.json")]) {
    try { return JSON.parse(await readFile(p, "utf8")); } catch { /* next */ }
  }
  return null;
}
async function chromeInfo() {
  const found = { path: null, source: null };
  const list = [];
  if (process.env.DEV_BROWSER_CHROME) list.push([process.env.DEV_BROWSER_CHROME, "DEV_BROWSER_CHROME"]);
  const cfg = await readConfig();
  if (cfg?.chrome) list.push([cfg.chrome, "config.json"]);
  const { v1 } = stateRoot();
  list.push([path.join(v1, "chrome"), "dev-browser install"]);
  for (const p of SYSTEM_CHROME[process.platform] || SYSTEM_CHROME.linux) {
    list.push([p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p, "system"]);
  }
  for (const [p, source] of list) {
    if (!p) continue;
    try {
      const s = await stat(p);
      // the v1 `chrome` entry is a directory (Chrome for Testing's payload); it only counts when it is not an empty leftover
      if (s.isDirectory()) {
        const who = await readdir(p).catch(() => ["x"]);
        if (!who.length) continue;
      }
      found.path = p;
      found.source = source;
      break;
    } catch { /* next */ }
  }
  if (!found.path) {
    // last resort: a browser reachable as a bare command (Linux boxes and hand-linked installs)
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
      if (await hasCommand(name)) { found.path = name; found.source = "PATH"; break; }
    }
  }
  return { present: !!found.path, path: found.path, source: found.source };
}

/* ---- what the panel asks for ---- */
export async function status() {
  const { list, best } = await findBins();
  const bin = best ? best.path : null;
  const version = best ? best.version : null;
  const major = majorOf(version);
  const tooOld = !!bin && major !== null && major < SKILL_MAJOR;
  const chrome = await chromeInfo();
  const pm = await packageManager();
  const canInstall = !!pm;
  return {
    id: "dev-browser",
    // "ready" means: usable by the bundled skill, which means 1.x *and* a Chrome to drive
    ready: !!bin && !tooOld && chrome.present,
    binary: bin || null,
    version,
    tooOld,
    minMajor: SKILL_MAJOR,
    channel: CHANNEL,
    spec: SPEC,
    chrome,
    state: stateRoot(),
    installs: list.map((b) => ({ path: b.path, version: b.version })), // more than one means the machine has two node prefixes
    install: { ...job.view(), log: job.job.log.slice(-40) },
    can: { install: canInstall, via: pm ? pm.cmd : null, spec: SPEC, chrome: canInstall },
    env: { bin: process.env.DESKWORK_BROWSER_BIN || null, version: process.env.DESKWORK_BROWSER_VERSION || null },
    docs: "https://github.com/sawyerhood/dev-browser",
  };
}

/* The first package manager that can install a global binary. bun and pnpm are listed after npm
   because `npm install -g` is what the CLI's own README leads with. The fix is what to try when the
   package installed but its release binary did not appear: some package managers block lifecycle
   scripts, and that postinstall is what fetches the binary. */
async function packageManager() {
  const cands = [
    { cmd: "npm", args: ["install", "-g", SPEC], fix: ["rebuild", "-g", BIN] },
    { cmd: "bun", args: ["add", "-g", SPEC], fix: ["pm", "-g", "trust", BIN] },
    { cmd: "pnpm", args: ["add", "-g", SPEC], fix: null },
  ];
  for (const c of cands) if (await hasCommand(c.cmd)) return c;
  return null;
}

/* ---- the install, in the order of what it needs to be ----
   CLI first; Chrome only if none is installed, because that download is ~150 MB and a machine
   with Chrome already on it should never see it. `opts.cliOnly` refuses the download even then,
   and `opts.chrome` asks for it even when a Chrome was found (the human may want the pinned one). */
export async function install(opts = {}) {
  const started = await job.start(({ step, note, runStep }) => runInstall(step, note, runStep, opts));
  return { started, already: !started };
}

async function runInstall(step, note, runStep, opts = {}) {
  step("find");
  let { best } = await findBins();
  let bin = best ? best.path : null;
  let version = best ? best.version : null;
  // "it is here" is not "it is usable": an old 0.2 binary is a reason to install, not to stop
  const tooOld = !!bin && majorOf(version) !== null && majorOf(version) < SKILL_MAJOR;
  const needCli = !bin || tooOld || opts.force === true;

  if (!needCli) note(`${BIN} is already here: ${bin}${version ? ` (${version})` : ""}`);

  if (needCli) {
    step("install CLI");
    const pm = await packageManager();
    if (!pm) {
      throw new Error(`no way to install it here: npm, bun and pnpm were all missing. Install it yourself (npm install -g ${BIN}) and point DESKWORK_BROWSER_BIN at the binary.`);
    }
    note(tooOld
      ? `${BIN} ${version} is here, and the skill needs ${SKILL_MAJOR}.x — installing ${SPEC} over it with ${pm.cmd}`
      : `${BIN} is missing — ${pm.cmd} is here, so this is one command`);
    const r = await runStep(pm.cmd, pm.args, { timeout: 600000 });
    if (r.error) throw new Error(`${pm.cmd} could not run: ${r.error}`);
    if (r.code) throw new Error(`${pm.cmd} ${pm.args.join(" ")} stopped (exit ${r.code}) — the log above says why; a global install into a system prefix needs that prefix to be writable`);
    verCache.clear(); // something on disk changed; every cached answer is suspect now
    bin = await findBin();
    if (!bin && pm.fix) {
      // npm's postinstall downloads the release binary; a package manager that blocks lifecycle
      // scripts installs the wrapper and nothing else. One rebuild before blaming the install.
      step("unblock install script");
      note("installed, but the binary it downloads is not there — the package manager probably blocked its install script");
      await runStep(pm.cmd, pm.fix, { timeout: 300000 });
      bin = await findBin();
    }
    if (!bin) {
      throw new Error(`${pm.cmd} reported success but no ${BIN} could be found — its global bin is probably not on this server's PATH; set DESKWORK_BROWSER_BIN to the binary's path. If the log above mentions install scripts, run \`${pm.cmd} install -g --allow-scripts=${BIN} ${SPEC}\``);
    }
    version = await versionOf(bin);
  }

  step("Chrome");
  let chrome = await chromeInfo();
  if ((!chrome.present || opts.chrome) && opts.cliOnly !== true) {
    if (chrome.present) note("a Chrome is here; the button asked for dev-browser's own copy, so downloading Chrome for Testing (~150 MB)");
    else note("no Chrome found — dev-browser install downloads Chrome for Testing (~150 MB) into " + stateRoot().v1);
    const r = await runStep(BIN, ["install"], { timeout: 1800000 });
    if (r.code) throw new Error(`the browser download stopped (exit ${r.code}) — the log above says why`);
    chrome = await chromeInfo();
  } else if (!chrome.present) {
    note("no Chrome on this machine and CLI-only was asked for — set DEV_BROWSER_CHROME to a browser before the assistant can drive one");
  } else {
    note(`a browser is already here (${chrome.source}): ${chrome.path}`);
  }

  step("verify");
  const ok = await findBin();
  if (ok) verCache.delete(ok); // the file changed under us; the cached answer is not the new one
  const v = ok ? await versionOf(ok) : null;
  if (!ok) throw new Error(`installed, but ${BIN} could not be found afterwards`);
  if (majorOf(v) !== null && majorOf(v) < SKILL_MAJOR) {
    throw new Error(`${BIN} ${v || "(version unknown)"} is what ended up installed, and the skill needs ${SKILL_MAJOR}.x — ${SPEC} was asked for; the log above says which package manager ran`);
  }
  if (!chrome.present) throw new Error("the CLI is installed but no Chrome was found — the assistant cannot drive a browser that is not there");
  // a real round trip: `status` starts the daemon without launching a browser, so this proves
  // the binary can talk to itself and nothing more was promised than that
  const smoke = await runStep(BIN, ["status"], { timeout: 60000 });
  if (smoke.error) throw new Error(`the CLI would not run: ${smoke.error}`);
  note(`ready: ${ok}${v ? ` (${v})` : ""} driving ${chrome.path}`);
}

export const paths = { STATE_DIR, BIN, SKILL_MAJOR, SPEC };
