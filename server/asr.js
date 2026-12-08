/* ---------------- local dictation: whisper.cpp on this machine ----------------
   Why this exists: the browser's own recogniser is a different animal on every build, and
   on Opera 135 it never answers at all — no start, no error, no words
   (findings/verdict-first-log.md). A dictation box that depends on it works on some
   laptops and pretends on others. So DeskWork can transcribe here instead: the page
   records, whisper.cpp runs on this machine, and nothing leaves the laptop.

   Two things this file is responsible for that a web page cannot be:
     · installing the binary if the machine doesn't have it (one click, the exact command
       shown, no shell string interpolation anywhere)
     · one transcription at a time, because whisper eats every core it is given

   Whisper is a separate program, not a dependency of this app: if it is missing the rest of
   DeskWork is unaffected, the panel says so plainly, and the browser engine is still tried
   first.
*/
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, unlink, rename, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import path from "node:path";
import os from "node:os";
import { makeJob, canRun, hasCommand } from "./tooljob.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DATA = process.env.DESKWORK_DATA ? path.resolve(process.env.DESKWORK_DATA) : ROOT; // packaged-app redirect, see store.js
const MODEL_DIR = process.env.DESKWORK_ASR_MODEL_DIR || path.join(DATA, "models");
const MODEL_NAME = process.env.DESKWORK_ASR_MODEL || "base.en";
const MODEL_PATH = path.join(MODEL_DIR, `ggml-${MODEL_NAME}.bin`);
const MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${MODEL_NAME}.bin`;
const MAX_AUDIO = 64 * 1024 * 1024; // 5 minutes of 16 kHz mono is under 10 MB; this is slack
const THREADS = Math.max(2, Math.min(8, os.cpus().length - 2));
const WHISPER_TIMEOUT = 180000;
const BIN_NAMES = ["whisper-cli", "whisper-cpp", "main"]; // "main" is the pre-rename binary

/* ---- is it there? ----
   canRun / hasCommand live in server/tooljob.js: whisper, dev-browser and whatever gets installed
   next all ask the same question, and they should answer it the same way. */
async function findBin() {
  const wanted = process.env.DESKWORK_ASR_BIN;
  if (wanted) return (await canRun(wanted)) ? wanted : null; // an explicit path that doesn't work is an answer, not a hint
  const dirs = [
    "/opt/homebrew/bin", "/usr/local/bin", path.join(os.homedir(), ".local/bin"),
    path.join(DATA, "vendor/whisper.cpp/build/bin"), path.join(DATA, "vendor/whisper.cpp/bin"),
    ...String(process.env.PATH || "").split(path.delimiter).filter(Boolean),
  ];
  for (const dir of dirs) for (const name of BIN_NAMES) {
    const p = path.join(dir, name);
    if (await canRun(p)) return p;
  }
  return null;
}
async function modelInfo() {
  try {
    const s = await stat(MODEL_PATH);
    return { path: MODEL_PATH, name: MODEL_NAME, bytes: s.size, present: s.size > 1024 * 1024 };
  } catch {
    return { path: MODEL_PATH, name: MODEL_NAME, bytes: 0, present: false };
  }
}
/* Kick the installer off — from the boot bootstrap, or from one click in the panel.
   It comes back straight away: an install runs in the background and the panel polls status(),
   which carries the job. Nothing waits on a brew install. */
export async function install() {
  if (job.running) return { started: false, already: true };
  tooljob.start(runInstall);
  return { started: true };
}
/* the version is only in `--version`; ask once, remember it */
let version = null;
async function binVersion(bin) {
  if (version) return version;
  version = await new Promise((resolve) => {
    let out = "";
    let child;
    try { child = spawn(bin, ["--version"], { stdio: ["ignore", "pipe", "pipe"] }); }
    catch { return resolve(null); }
    const kill = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(null); }, 8000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("error", () => { clearTimeout(kill); resolve(null); });
    child.on("close", () => {
      clearTimeout(kill);
      const m = String(out).match(/version[^\d]*([\d.]+)/i); // "whisper.cpp version: 1.9.2"
      resolve(m ? m[1] : "present");
    });
  });
  return version;
}

/* ---- the installer: one running job, its log kept for the panel to read.
   The job object, its log and the argv-only spawning are shared with everything else DeskWork can
   install on this machine (server/tooljob.js), so "installing" cannot mean one thing next to the
   microphone and another next to the browser. `job` is the same shape the panel has always read. ---- */
const tooljob = makeJob("asr");
const job = tooljob.job;
const { note, runStep } = tooljob;
async function downloadModel() {
  const part = `${MODEL_PATH}.part`;
  let from = 0;
  try { from = (await stat(part)).size; } catch { /* nothing half-done */ }
  note(from ? `resuming the model at ${Math.round(from / 1048576)} MB` : `downloading the ${MODEL_NAME} model (~${Math.round((await headLength()) / 1048576)} MB)`);
  const total = await headLength();
  const headers = from ? { Range: `bytes=${from}-` } : {};
  let res;
  try { res = await fetch(MODEL_URL, { headers }); }
  catch (e) { throw new Error(`the download could not start (${e.message}) — check this machine has a connection`); }
  if (!res.ok && res.status !== 206) throw new Error(`the model server answered ${res.status}`);
  if (from && res.status !== 206) { from = 0; note("the server would not resume; starting over"); }
  await mkdir(MODEL_DIR, { recursive: true });
  const out = await new Promise((resolve, reject) => {
    const s = createWriteStream(part, from ? { flags: "a" } : { flags: "w" });
    s.on("error", reject);
    s.on("open", () => resolve(s));
  });
  let seen = from, lastNote = Date.now();
  try {
    for await (const chunk of res.body) {
      seen += chunk.length;
      job.percent = total ? Math.min(100, Math.round((seen / total) * 100)) : 0;
      if (Date.now() - lastNote > 4000) { lastNote = Date.now(); note(`${job.percent}% — ${(seen / 1048576).toFixed(0)} MB`); }
      if (!out.write(chunk) && out.eventNames().includes("drain")) await new Promise((r) => out.once("drain", r));
    }
  } finally {
    out.end();
  }
  await rename(part, MODEL_PATH);
  note(`model in place: ${MODEL_PATH}`);
}
/* how big is the model, so the panel can show a percentage */
async function headLength() {
  try {
    const r = await fetch(MODEL_URL, { method: "GET", headers: { Range: "bytes=0-0" } });
    const m = String(r.headers.get("content-range") || "").match(/\/(\d+)$/);
    return m ? Number(m[1]) : Number(r.headers.get("content-length")) || 0;
  } catch { return 0; }
}

/* The install itself. The job's running flag, phase, percent and error belong to
   tooljob.start(); this function says which step it is on, and throws to fail. */
async function runInstall() {
  job.step = "find";
  let bin = await findBin();
  if (bin) note(`whisper is already here: ${bin}`);
  else {
    job.step = "install whisper";
    if (await hasCommand("brew")) {
      note("whisper-cli is missing — Homebrew is here, so this is one command");
      const r = await runStep("brew", ["install", "whisper-cpp"]);
      if (r.error) throw new Error(`brew could not run: ${r.error}`);
      bin = await findBin();
      if (!bin) throw new Error("brew reported success but no whisper-cli could be found — set DESKWORK_ASR_BIN to its path");
    } else if (await hasCommand("git") && await hasCommand("cmake")) {
      job.step = "build whisper";
      note("no Homebrew — building whisper.cpp from source into vendor/");
      const dir = path.join(DATA, "vendor", "whisper.cpp");
      await mkdir(path.join(DATA, "vendor"), { recursive: true });
      const clone = await hasDir(dir + "/.git")
        ? { code: 0 }
        : await runStep("git", ["clone", "--depth", "1", "https://github.com/ggml-org/whisper.cpp", dir]);
      if (clone.code) throw new Error("the source could not be fetched");
      const conf = await runStep("cmake", ["-S", dir, "-B", path.join(dir, "build"), "-DCMAKE_BUILD_TYPE=Release"], {});
      if (conf.code) throw new Error("cmake configuration failed");
      const built = await runStep("cmake", ["--build", path.join(dir, "build"), "--config", "Release", "--parallel"], {});
      if (built.code) throw new Error("the build failed — the log above says why");
      bin = await findBin();
      if (!bin) throw new Error("built, but whisper-cli was not where the build puts it");
    } else {
      throw new Error("no way to install it here: Homebrew, git and cmake were all missing. Install whisper.cpp yourself and point DESKWORK_ASR_BIN at whisper-cli.");
    }
  }
  job.step = "model";
  const m = await modelInfo();
  if (m.present) note(`the ${MODEL_NAME} model is already here (${Math.round(m.bytes / 1048576)} MB)`);
  else await downloadModel();
  job.step = "verify";
  const ok = await findBin();
  const mm = await modelInfo();
  if (!ok || !mm.present) throw new Error("installed, but the check afterwards could not find both the binary and the model");
  note(`ready: ${ok} with ggml-${MODEL_NAME}.bin`);
}

async function hasDir(p) {
  try { return (await stat(p)).isDirectory(); } catch { return false; }
}

/* ---- transcription: one at a time, on purpose ---- */
let queue = Promise.resolve();
let waiting = 0;
let queueDepth = 0;
async function runWhisper(wavPath, lang) {
  const bin = await findBin();
  if (!bin) { const e = new Error("whisper-cli is not installed on this machine"); e.status = 503; throw e; }
  const model = await modelInfo();
  if (!model.present) { const e = new Error(`no model at ${model.path} — install it from the voice panel`); e.status = 503; throw e; }
  const base = path.join(os.tmpdir(), `koin-asr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const englishOnly = /\.en$/.test(MODEL_NAME);
  const args = ["-m", model.path, "-f", wavPath, "-l", englishOnly ? "en" : (lang || "auto"),
    "-nt", "-np", "-otxt", "-of", base, "-t", String(THREADS)];
  const started = Date.now();
  const r = await new Promise((resolve) => {
    let child;
    try { child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] }); }
    catch (e) { return resolve({ code: -1, err: e.message }); }
    let out = "", err = "";
    const kill = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} err += " (timed out)"; }, WHISPER_TIMEOUT);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    child.on("error", (e) => { clearTimeout(kill); resolve({ code: -1, err: e.message }); });
    child.on("close", (code) => { clearTimeout(kill); resolve({ code, out, err }); });
  });
  const took = Date.now() - started;
  let text = "";
  try { text = await readFile(`${base}.txt`, "utf8"); } catch { /* fall back to stdout */ }
  if (!text.trim() && r.out) text = stripWhisperNoise(r.out);
  for (const f of [wavPath, `${base}.txt`, `${base}.log`, `${base}.json`]) { try { await unlink(f); } catch {} }
  if (r.code !== 0 && !text.trim()) {
    console.error(`[asr] whisper exit ${r.code} after ${took}ms: ${String(r.err || "").split("\n").slice(-3).join(" | ")}`);
    const e = new Error(`the transcription failed (whisper exited ${r.code})`); e.status = 502; throw e;
  }
  console.log(`[asr] transcribed ${took}ms → ${text.trim().length} characters`);
  return { text: text.trim(), tookMs: took, model: MODEL_NAME, threads: THREADS };
}
/* whisper writes its own progress to stdout on some builds; keep only what reads like prose */
function stripWhisperNoise(out) {
  return String(out).split("\n")
    .filter((l) => l.trim() && !/-->$/.test(l.trim())
      && !/^\s*(whisper_|ggml|gguf|load_|print_|system_info|main:|init:|read_|output_|stop_|whisper_print)/.test(l.trim()))
    .map((l) => l.replace(/^\[[\d:.]+\s*-->\s*[\d:.]+\]\s*/, "").trim())
    .filter(Boolean).join(" ");
}

