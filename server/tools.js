/* ---------------- the toolchains on this machine, in one answer ----------------
   DeskWork runs on the human's own machine, and three things it can use are *not* part of it:
   whisper.cpp, which turns a recording into words, dev-browser, which lets the assistant drive a
   browser and look at what it did, and Cua Driver, which lets it drive a native window instead.
   All are separate programs, all can be installed with one click, and the human should never have to
   wonder which of them is on their laptop or why a feature quietly does nothing.

   One endpoint answers all of it: GET /api/tools. Each toolchain reports its own raw state; this
   file turns that into the row a panel paints — what is here, what is missing, what a button
   would run — so the wording lives in one place and a fourth toolchain can join without the
   frontend changing.

   The install itself is deliberately *not* run from a page load: whisper bootstraps at boot
   because dictation is pressed without thinking, dev-browser installs only when asked, and Cua
   Driver bootstraps only while the human has Computer Use switched on — its own row explains that,
   and server/computer.js refuses everything while the switch is off.
   POST /api/tools/install is the asking, for the human's click and for the assistant's own
   "I need a browser" moment alike.
*/
import * as asr from "./asr.js";
import * as browser from "./browser.js";
import * as computer from "./computer.js";

const MB = 1048576;

const TOOLCHAINS = [
  {
    id: "whisper",
    name: "whisper.cpp",
    purpose: "dictation on this machine — the recording is transcribed here, nothing is uploaded",
    docs: "https://github.com/ggml-org/whisper.cpp",
    async row() {
      const s = await asr.status();
      const inst = s.install || {};
      const parts = [
        { label: "whisper-cli", ok: !!s.binary, text: s.binary ? `${s.binary}${s.version ? ` · ${s.version}` : ""}` : "not installed" },
        {
          label: "model", ok: s.model.present,
          text: s.model.present ? `ggml-${s.model.name}.bin · ${Math.round(s.model.bytes / MB)} MB` : `ggml-${s.model.name}.bin is not here (~148 MB)`,
        },
      ];
      let state = "missing", headline;
      if (inst.running) { state = "installing"; headline = `installing — ${inst.step || "working"}${inst.percent ? ` ${inst.percent}%` : ""}`; }
      else if (inst.phase === "failed") { state = "failed"; headline = `the install stopped: ${inst.error}`; }
      else if (s.ready) { state = "ready"; headline = `ready — whisper ${s.version || ""}, ${s.model.name}${s.englishOnly ? " (English only)" : ""}, ${s.threads} threads`; }
      else if (!s.binary) headline = "not installed — one command with Homebrew, otherwise it builds from source";
      else { state = "partial"; headline = `whisper ${s.version || ""} is here; the model is not`; }
      const actions = [];
      if (s.reachable !== false && !inst.running && !s.ready) {
        actions.push(!s.binary
          ? { kind: "install", label: "install whisper.cpp", body: { id: "whisper" },
              title: `what it runs:\n  brew install whisper-cpp${!s.can?.brew ? "\n  (no Homebrew here — it builds from source with git + cmake into vendor/)" : ""}\nthe exact steps appear in the server terminal` }
          : { kind: "model", label: `get ggml-${s.model.name}.bin`, body: { id: "whisper" },
              title: `downloads ggml-${s.model.name}.bin (about 148 MB) into models/ on this machine` });
      }
      return { id: "whisper", name: "whisper.cpp", purpose: this.purpose, docs: this.docs, state, headline, ready: s.ready, parts, actions, install: inst, autoBoot: asr.autoBootEnabled };
    },
    install: (opts) => asr.install(opts),
  },
  {
    id: "dev-browser",
    name: "dev-browser",
    purpose: "the assistant's browser — it navigates, clicks, screenshots and verifies in a real Chrome",
    docs: "https://github.com/sawyerhood/dev-browser",
    async row() {
      const s = await browser.status();
      const inst = s.install || {};
      const parts = [
        {
          label: "dev-browser", ok: !!s.binary && !s.tooOld, warn: s.tooOld,
          text: s.binary ? `${s.version || "version unknown"} · ${s.binary}${s.tooOld ? ` — the 0.x line, which speaks a different API from the skill` : ""}` : "not installed",
        },
        {
          label: "chrome", ok: s.chrome.present,
          text: s.chrome.present ? `${s.chrome.source}: ${s.chrome.path}` : "no Chrome found — dev-browser would download its own (~150 MB)",
        },
      ];
      let state = "missing", headline;
      if (inst.running) { state = "installing"; headline = `installing — ${inst.step || "working"}`; }
      else if (inst.phase === "failed") { state = "failed"; headline = `the install stopped: ${inst.error}`; }
      else if (s.ready) { state = "ready"; headline = `ready — dev-browser ${s.version} driving ${s.chrome.source === "system" ? "your Chrome" : "its own Chrome"}`; }
      else if (s.tooOld) { state = "old"; headline = `${s.version} is installed — the skill speaks the 1.x line, which npm publishes under "${s.channel}" (one click installs it)`; }
      else if (!s.binary) headline = s.can?.install
        ? `not installed — one command with ${s.can.via}, and it never installs itself unless you ask`
        : "not installed, and there is no npm, bun or pnpm on this machine to install it with";
      else { state = "partial"; headline = "the CLI is here, but there is no Chrome for it to drive"; }
      const actions = [];
      const wanted = `${s.minMajor}.x`; // the label says what they get; the tooltip says the exact command
      if (!inst.running && s.can?.install) {
        if (!s.binary) actions.push({ kind: "install", label: `install ${wanted}`, body: { id: "dev-browser" }, title: installTitle(s) });
        else if (s.tooOld) actions.push({ kind: "upgrade", label: `upgrade to ${wanted}`, body: { id: "dev-browser", force: true }, title: installTitle(s) });
        else if (!s.chrome.present) actions.push({ kind: "chrome", label: "get Chrome for Testing", body: { id: "dev-browser", cliOnly: false, chrome: true }, title: `dev-browser install downloads a pinned Chrome for Testing (about 150 MB) into ${s.state.v1}` });
      }
      return { id: "dev-browser", name: "dev-browser", purpose: this.purpose, docs: this.docs, state, headline, ready: s.ready, parts, actions, install: inst, autoBoot: false, raw: s };
    },
    install: (opts) => browser.install(opts),
  },
  /* Computer Use is the third thing this machine can be asked to do and the only one that touches
     the human's own desktop, so the row keeps the two answers the panel must not merge apart: is the
     human *allowing* it (Settings ▸ Computer Use), and is the driver *able* (installed, daemon
     answering, macOS grants given). While the switch is off there is deliberately no button here —
     that is what a switch is for — and server/computer.js refuses the same request when the
     assistant makes it, so "off" cannot be talked into an install. */
  {
    id: "cua-driver",
    name: "Cua Driver",
    purpose: "Computer Use — the assistant drives one native window in the background (reads its accessibility tree, clicks a named element, types) without taking your cursor or stealing focus",
    docs: "https://cua.ai/docs/reference/cua-driver/cli-reference",
    async row() {
      const s = await computer.status();
      const inst = s.install || {};
      const perms = s.permissions || {};
      const parts = [
        {
          label: "driver", ok: !!s.binary && !s.tooOld, warn: !!s.tooOld,
          text: s.binary ? `${s.version || "version unknown"} · ${s.binary}${s.tooOld ? ` — older than ${s.minVersion}, which the skill is written against` : ""}` : "not installed",
        },
      ];
      if (s.app && process.platform === "darwin") parts.push({
        label: "app", ok: s.app.present,
        text: s.app.present ? `${s.app.path} (${s.app.bundleId}) — the identity macOS grants the permissions to` : "CuaDriver.app is not in /Applications: without it a daemon has no identity for macOS to grant anything to",
      });
      parts.push({
        label: "daemon", ok: s.daemon.running,
        text: s.daemon.running ? "answering — this is what keeps the element cache and the agent cursor between calls" : `not running — ${s.daemon.detail || "nothing is answering"}`,
      });
      parts.push({
        label: "permissions",
        ok: perms.state === "granted" || perms.state === "not-applicable",
        warn: perms.state === "unknown",
        text: perms.state === "granted" ? "Accessibility and Screen Recording are granted"
          : perms.state === "missing" ? `macOS has not granted Accessibility / Screen Recording yet${perms.reason ? ` — ${perms.reason}` : ""}`
          : perms.state === "unknown" ? "unknown — only a running daemon can answer that truthfully about itself"
          : perms.state === "not-applicable" ? perms.reason || "this driver reports OS grants on macOS only"
          : "nothing installed to grant anything to",
      });
      if (s.skill && s.skill.installed) parts.push({
        label: "vendor skill", ok: true,
        text: `the driver's own skill pack is here (${s.skill.path}) — the assistant reads it as the deep reference`,
      });

      let state = "missing", headline;
      const actions = [];
      if (inst.running) { state = "installing"; headline = `${inst.step || "working"}${inst.percent ? ` ${inst.percent}%` : ""}`; }
      else if (inst.phase === "failed") { state = "failed"; headline = `the driver work stopped: ${inst.error}`; }
      else if (!s.enabled) { state = "off"; headline = "switched off — Settings ▸ Computer Use decides whether anything on this machine may be driven, and while it is off nothing here runs or installs"; }
      else if (s.ready) { state = "ready"; headline = `ready — ${s.version || "version unknown"} driving windows in the background${s.app && s.app.present ? ", granted as Cua Driver" : ""}`; }
      else if (!s.binary) headline = s.can?.install
        ? "not installed — the vendor's own installer, one command, no administrator access"
        : `not installed, and this machine cannot run it: ${s.can?.why || "no way to fetch the installer"}`;
      else if (s.tooOld) { state = "old"; headline = `${s.version} is installed and older than ${s.minVersion} — the element handles the skill is written against arrived in ${s.minVersion}, so it wants reinstalling over`; }
      else if (!s.daemon.running) { state = "partial"; headline = `the driver is here (${s.version || "version unknown"}) but its daemon is not answering`; }
      else if (perms.state === "missing") { state = "partial"; headline = "the daemon is up; macOS has not given Cua Driver Accessibility / Screen Recording yet"; }
      else { state = "partial"; headline = `the daemon is up; macOS permissions: ${perms.state || "unknown"}`; }

      if (s.enabled && !inst.running) {
        if (!s.binary || s.tooOld) {
          if (s.can?.install) actions.push({ kind: "install", label: s.binary ? "reinstall the driver" : "install Cua Driver", body: { id: "cua-driver" }, title: driverTitle(s) });
        } else if (!s.daemon.running) {
          actions.push({ kind: "daemon", label: "start the driver", body: { id: "cua-driver", daemon: true }, title: daemonTitle(s) });
          if (s.can?.grant) actions.push({ kind: "grant", label: "grant permissions", body: { id: "cua-driver", grant: true }, title: grantTitle() });
        } else if (perms.state === "missing" || perms.state === "unknown") {
          actions.push({ kind: "grant", label: "grant permissions", body: { id: "cua-driver", grant: true }, title: grantTitle() });
        }
      }
      return {
        id: "cua-driver", name: "Cua Driver", purpose: this.purpose, docs: this.docs,
        state, headline, ready: s.ready, enabled: s.enabled, usable: s.usable, parts, actions,
        install: inst,
        autoBoot: s.enabled && s.env?.autoboot !== false,
        autoBootNote: "starts itself at boot while Computer Use is switched on — DESKWORK_CUA_DRIVER_AUTOBOOT=0 turns that off",
        raw: s,
      };
    },
    install: (opts) => computer.install(opts),
  },
];

