#!/usr/bin/env node
/*
 * deskwork-toolchain — ask the DeskWork app what is installed on this machine, and ask *it* to
 * install what is missing.
 *
 * Why go through the app instead of running the installer yourself:
 *   · one installer, so the Settings panel lights up and the human watches the same job you started
 *   · its log lands in the server terminal, where a write outside the project folder belongs
 *   · the app knows where an install would actually land on this machine, which your shell's PATH
 *     does not tell you (a server started from a Dock icon has almost no PATH at all)
 *   · for a gated toolchain like Cua Driver, the app is also the thing that knows whether the human
 *     has allowed it — an installer you ran around their back would only prove the switch was scenery
 *
 * Zero dependencies: node 20+ with global fetch.
 *
 *   node toolchain.mjs status [--json]          every toolchain, one line each (or the raw payload)
 *   node toolchain.mjs check cua-driver         this one only; exit 0 when it is ready
 *   node toolchain.mjs ensure cua-driver        make it ready if it is not, waiting for the job to end
 *
 * `check`/`ensure` accept the toolchain id as the app spells it: cua-driver (also cua-driver's
 * aliases cuadriver / driver), whisper, dev-browser.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

const DEFAULT_BASE = "http://127.0.0.1:8787";
const TIMEOUT = Number(process.env.DESKWORK_TIMEOUT_MS || 20000);
const POLL_MS = 1500;
const WAIT_MS = Number(process.env.DESKWORK_ENSURE_TIMEOUT_MS || 20 * 60 * 1000);

const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith("-") ? argv[0] : "status";
const id = argv[1] && !argv[1].startsWith("-") ? argv[1] : null;
const flag = (n) => argv.includes(`--${n}`);
const want = (n) => (argv.find((a) => a.startsWith(`--${n}=`)) || "").split("=")[1] || null;

/* Which server, and don't guess a port: the assistant's environment names it, the lock file is the
   fallback for a shell that lost the env. Same ladder as the desk skill's helper. */
function apiBase() {
  const fromEnv = process.env.DESKWORK_API || process.env.DESKWORK_BASE;
  if (fromEnv) return fromEnv.replace(/\/+$/, "");
  try {
    const lock = JSON.parse(readFileSync(path.resolve(process.cwd(), "workspaces/.server.lock"), "utf8"));
    if (lock.port) return `http://127.0.0.1:${lock.port}`;
  } catch { /* not standing in a DeskWork folder */ }
  return DEFAULT_BASE;
}

/* The server refuses /api without the token it minted this boot: the agent gets it in its
   environment, a shell that lost the env reads it from the lock file beside the desks. */
function apiToken() {
  if (process.env.DESKWORK_API_TOKEN) return process.env.DESKWORK_API_TOKEN;
  try {
    const lock = JSON.parse(readFileSync(path.resolve(process.cwd(), "workspaces/.server.lock"), "utf8"));
    return lock.token || "";
  } catch { return ""; }
}

async function call(pathname, { method = "GET", body } = {}) {
  const url = apiBase() + pathname;
  const token = apiToken();
  const headers = {};
  if (body) headers["content-type"] = "application/json";
  if (token) headers["x-deskwork-token"] = token;
  const res = await fetch(url, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT),
  }).catch((e) => { throw new Error(`DeskWork is not answering at ${url} — ${e.name === "TimeoutError" ? "it took too long" : e.message}`); });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* an error page, maybe */ }
  if (!res.ok) throw new Error(`${res.status}: ${(data && data.error) || text.slice(0, 200) || "no answer"}`);
  return data;
}

const row = (t) => `${t.ready ? "✓" : "✗"} ${t.name} — ${t.headline}`;
/* The ids the app answers with, plus the names an assistant is likely to try first. */
const ALIAS = { cuadriver: "cua-driver", driver: "cua-driver", "computer-use": "cua-driver", computer: "cua-driver" };
const find = (payload, which) => {
  const want = ALIAS[String(which).toLowerCase()] || which;
  return (payload.tools || []).find((t) => t.id === want || t.id === `deskwork-${want}`);
};

async function main() {
  if (cmd === "status" || (!id && cmd === "check")) {
    const payload = await call("/api/tools");
    if (flag("json")) return console.log(JSON.stringify(payload, null, 2));
    for (const t of payload.tools) console.log(row(t));
    return;
  }
  if (cmd === "check" || cmd === "ensure") {
    const payload = await call("/api/tools");
    const t = find(payload, id);
    if (!t) throw new Error(`DeskWork has no toolchain called "${id}" (it knows: ${(payload.tools || []).map((x) => x.id).join(", ")})`);
    if (cmd === "check") {
      console.log(row(t));
      process.exitCode = t.ready ? 0 : 1;
      return;
    }
    if (t.ready) { console.log(row(t)); return; }
    if (!t.actions?.length && t.state !== "failed") {
      console.log(`${t.name}: ${t.headline}\nNothing this script can do about it — see the Settings panel on the desk.`);
      process.exitCode = 1;
      return;
    }
    const action = t.actions?.[0] || { body: { id: t.id } };
    console.log(`asking DeskWork for: ${t.name} — ${action.label || "make it ready"}`);
    console.log((action.title || "").split("\n").map((l) => `  ${l}`).join("\n"));
    const started = await call("/api/tools/install", { method: "POST", body: { ...action.body, cliOnly: flag("cli-only") || undefined } });
    if (started.already) console.log("that job is already running; watching it");
    const deadline = Date.now() + WAIT_MS;
    const seen = new Set();
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const p = await call("/api/tools");
      const me = find(p, id);
      for (const line of me.install?.log || []) {
        const key = line.at + line.line;
        if (seen.has(key)) continue;
        seen.add(key);
        console.log(`  ${line.line}`);
      }
      if (me.ready) { console.log(row(me)); return; }
      if (me.install?.phase === "failed") throw new Error(`${t.name} could not be installed: ${me.install.error}`);
      if (!me.install?.running && me.install?.phase === "idle") throw new Error(`${t.name} is still not ready: ${me.headline}`);
    }
    throw new Error(`still installing ${t.name} after ${Math.round(WAIT_MS / 60000)} min — watch the Settings panel or the server terminal`);
  }
  throw new Error(`unknown command "${cmd}" — try: status | check <id> | ensure <id> [--cli-only]`);
}

main().catch((e) => {
  console.error(String(e.message || e));
  process.exit(1);
});
