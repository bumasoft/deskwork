/* ---------------- the assistant's hands on this machine: Cua Driver ----------------
   Why this exists: Computer Use means the assistant can drive a *native* window — open an app,
   read its accessibility tree, click a named element, type, verify — instead of only reading and
   writing files. The program that does it is Cua Driver (`cua-driver`, github.com/trycua/cua):
   MIT-licensed, separate from this app, and deliberately *background* — it addresses one window
   rather than the shared cursor, so the human keeps their own mouse while the assistant works.

   Why a CLI and not MCP: `cua-driver` also speaks MCP over stdio, but pi has no MCP client, and the
   vendor's own `cua-driver mcp-config --client pi` says exactly that and hands you the CLI instead.
   One-shot commands printing JSON are already the shape the desk assistant works in, so this feature
   is a toolchain row plus a bundled skill — the dev-browser pattern, with none of the client
   machinery an MCP connection would need.

   What makes this file different from server/browser.js: this one is *gated*. Driving the human's
   real windows is a bigger permission than opening a Chrome, so one switch in Settings decides
   whether the assistant may at all, and that one switch decides three things at once:
     · the skill — `skills/computer-use` is only seated when the switch is on, so an assistant who
       was not given the capability is not even told it exists
     · the guard — server/deskwork.ts refuses a `bash` call that names `cua-driver` while the switch
       is off. A switch the assistant can step around with a shell command is not a switch
     · this file — nothing here installs, starts a daemon or asks macOS for a grant while the switch
       is off, including when the assistant itself is the one asking

   The macOS permissions themselves are never ours to take. `cua-driver permissions grant` raises the
   real Accessibility / Screen Recording dialogs; the row has a button that runs it and the human
   clicks through them. DeskWork only ever reports the answer — `permissions status` is read-only and
   by design never prompts, which is also why it answers `unknown` rather than borrowing the
   terminal's own grants when no daemon is running.

   One job, one log, the shape every toolchain reports (see server/tooljob.js), so the panel and the
   server terminal cannot disagree about which step the install is on.
*/
import { realpath, readFile, mkdir } from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";

import { readGlobalSettings, computerUseOf } from "./store.js";
import { makeJob, canRun, hasCommand, binDirs } from "./tooljob.js";

const execFileP = promisify(execFile);

const BIN = "cua-driver";
const OPEN = "/usr/bin/open"; // macOS's LaunchServices launcher — the supported way to start the app
const APP_BUNDLE = "com.trycua.driver"; // what macOS attributes Accessibility + Screen Recording to
const DOCS = "https://cua.ai/docs/reference/cua-driver/cli-reference";
const INSTALL_SH = "https://cua.ai/driver/install.sh";
const INSTALL_PS1 = "https://cua.ai/driver/install.ps1";
/* The element handles the bundled skill is written against (`element_token`, `snapshot_id`) arrived
   with 0.17, where a bare element index started failing closed instead of silently retargeting a
   reused number. Older than that is not "the same loop, other spellings" — it is a different
   contract, so the row says so rather than letting the assistant discover it mid-click. */
const MIN_VERSION = "0.17.0";
const APP_CANDIDATES = [
  "/Applications/CuaDriver.app",
  path.join(os.homedir(), "Applications", "CuaDriver.app"),
];
// off means only "DeskWork will not install or start it unprompted"; the Settings switch still decides whether the assistant may use it
const AUTOBOOT = process.env.DESKWORK_CUA_DRIVER_AUTOBOOT !== "0";

const job = makeJob("cua-driver");
const log = job.note;

/* ---- is the human allowing this at all ----
   The value lives in the global settings layer (workspaces/settings.json) and not in a desk's own:
   the binary, the daemon and the macOS grants belong to the machine, so the switch does too. */
export async function enabled() {
  return computerUseOf(await readGlobalSettings());
}

/* ---- where the binary could be ----
   The installer leaves a symlink in ~/.local/bin that resolves into /Applications/CuaDriver.app, and
   a server launched from a Dock icon has almost none of that on its PATH — so candidate directories
   are probed one by one rather than trusted from PATH (the same lesson dev-browser learned). */