/* Every button says what it will run before it runs it — the house rule for anything that writes
   outside the project folder, and doubly so for the feature that can move the human's mouse. */
function driverTitle(s) {
  const pin = s.env?.version ? ` (pinned to ${s.env.version} by DESKWORK_CUA_DRIVER_VERSION)` : s.env?.channel ? ` (channel ${s.env.channel})` : " (latest stable)";
  const after = process.platform === "darwin"
    ? "starts CuaDriver.app in the background (open -n -g) and reads back what macOS says about its permissions"
    : "starts the driver daemon";
  return `what it runs:
  curl -fsSL ${computer.paths.INSTALL_SH} -o <temp>/install.sh
  /bin/bash <temp>/install.sh --no-modify-path${pin}
then: ${after}, and checks the result with cua-driver doctor
no administrator access, and none of your shell config is touched
the exact steps appear in the server terminal`;
}
function daemonTitle(s) {
  return process.platform === "darwin"
    ? `what it runs:
  open -n -g -a ${s.app?.path || "/Applications/CuaDriver.app"} --args serve
in the background: it neither takes your cursor nor fronts a window. The daemon has to run as CuaDriver.app for macOS to keep its grants attached to that identity
the exact command appears in the server terminal`
    : `what it runs:
  cua-driver serve   (detached, in the background)
the daemon owns the element cache and the agent cursor between calls
the exact command appears in the server terminal`;
}
function grantTitle() {
  return `what it runs:
  cua-driver permissions grant
CuaDriver is launched through LaunchServices so the dialogs macOS shows belong to it (com.trycua.driver) — granting the two to a terminal instead is the classic way to grant them to nothing. Accessibility + Screen Recording; this waits while you click
the exact command appears in the server terminal`;
}

