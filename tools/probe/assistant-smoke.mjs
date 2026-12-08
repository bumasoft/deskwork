#!/usr/bin/env node
/* Is the assistant runtime actually there, and does it answer?
 *
 *   node tools/probe/assistant-smoke.mjs
 *
 * No model, no credentials, no network: pi is seated in its RPC mode with a throwaway home, asked
 * for its state, and expected to answer in the protocol this app speaks. That is the difference
 * between "the tarball unpacked" and "the assistant can take a seat" — and it is the check that fails
 * loudly when a pi upgrade changes the framing.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { killRpc, onRpcLines, piRuntime, piStatus, spawnRpc } from "../../server/pi.js";
import { PI_PIN } from "../../server/pi-version.js";

/* A real 2x2 PNG: the read tool sends every picture through resizeImage, decoder or no decoder, so
   this is enough to prove the decoder is there. */
const TINY_PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGO4o6EBRAwQCgAjrgSxn17XlQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

const pass = [];
const fail = [];
const verdict = (name, ok, extra = "") => (ok ? pass : fail).push(`${name}${extra ? ` — ${extra}` : ""}`);

const home = mkdtempSync(path.join(tmpdir(), "dw-pi-smoke-"));
let proc = null;
const done = (code) => {
  if (proc) killRpc(proc);
  try { rmSync(home, { recursive: true, force: true }); } catch { /* temp */ }
  for (const line of pass) console.log(`  ok    ${line}`);
  for (const line of fail) console.log(`  FAIL  ${line}`);
  console.log(`\n${pass.length} passed, ${fail.length} failed`);
  process.exit(fail.length ? 1 : code);
};

try {
  const rt = piRuntime();
  console.log(`  runtime: ${rt.source}${rt.script ? ` (${rt.script})` : ` (${rt.cmd})`}`);
  const status = await piStatus();
  verdict("a runtime is found", ["bundled", "repaired", "override", "system"].includes(status.source), status.source);
  verdict("it starts and reports a version", status.ok === true, status.detail || "");
  verdict("the version is inside the supported range", status.ready === true, `${status.version} ${status.hint}`.trim());
  if (status.source === "bundled" || status.source === "repaired") {
    verdict("the shipped copy is the pinned version", status.version === PI_PIN, `${status.version} vs ${PI_PIN}`);
  }

  /* Pictures are the one capability that fails without a word: pi keeps its image decoder outside
     the bundle, and a missing decoder makes resizeImage return nothing rather than throw, so the
     colour or the size of an image the human laid on the desk simply never reaches the model. A
     runtime that starts and answers is not yet a runtime that can see. */
  if (rt.script) {
    const vendor = path.resolve(path.dirname(rt.script), "../..");
    try {
      const pi = await import(pathToFileURL(path.join(vendor, "dist/bundle/index.js")).href);
      const resized = await pi.resizeImage(TINY_PNG, "image/png");
      verdict(
        "the runtime can decode a picture",
        !!resized,
        resized ? `${resized.width}x${resized.height}` : "resizeImage() returned nothing — no image decoder beside the bundle (npm run fetch:pi -- --deps-only)",
      );
    } catch (e) {
      verdict("the runtime can decode a picture", false, e.message);
    }
  }

  proc = spawnRpc({
    args: ["--mode", "rpc", "--session-id", "smoke", "--name", "deskwork-smoke", "--no-extensions", "-nc", "-na"],
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: home, PI_OFFLINE: "1" },
  });

  let answered = null;
  let stderr = "";
  proc.stderr.on("data", (d) => (stderr += d));
  onRpcLines(proc, (ev) => {
    if (ev.type === "response" && ev.command === "get_state") answered = ev;
  });
  proc.on("error", (e) => (stderr += `spawn: ${e.message}`));
  proc.stdin.write(`${JSON.stringify({ type: "get_state" })}\n`);

  const until = Date.now() + 25000;
  while (!answered && Date.now() < until) await new Promise((r) => setTimeout(r, 100));

  verdict("it answers get_state over RPC", !!answered, stderr.trim().split("\n").slice(-2).join(" "));
  verdict("the answer is a success", answered?.success === true);
  verdict("the answer belongs to the session we asked for", answered?.data?.sessionId === "smoke", answered?.data?.sessionId);
  verdict("no module-resolution noise on stderr", !/Cannot find (module|package)/.test(stderr), stderr.split("\n")[0]);
} catch (e) {
  fail.push(`the probe itself failed — ${e.message}`);
}

done(0);