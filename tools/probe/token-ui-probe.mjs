#!/usr/bin/env node
/* Does the desk still work when the gate is on?
 *
 *   node tools/probe/token-ui-probe.mjs
 *
 * token-probe.mjs asks the server; this one asks the page. It boots a server with the token on (no
 * DESKWORK_ALLOW_ANON), opens the real page in Chrome, and checks that the page reads its meta token,
 * that a bare fetch is refused while the page's own wrapper succeeds, and that a write made through
 * the page lands. A token that "works" only in curl is not worth shipping.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startChrome, connectOn, sleep } from "./cdp.mjs";

// kick.sh copies the probes flat into the rig, one level above no repo at all: KW_ROOT names the app.
const ROOT = process.env.KW_ROOT || path.resolve(import.meta.dirname, "../..");
const PORT = 9200 + (process.pid % 500);
const BASE = `http://127.0.0.1:${PORT}`;
const CDP = 8600 + (process.pid % 400);
const DATA = mkdtempSync(path.join(tmpdir(), "dw-token-ui-"));

let pass = 0;
let fail = 0;
const verdict = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  ok    ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`); }
};

const env = { ...process.env, PORT: String(PORT), DESKWORK_DATA: DATA, DESKWORK_ASR_AUTOINSTALL: "0" };
delete env.DESKWORK_ALLOW_ANON;
delete env.DESKWORK_API_TOKEN;
const server = spawn(process.execPath, [path.join(ROOT, "server/server.js")], { env, cwd: DATA });
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

const waitFor = async (fn, ms = 15000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if (await fn()) return true; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
};

let chrome = null;
const finish = (code) => {
  try { chrome?.kill(); } catch { /* already gone */ }
  server.kill("SIGTERM");
  try { rmSync(DATA, { recursive: true, force: true }); } catch { /* temp */ }
  if (fail && serverLog) console.log(`\n--- server log ---\n${serverLog.slice(-2000)}`);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : code);
};

try {
  if (!(await waitFor(async () => (await fetch(`${BASE}/api/boot`)).status === 401))) {
    console.log("  FAIL  the probe server never came up behind the gate");
    fail++;
    finish(1);
  }
  chrome = await startChrome(`${BASE}/`, CDP);
  const c = await connectOn(CDP, String(PORT));
  const rendered = await waitFor(async () => c.js("!!document.querySelector('#pad') && !!document.querySelector('#stacks') && !!document.querySelector('#btnShelf')"), 15000);
  verdict("the desk shell mounts with the gate on", rendered);

  const meta = await c.js("document.querySelector('meta[name=\"deskwork-token\"]')?.content || ''");
  verdict("the page holds the token from its own HTML", (meta || "").length >= 32);

  const bare = await c.js("fetch('/api/boot').then((r) => r.status)");
  verdict("a bare fetch from the page is refused", bare === 401, `got ${bare}`);

  const wrapped = await c.js("dwFetch('/api/boot').then((r) => r.status)");
  verdict("the page's wrapper is accepted", wrapped === 200, `got ${wrapped}`);

  const before = await c.js("dwFetch('/api/boot').then((r) => r.json()).then((b) => b.workspaces.length)");
  const post = await c.js(`dwFetch('/api/workspaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'probe desk' }) }).then((r) => r.status)`);
  verdict("a write through the page lands", post === 200, `got ${post}`);
  const after = await c.js("dwFetch('/api/boot').then((r) => r.json()).then((b) => b.workspaces.length)");
  verdict("the written desk is in the next read", after === before + 1, `${before} → ${after}`);

  const bad = await c.js("fetch('/api/boot', { headers: { 'x-deskwork-token': 'wrong' } }).then((r) => r.status)");
  verdict("a wrong token from the page is refused", bad === 401, `got ${bad}`);

  verdict("the assistant repair action is in Settings", await c.js("!!document.querySelector('#btnRepairAssistant')"));

  const refused = c.logs.filter((l) => /content security policy|refused to/i.test(l));
  verdict("nothing was refused by the page's policy", refused.length === 0, refused.join(" | ").slice(0, 300));
  verdict("no page exception while all that happened", c.logs.filter((l) => l.startsWith("EXCEPTION")).length === 0, c.logs.join(" | ").slice(0, 300));
} catch (e) {
  console.log(`  FAIL  the probe itself failed — ${e.message}`);
  fail++;
}

finish(0);