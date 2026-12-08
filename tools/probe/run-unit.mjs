#!/usr/bin/env node
/* The probes that need neither Chrome nor a server: plain Node, real modules, exit codes.
 *
 * These are the suite CI runs on every push. Anything that needs a browser or a booted server
 * stays behind `npm run test:ui` / `npm run test:probe`, because a test that silently skipped its
 * own subject would be worse than no test.
 *
 *   node tools/probe/run-unit.mjs            all of them
 *   node tools/probe/run-unit.mjs marks      only files whose name contains "marks"
 */
import { spawn } from "node:child_process";
import path from "node:path";

const HERE = import.meta.dirname;
const SUITES = [
  "git-write-unit-probe.mjs", // every refusal the git pane makes, without a browser
  "marks-anchor-unit.mjs", // margin anchoring across four generations of a document
  "reply-bubble-unit.mjs", // the reply a turn ended with, and when it stops being served
  "stream-server-probe.mjs", // the pi bridge's framing, with no pi process
  "token-probe.mjs", // the local API's gate, on a server it boots and throws away
  "team-probe.mjs", // the Team feature: library, toggle, off-state gate, spawn mechanism
];

const filters = process.argv.slice(2);
const chosen = filters.length ? SUITES.filter((f) => filters.some((s) => f.includes(s))) : SUITES;
if (!chosen.length) {
  console.error(`no suite matches ${filters.join(", ")} — known: ${SUITES.join(", ")}`);
  process.exit(2);
}

const run = (file) =>
  new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(HERE, file)], { stdio: "inherit" });
    child.on("close", (code) => resolve({ file, code: code ?? 1, ms: Date.now() - started }));
  });

const failed = [];
for (const file of chosen) {
  console.log(`\n━━ ${file} ${"━".repeat(Math.max(0, 62 - file.length))}`);
  const r = await run(file);
  if (r.code !== 0) failed.push(r);
  console.log(`   ${r.code === 0 ? "ok" : "FAILED"} · ${(r.ms / 1000).toFixed(1)}s`);
}

console.log(`\n${chosen.length - failed.length}/${chosen.length} suites passed`);
if (failed.length) {
  for (const f of failed) console.error(`  failed: ${f.file} (exit ${f.code})`);
  process.exit(1);
}