/* ---- what the panel asks for ---- */
export async function status() {
  const bin = await findBin();
  const model = await modelInfo();
  return {
    ready: !!(bin && model.present),
    binary: bin || null,
    version: bin ? await binVersion(bin) : null,
    model,
    englishOnly: /\.en$/.test(MODEL_NAME),
    threads: THREADS,
    busy: queueDepth > 0,
    waiting,
    install: {
      running: job.running, phase: job.phase, step: job.step, error: job.error,
      percent: job.percent, startedAt: job.startedAt, log: job.log.slice(-40),
    },
    can: { brew: await hasCommand("brew"), git: await hasCommand("git"), cmake: await hasCommand("cmake") },
    env: { bin: process.env.DESKWORK_ASR_BIN || null, model: MODEL_NAME, autostart: process.env.DESKWORK_ASR_AUTOINSTALL === "1" },
  };
}
export async function transcribe(buf, { lang = "en" } = {}) {
  if (!Buffer.isBuffer(buf)) { const e = new Error("expected the audio as the request body"); e.status = 400; throw e; }
  if (!buf.length) { const e = new Error("the audio body was empty"); e.status = 400; throw e; }
  if (buf.length > MAX_AUDIO) { const e = new Error(`that recording is too large (${Math.round(buf.length / 1048576)} MB)`); e.status = 413; throw e; }
  waiting++;
  const file = path.join(os.tmpdir(), `koin-asr-in-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`);
  const work = async () => {
    queueDepth++;
    try {
      await mkdir(os.tmpdir(), { recursive: true });
      await writeFile(file, buf);
      return await runWhisper(file, lang);
    } finally {
      try { await unlink(file); } catch {}
      queueDepth--; waiting--;
    }
  };
  const run = queue.then(work, work);
  queue = run.then(() => {}, () => {});
  return run;
}