function installTitle(s) {
  const via = s.can?.via || "npm";
  const line = `${via} ${via === "npm" ? "install" : "add"} -g ${s.spec}`;
  return `what it runs:\n  ${line}${s.binary ? `\n  over the ${s.version || "unknown version"} that is already here` : ""}\n${s.chrome.present
    ? `a Chrome is already here (${s.chrome.source}) — no browser download`
    : "and then: dev-browser install — a pinned Chrome for Testing, about 150 MB"}\nthe exact steps appear in the server terminal`;
}

const byId = new Map(TOOLCHAINS.map((t) => [t.id, t]));

export const ids = TOOLCHAINS.map((t) => t.id);

/* Every row, best-effort: one toolchain failing to answer must not blank the whole panel, so a
   broken one comes back as a row that says it is broken. */
export async function rows() {
  const out = [];
  for (const t of TOOLCHAINS) {
    try { out.push(await t.row()); }
    catch (e) {
      out.push({
        id: t.id, name: t.name, purpose: t.purpose, docs: t.docs, state: "failed",
        headline: `DeskWork could not check this one: ${String(e.message || e)}`,
        ready: false, parts: [], actions: [], install: { running: false, phase: "unknown", log: [] }, autoBoot: false,
      });
    }
  }
  return { tools: out, checkedAt: Date.now() };
}

/* Kick an install off. Returns immediately; the row's `install` block is what to watch.
   `unknown id` is a 404 in the HTTP sense because a stale page must not look like a server fault. */
export async function install(id, opts = {}) {
  const t = byId.get(String(id || ""));
  if (!t) throw Object.assign(new Error(id ? `no toolchain called "${id}" — DeskWork knows: ${ids.join(", ")}` : `say which toolchain to install — ${ids.join(" or ")}`), { status: 404 });
  const r = await t.install(opts);
  return { id, started: !!r.started, already: !!r.already };
}
