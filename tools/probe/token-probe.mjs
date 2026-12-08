#!/usr/bin/env node
/* The local API's gate, end to end: a server with the token on, asked the way each real client asks.
 *
 *   node tools/probe/token-probe.mjs
 *
 * Boots its own server on a spare port with a throwaway data folder (no rig, no Chrome, no pi), so it
 * is safe in CI. It proves the three things a refactor could quietly undo: no token means 401, the
 * page's own HTML carries a working token, and the event stream — which cannot send a header — works
 * only through its query-string token.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// kick.sh copies the probes flat into the rig, one level above no repo at all: KW_ROOT names the app.
const ROOT = process.env.KW_ROOT || path.resolve(import.meta.dirname, "../..");
const PORT = 9000 + (process.pid % 800);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), "dw-token-"));

let pass = 0;
let fail = 0;
const verdict = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  ok    ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`); }
};

const env = { ...process.env, PORT: String(PORT), DESKWORK_DATA: DATA, DESKWORK_ASR_AUTOINSTALL: "0" };
delete env.DESKWORK_ALLOW_ANON; // the point of the probe
delete env.DESKWORK_API_TOKEN; // a token from the shell would hide the minting path
const server = spawn(process.execPath, [path.join(ROOT, "server/server.js")], { env, cwd: DATA });
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

const waitFor = async (fn, ms = 10000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if (await fn()) return true; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
};

const finish = (code) => {
  server.kill("SIGTERM");
  try { rmSync(DATA, { recursive: true, force: true }); } catch { /* temp */ }
  if (fail && serverLog) console.log(`\n--- server log ---\n${serverLog.slice(-2000)}`);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : code);
};

try {
  const up = await waitFor(async () => (await fetch(`${BASE}/api/boot`)).status > 0);
  if (!up) {
    console.log("  FAIL  the probe server never came up");
    fail++;
    finish(1);
  }

  const anon = await fetch(`${BASE}/api/boot`);
  verdict("no token is refused (401)", anon.status === 401, `got ${anon.status}`);
  const wrong = await fetch(`${BASE}/api/boot`, { headers: { "x-deskwork-token": "not-the-token" } });
  verdict("a wrong token is refused (401)", wrong.status === 401, `got ${wrong.status}`);

  const page = await fetch(`${BASE}/`);
  const html = await page.text();
  const token = html.match(/name="deskwork-token" content="([^"]+)"/)?.[1] || "";
  verdict("the page carries a token", token.length >= 32, token ? `length ${token.length}` : "no meta tag");

  const authed = await fetch(`${BASE}/api/boot`, { headers: { "x-deskwork-token": token } });
  verdict("the page's token is accepted", authed.status === 200, `got ${authed.status}`);
  const boot = await authed.json().catch(() => ({}));
  verdict("the token is not echoed in a response", !JSON.stringify(boot).includes(token));

  const noStream = await fetch(`${BASE}/api/events`);
  verdict("the stream without a token is refused (401)", noStream.status === 401, `got ${noStream.status}`);
  const badStream = await fetch(`${BASE}/api/events?token=not-the-token`);
  verdict("the stream with a wrong token is refused (401)", badStream.status === 401, `got ${badStream.status}`);

  const ac = new AbortController();
  const stream = await fetch(`${BASE}/api/events?token=${encodeURIComponent(token)}`, { signal: ac.signal });
  verdict("the stream with the token is accepted", stream.status === 200, `got ${stream.status}`);
  verdict("the stream is an event stream", /text\/event-stream/.test(stream.headers.get("content-type") || ""));
  ac.abort();

  const headers = await fetch(`${BASE}/`);
  verdict("the page forbids framing", /frame-ancestors 'none'/.test(headers.headers.get("content-security-policy") || ""));
  verdict("the page is not sniffable", headers.headers.get("x-content-type-options") === "nosniff");

  /* EventSource puts the token in the query, so an access log or a Referer could carry it. The page
     that holds it is same-origin only, and the stream itself is loopback; what we *can* prove here is
     that the token never appears in a route that echoes a request back. */
  const diag = await fetch(`${BASE}/api/diagnostics`, { headers: { "x-deskwork-token": token } });
  const diagText = await diag.text();
  verdict("diagnostics answers with a token", diag.status === 200, `got ${diag.status}`);
  verdict("diagnostics carries no token", !diagText.includes(token));
  verdict("diagnostics names no machine path", !/\/Users\/|\/home\//.test(diagText));
} catch (e) {
  console.log(`  FAIL  the probe itself failed — ${e.message}`);
  fail++;
}

finish(0);