async function candidates() {
  const wanted = process.env.DESKWORK_CUA_DRIVER_BIN;
  if (wanted) return (await canRun(wanted)) ? [wanted] : []; // an explicit path that cannot run is an answer, not a hint
  const hits = [];
  for (const dir of await binDirs()) {
    const p = path.join(dir, BIN);
    if (await canRun(p)) hits.push(p);
  }
  const seen = new Set();
  const out = [];
  for (const p of hits) {
    let key = p;
    try { key = await realpath(p); } catch { /* keep the path we were given */ }
    if (seen.has(key)) continue; // a symlink and the app binary it points at are one install, not two
    seen.add(key);
    out.push(p);
  }
  return out;
}

const verCache = new Map(); // bin -> version (the answer does not change while the file is there)
async function versionOf(bin) {
  if (!bin) return null;
  if (verCache.has(bin)) return verCache.get(bin);
  let v = null;
  try {
    const { stdout } = await execFileP(bin, ["--version"], { timeout: 8000 });
    const m = String(stdout).match(/(\d+\.\d+\.\d+)/);
    if (m) v = m[1];
  } catch { /* a binary that will not talk about itself is still a binary; the version stays unknown */ }
  verCache.set(bin, v);
  return v;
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
function tooOld(v) {
  // an unknown version is not assumed ancient — it is unknown, and the row says "version unknown"
  return !!v && isNewer(MIN_VERSION, v);
}
async function findBin(list = null) {
  const bins = list || (await candidates());
  let best = null;
  for (const p of bins) {
    const version = await versionOf(p);
    if (!best || isNewer(version, best.version)) best = { path: p, version };
  }
  return best;
}
async function binPathOr(bin) {
  return bin || BIN; // with no binary nothing can be asked; the probe then fails and says so
}

/* ---- what the driver says about itself ----
   On macOS one read-only command answers both questions at once: `permissions status --json` reports
   whether a daemon is answering *and*, through that daemon, whose TCC identity holds the two grants.
   Elsewhere there is no `permissions` command and `status` prints plain text. */
function permFacts(payload) {
  const out = { accessibility: null, screenRecording: null, status: null, reason: null, directCapture: null };
  if (!payload || typeof payload !== "object") return out;
  const bools = new Map(); // key -> boolean, so an exact key can be preferred over a near one
  const strs = new Map();
  const walk = (o, depth) => { // tolerant on purpose: the field names are the vendor's and they have moved before
    if (!o || typeof o !== "object" || depth > 2) return;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "boolean") bools.set(k, v);
      else if (typeof v === "string") strs.set(k, v);
      else if (typeof v === "number" && k === "pid") strs.set("__pid", String(v));
      if (v && typeof v === "object") walk(v, depth + 1);
    }
  };
  walk(payload, 0);
  // `screen_recording` is the grant; `screen_recording_capturable` is a separate, opt-in probe that
  // stays null unless someone ran it — never let the near neighbour answer for the grant
  out.accessibility = pick(bools, /^accessib/i);
  out.screenRecording = pick(bools, /^screen_recording$/i) ?? pick(bools, /^screen_recording(_capturable)?$/i);
  out.status = strs.get("status") || null;
  out.reason = strs.get("reason") || strs.get("detail") || strs.get("message") || null;
  const dc = strs.get("direct_capture_status");
  out.directCapture = dc && dc !== "not_checked" ? dc : null;
  out.daemonPid = strs.has("__pid") ? strs.get("__pid") : null;
  return out;
}
function pick(map, re) {
  for (const [k, v] of map) if (re.test(k)) return v;
  return null;
}

