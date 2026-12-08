/* ---------------- one install job, the shape every toolchain reports ----------------
   DeskWork can install two things on the machine it runs on (whisper.cpp for dictation,
   dev-browser for the assistant's browser), and both need the same three things:
   a single running job at a time, a log the panel can read out of `status()`, and every
   command echoed to the server terminal because it writes outside the project folder.

   This file is that shared machinery, so the two installers cannot drift into disagreeing
   about what "installing" means on screen.

   Two rules hold here and came from server/asr.js:
     · commands run as spawn(cmd, argv[]) — never a shell string, so nothing can be argued with
     · the log is the truth the UI shows; the job object is what the UI polls, so it never
       tracks progress itself and cannot get out of step with the server
*/

import { spawn } from "node:child_process";
import { constants as FS } from "node:fs";
import { access as accessP } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

export const LOG_LINES = 300; // per install, kept in memory for the panel
export const LOG_TAIL = 40;   // how many of them status() hands back

export function makeJob(tag) {
  const job = {
    running: false, phase: "idle", step: "", error: null, percent: 0,
    log: [], startedAt: null, finishedAt: null,
  };

  function note(line) {
    job.log.push({ at: new Date().toISOString(), step: job.step, line: String(line).slice(0, 400) });
    if (job.log.length > LOG_LINES) job.log.splice(0, job.log.length - LOG_LINES);
    console.log(`[${tag}] ${job.step || job.phase}: ${line}`);
  }

  /* spawn with an argv list, never a shell string. Resolves { code, tail } — never throws,
     because "the command failed" is a fact for the log, not an exception for the caller. */
  function runStep(cmd, args, { onLine, cwd, env, timeout = 0 } = {}) {
    return new Promise((resolve) => {
      note(`$ ${[cmd, ...args].join(" ")}`);
      let child;
      try { child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], cwd, env }); }
      catch (e) { return resolve({ code: -1, error: e.message }); }
      let tail = "";
      const eat = (d) => {
        const text = String(d);
        tail = (tail + text).slice(-4000);
        for (const line of text.split("\n")) {
          const t = line.trim();
          if (t) (onLine ? onLine(t) : note(t));
        }
      };
      child.stdout.on("data", eat);
      child.stderr.on("data", eat);
      child.on("error", (e) => resolve({ code: -1, error: e.message }));
      const kill = timeout ? setTimeout(() => { try { child.kill("SIGKILL"); } catch {} note(`timed out after ${Math.round(timeout / 1000)}s`); }, timeout) : null;
      child.on("close", (code) => {
        if (kill) clearTimeout(kill);
        resolve({ code: code === null ? -1 : code, tail });
      });
    });
  }

  /* Run `body` as the install, once at a time. body gets { step, percent, note, runStep } and
     throws to fail: the message is what the panel shows as the reason it stopped. */
  async function start(body) {
    if (job.running) return false;
    job.running = true;
    job.phase = "installing";
    job.error = null;
    job.percent = 0;
    job.step = "";
    job.startedAt = Date.now();
    job.finishedAt = null;
    try {
      await body({
        step: (s) => { job.step = s; },
        percent: (p) => { job.percent = Math.max(0, Math.min(100, Math.round(p))); },
        note, runStep,
      });
      job.phase = "ready";
      job.percent = 100;
      job.step = "done";
    } catch (e) {
      job.phase = "failed";
      job.error = String(e.message || e);
      note(`FAILED: ${job.error}`);
    } finally {
      job.running = false;
      job.finishedAt = Date.now();
    }
    return true;
  }

  /* what a panel needs to paint the row: no log tail here, each caller slices as it likes */
  function view() {
    return {
      running: job.running, phase: job.phase, step: job.step, error: job.error,
      percent: job.percent, startedAt: job.startedAt, finishedAt: job.finishedAt,
    };
  }

  return { job, note, runStep, start, view, LOG_TAIL };
}

/* Is this file here and runnable? The answer every toolchain starts from.
   The promise API, deliberately: fs.access without a callback throws ERR_INVALID_CALLBACK, and a
   probe that always throws is worse than one that always says no — it looks like an empty machine. */
export async function canRun(p) {
  if (!p) return false;
  try { await accessP(p, FS.X_OK); return true; } catch { return false; }
}

/* Is a command on PATH? (brew, git, cmake, npm …) */
export async function hasCommand(name, dirs = null) {
  const list = dirs || String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of list) {
    if (await canRun(path.join(dir, name))) return true;
  }
  return false;
}

/* Every directory a globally installed CLI can end up in. The pinned ones come first because
   the PATH a server was launched with is not the PATH a terminal would show — a DeskWork
   started from a Dock icon has almost none of it. */
export async function binDirs(extra = []) {
  const home = os.homedir();
  return [
    ...extra,
    "/opt/homebrew/bin", "/usr/local/bin", path.join(home, ".local/bin"),
    path.join(home, ".bun/bin"), path.join(home, ".npm-global/bin"), path.join(home, "Library/pnpm"),
    ...String(process.env.PATH || "").split(path.delimiter).filter(Boolean),
  ];
}