/* Boot-time bootstrap. Off by default: dictation downloads a ~148 MB model and may build from
   source, and a first launch must not spend someone's bandwidth before they have asked for
   anything. The voice panel offers the install in one click; DESKWORK_ASR_AUTOINSTALL=1 restores
   the old behaviour. It says what it is about to run before it runs it, and every command lands in
   the server terminal — this writes outside the project folder, so it should be visible. */
const AUTO = /^(1|true|on|yes)$/i.test(process.env.DESKWORK_ASR_AUTOINSTALL || "");
export async function bootstrapOnBoot() {
  if (!AUTO) {
    const bin = await findBin();
    if (!bin || !(await modelInfo()).present)
      console.log("[asr] whisper is not installed — nothing will be downloaded until the voice panel asks; DESKWORK_ASR_AUTOINSTALL=1 installs at boot");
    return { started: false, reason: "disabled" };
  }
  const bin = await findBin();
  const model = await modelInfo();
  if (bin && model.present) return { started: false, reason: "already here" };
  console.log(`[asr] ${bin ? `whisper is here but the ${MODEL_NAME} model is not` : "whisper-cli is not installed"} — booting the install. Commands appear below; DESKWORK_ASR_AUTOINSTALL=0 turns this off.`);
  return install();
}
export const autoBootEnabled = AUTO;
export const paths = { MODEL_PATH, MODEL_DIR, MODEL_URL };