async function driverProbe(bin) {
  const NONE = { daemon: { running: false, detail: "nothing installed" }, permissions: { state: "missing-binary", reason: null } };
  if (!bin) return NONE;
  if (process.platform === "darwin") {
    let payload = null, failed = null;
    try {
      const { stdout } = await execFileP(bin, ["permissions", "status", "--json"], { timeout: 12000 });
      try { payload = JSON.parse(String(stdout)); } catch { failed = "the driver answered something that was not JSON"; }
    } catch (e) { failed = String(e.message || e); }
    const facts = permFacts(payload);
    /* Two shapes, and only one of them says so out loud: with no daemon the answer is
       {daemon_running:false, status:"unknown", reason:…}, while with one the answer carries the
       booleans and a `source` block and never repeats daemon_running. Either is enough to tell the
       two apart — and "unknown", not "denied", is the honest word when nothing answered. */
    const running = payload?.daemon_running === true
      || (facts.accessibility !== null && facts.screenRecording !== null)
      || !!facts.daemonPid;
    let state = "unknown";
    if (running && facts.accessibility === true && facts.screenRecording === true) state = "granted";
    else if (running && (facts.accessibility === false || facts.screenRecording === false)) state = "missing";
    const tail = facts.directCapture ? ` (direct capture: ${facts.directCapture})` : "";
    return {
      daemon: { running, detail: running ? (facts.daemonPid ? `pid ${facts.daemonPid}` : "answering") : String(facts.reason || payload?.status || failed || "not running") },
      permissions: { state, accessibility: facts.accessibility, screenRecording: facts.screenRecording, reason: facts.reason ? `${facts.reason}${tail}` : tail ? tail.trim().replace(/^\(/, "") : null },
    };
  }
  let running = false, detail = null;
  try {
    const { stdout } = await execFileP(bin, ["status"], { timeout: 10000 });
    const text = String(stdout).trim();
    running = !!text && !/not running|not installed|no daemon/i.test(text);
    detail = text.split("\n").filter(Boolean).slice(-1)[0] || null;
  } catch (e) { detail = String(e.message || e); }
  return { daemon: { running, detail }, permissions: { state: "not-applicable", reason: "cua-driver reports OS grants on macOS only" } };
}

async function appInfo() {
  if (process.platform !== "darwin") return { present: false, path: null, bundleId: APP_BUNDLE };
  for (const p of APP_CANDIDATES) {
    try {
      await readFile(path.join(p, "Contents", "Info.plist"));
      return { present: true, path: p, bundleId: APP_BUNDLE };
    } catch { /* next candidate */ }
  }
  return { present: false, path: null, bundleId: APP_BUNDLE };
}

/* The vendor's own skill pack, if the human ever ran `cua-driver skills install`. DeskWork does not
   install it — that command links the pack into *other* agents' skill directories (Claude Code,
   Codex, Hermes …), which is nobody's business here but the human's. When it happens to be present it
   is the best reference there is, so skills/computer-use tells the assistant to read it from there. */
async function vendorSkill(bin) {
  try {
    const { stdout } = await execFileP(binPathOr(bin), ["skills", "path"], { timeout: 8000 });
    const p = String(stdout).trim().split("\n").filter(Boolean).slice(-1)[0] || null;
    if (!p) return { installed: false, path: null };
    try { await readFile(path.join(p, "SKILL.md")); return { installed: true, path: p }; }
    catch { return { installed: false, path: null }; } // `skills path` prints a location that holds no pack yet
  } catch { return { installed: false, path: null }; }
}

async function installerInfo() {
  if (process.platform === "win32")
    return { install: false, why: `DeskWork does not run the PowerShell installer — install it yourself: irm ${INSTALL_PS1} | iex, then this row will find the binary` };
  const curl = await hasCommand("curl");
  const bash = await canRun("/bin/bash");
  return {
    install: !!(curl && bash),
    why: !curl ? "there is no curl on this machine to fetch the installer with" : !bash ? "there is no /bin/bash to run the installer with" : null,
    via: "/bin/bash",
    spec: INSTALL_SH,
  };
}

/* ---- what the panel asks for ---- */
export async function status() {
  const on = await enabled();
  const list = await candidates();
  const best = await findBin(list);
  const bin = best ? best.path : null;
  const version = best ? best.version : null;
  const stale = tooOld(version);
  const app = await appInfo();
  const probe = await driverProbe(bin);
  const skill = bin ? await vendorSkill(bin) : { installed: false, path: null };
  const can = await installerInfo();
  can.grant = process.platform === "darwin" && !!bin;
  const usable = !!bin && !stale && probe.daemon.running && ["granted", "not-applicable"].includes(probe.permissions.state);
  return {
    id: "cua-driver",
    /* "ready" is the whole chain, switch included: allowed, installed, current, a daemon answering,
       and the two macOS grants in place. Anything short of that and the assistant cannot drive a
       window, whatever the individual parts say. `usable` is the same without the switch, so the row
       can tell "the driver is fine, you turned it off" apart from "the driver is not usable". */
    ready: on && usable,
    enabled: on,
    usable,
    binary: bin,
    version,
    tooOld: stale,
    minVersion: MIN_VERSION,
    app,
    daemon: probe.daemon,
    permissions: probe.permissions,
    skill,
    installs: list.map((p) => ({ path: p, version: best && best.path === p ? best.version : null })),
    install: { ...job.view(), log: job.job.log.slice(-40) },
    can,
    env: {
      bin: process.env.DESKWORK_CUA_DRIVER_BIN || null,
      version: process.env.DESKWORK_CUA_DRIVER_VERSION || null,
      channel: process.env.DESKWORK_CUA_DRIVER_CHANNEL || null,
      autoboot: AUTOBOOT,
    },
    docs: DOCS,
  };
}

/* ---- the daemon ----
   macOS attributes Accessibility and Screen Recording to a responsible app identity, so the
   supported way to run the daemon is the app bundle itself, launched in the background through
   LaunchServices: `-g` never brings it forward, `-n` allows a second instance beside whatever the
   human has open. Starting a raw `cua-driver serve` outside the bundle is explicitly unsupported by
   the vendor — no stable bundle identity, so no grant that sticks. Elsewhere `serve` is started
   directly, best-effort. */
async function startDaemon({ note = log } = {}) {
  if (process.platform === "darwin") {
    const app = await appInfo();
    if (!app.present)
      throw new Error("CuaDriver.app is not installed, and on macOS the daemon must run as that app for its permissions to belong to it — install Cua Driver first");
    if (!(await canRun(OPEN)))
      throw new Error(`no ${OPEN} to launch CuaDriver.app with — start the driver yourself: open -n -g -a CuaDriver --args serve`);
    const r = await job.runStep(OPEN, ["-n", "-g", "-a", app.path, "--args", "serve"], { timeout: 60000 });
    if (r.code) throw new Error(`macOS would not start CuaDriver.app (exit ${r.code}) — the log above says why`);
  } else {
    const bin = await findBin();
    const child = spawn(binPathOr(bin ? bin.path : null), ["serve"], { detached: true, stdio: "ignore" });
    child.unref();
    note(`started cua-driver serve (pid ${child.pid})`);
    if (process.platform === "linux")
      note("on Linux the driver needs an AT-SPI accessibility bus and an X11/XWayland display — a headless session has neither");
  }
  /* A cold `open -a` is not instant: the app has to be spawned, register, and open its socket, and
     on a busy laptop that is seconds, not milliseconds. Giving up at ten would report "failed" for a
     launch that succeeded — the log the human reads must not lie about that. */
  for (let i = 0; i < 80; i++) {
    const bin = await findBin();
    const probe = await driverProbe(bin ? bin.path : null);
    if (probe.daemon.running) return probe.daemon; // callers hold the daemon half: {running, detail}
    if (i === 20) note("CuaDriver is launching; waiting for its socket\u2026");
    await new Promise((r) => setTimeout(r, 500));
  }
  return { running: false, detail: "still not answering after 40 seconds of waiting" };
}

/* ---- install / start / grant, all through the one job the panel watches ----
   `opts` picks which job, and every button on the row says which it is asking for:
     {}                      install the driver and keep it running (the Install button)
     { daemon: true }        only make sure a daemon is answering (the start button)
     { grant: true }         only ask macOS for the two grants (the grant button; macOS)
   While the Settings switch is off none of them run, whoever is asking — that refusal is the third
   thing the switch decides, and it is why an assistant cannot install its own way into the desktop.
*/
export async function install(opts = {}) {
  if (!(await enabled())) {
    throw Object.assign(
      new Error("Computer Use is switched off: Settings ▸ Computer Use decides whether anything on this machine may be driven, so DeskWork will not install, start or grant the driver while it is off"),
      { status: 409 }, // a stale page or an ambitious assistant is a refusal, not a server fault
    );
  }
  const started = await job.start(({ step, note, runStep }) => runJob(step, note, runStep, opts));
  return { started, already: !started };
}

async function runJob(step, note, runStep, opts = {}) {
  const found = await findBin();

  if (opts.grant === true) {
    if (process.platform !== "darwin") throw new Error("cua-driver only reports and requests OS permissions on macOS");
    if (!found) throw new Error("Cua Driver is not installed, so there is nothing for macOS to grant permissions to");
    step("grant permissions");
    note("this is the documented way to ask: CuaDriver is launched through LaunchServices so the dialogs belong to it (com.trycua.driver) rather than to a terminal. Click the dialogs macOS shows — this waits for you");
    const r = await runStep(found.path, ["permissions", "grant"], { timeout: 900000 });
    if (r.code) throw new Error(`the permission grant did not finish (exit ${r.code}) — the log above says why`);
    const after = await driverProbe(found.path);
    note(`macOS now says: ${after.permissions.state}${after.permissions.reason ? ` — ${after.permissions.reason}` : ""}`);
    if (after.permissions.state !== "granted")
      throw new Error(`macOS still says ${after.permissions.state} — Accessibility and Screen Recording belong to Cua Driver in System Settings ▸ Privacy & Security, and it must be granted there before the assistant can drive a window`);
    return;
  }

  if (opts.daemon === true) {
    if (!found) throw new Error("Cua Driver is not installed — switch Computer Use on and press install first");
    step("start driver");
    const before = await driverProbe(found.path);
    if (before.daemon.running) {
      note(`a daemon is already answering (${before.daemon.detail}); starting another would only put a second one beside it`);
      return;
    }
    const probe = await startDaemon({ note });
    if (!probe.running) throw new Error(`the driver would not answer after being started${probe.detail ? ` — ${probe.detail}` : ""}`);
    const perms = (await driverProbe(found.path)).permissions.state;
    note(`the driver is up${perms === "granted" ? ", and macOS says its permissions are in place" : perms === "missing" ? ", but macOS has not granted it Accessibility / Screen Recording yet" : ", and what macOS thinks of its permissions is still unknown"}`);
    return;
  }

  step("install driver");
  const need = !found || tooOld(found.version);
  if (!need) {
    note(`cua-driver ${found.version || "version unknown"} is already here: ${found.path} — only what is missing gets done`);
  } else {
    const can = await installerInfo();
    if (!can.install) throw new Error(can.why || "there is no way to fetch the installer on this machine");
    if (found) note(`cua-driver ${found.version} is older than ${MIN_VERSION}, which the bundled skill's element handles assume — reinstalling over it`);
    else note(`cua-driver is missing — fetching the vendor's own installer (${INSTALL_SH}) and running it with /bin/bash; no administrator access needed`);
    step("download installer");
    const dir = path.join(os.tmpdir(), "deskwork-cua-driver");
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "install.sh");
    const got = await runStep("curl", ["-fsSL", INSTALL_SH, "-o", file], { timeout: 180000 });
    if (got.code) throw new Error(`could not download ${INSTALL_SH} (exit ${got.code}) — the log above says why`);
    step("run installer");
    /* `--no-modify-path` on purpose. The installer's default is to append an `export PATH=…` line to
       the human's shell rc when ~/.local/bin is missing from PATH; DeskWork does not edit anyone's
       dotfiles — server/pi.js puts the driver's own directory on the *assistant's* PATH instead,
       which is the only PATH this feature cares about. The version and channel pins are the
       installer's own documented knobs, passed straight through. */
    const args = [file, "--no-modify-path"];
    if (process.env.DESKWORK_CUA_DRIVER_CHANNEL) args.push("--channel", process.env.DESKWORK_CUA_DRIVER_CHANNEL);
    const env = { ...process.env };
    if (process.env.DESKWORK_CUA_DRIVER_VERSION) {
      env.CUA_DRIVER_RS_VERSION = process.env.DESKWORK_CUA_DRIVER_VERSION;
      note(`pinned to ${process.env.DESKWORK_CUA_DRIVER_VERSION} by DESKWORK_CUA_DRIVER_VERSION`);
    }
    note("it writes CuaDriver.app into /Applications and a cua-driver symlink into ~/.local/bin, and it will not touch your shell config");
    const ran = await runStep("/bin/bash", args, { timeout: 900000, env });
    if (ran.code) throw new Error(`the installer stopped (exit ${ran.code}) — the log above says why. The same installer by hand: /bin/bash -c "$(curl -fsSL ${INSTALL_SH})"`);
    verCache.clear(); // something on disk changed; every cached answer is suspect now
  }

  step("find");
  const bin = await findBin();
  if (!bin) throw new Error(`the installer reported success but no ${BIN} could be found afterwards — if it landed somewhere unusual, set DESKWORK_CUA_DRIVER_BIN to its path and check again`);
  note(`driver: ${bin.path}${bin.version ? ` (${bin.version})` : ""}`);

  step("start driver");
  let probe = await driverProbe(bin.path);
  if (probe.daemon.running) note(`a driver daemon was already answering (${probe.daemon.detail})`);
  else {
    probe = await startDaemon({ note });
    if (!probe.running)
      note(`installed, but its daemon did not answer (${probe.detail}) — the row's start button tries again; the vendor also documents a LaunchAgent for keeping it up across reboots`);
  }

  step("verify");
  const check = await runStep(bin.path, ["doctor"], { timeout: 120000 }); // the vendor's own end-to-end probe of the install layout
  if (check.code) throw new Error(`cua-driver doctor was not happy (exit ${check.code}) — the log above says what it found`);
  const after = await driverProbe(bin.path);
  note(`cua-driver ${bin.version || "(version unknown)"}; daemon ${after.daemon.running ? "answering" : "not answering"}; macOS permissions: ${after.permissions.state}`);
  if (after.permissions.state === "missing")
    note("macOS has not granted Accessibility / Screen Recording to Cua Driver — that is the human's to give, and the row's grant button runs `cua-driver permissions grant`");
}

/* ---- at boot, and when the switch is flipped on ----
   Whisper bootstraps at boot because dictation gets pressed without thinking about it. Computer Use
   is off until the human turns it on, so in the default state this logs one line and does nothing;
   once it *is* on, "auto" should mean the assistant's hands still work the next morning without
   anyone opening a terminal: install what is missing, and make sure a daemon is answering. */
export async function bootstrapOnBoot() {
  if (!AUTOBOOT) {
    console.log("[cua-driver] DESKWORK_CUA_DRIVER_AUTOBOOT=0 — DeskWork will not install or start the driver by itself");
    return { started: false, reason: "disabled by DESKWORK_CUA_DRIVER_AUTOBOOT" };
  }
  return ensureReady({ reason: "the server booted with Computer Use on" });
}

/* What "auto" is allowed to mean here, in one place, so the boot path and the just-flipped-the-switch
   path cannot drift: if the human is allowing Computer Use, make the driver exist and make a daemon
   answer. When they are not, this says so and touches nothing — which is the same sentence at boot
   and the same sentence after a Settings save. */
export async function ensureReady({ reason = "Computer Use is on" } = {}) {
  if (!AUTOBOOT) return { started: false, reason: "disabled by DESKWORK_CUA_DRIVER_AUTOBOOT" };
  if (!(await enabled())) return { started: false, reason: "Computer Use is switched off" };
  const best = await findBin();
  if (!best) {
    console.log(`[cua-driver] ${reason} and the driver is not installed — installing it; the exact commands appear below`);
    return install();
  }
  const probe = await driverProbe(best.path);
  if (probe.daemon.running) return { started: false, reason: "already answering" };
  console.log(`[cua-driver] ${reason} and no driver daemon is answering — starting it; the exact command appears below`);
  return install({ daemon: true });
}

/* The directory the assistant's PATH has to carry for `cua-driver …` to resolve. server/pi.js asks
   for this because a Dock-launched server inherits a PATH with no ~/.local/bin in it, and a
   capability that dies at `command not found` is not a capability. */
export async function binDir() {
  const b = await findBin();
  return b ? path.dirname(b.path) : null;
}

export const paths = { BIN, INSTALL_SH, INSTALL_PS1, DOCS, MIN_VERSION, APP_BUNDLE };
