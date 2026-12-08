#!/usr/bin/env node
/* One command that refuses to build a release whose numbers disagree with themselves.
 *
 *   npm run build:check
 *
 * Checks: package.json version ↔ CHANGELOG.md ↔ the tag being built; the signing hook and entitlements
 * exist; the app bundle will contain the assistant and will not contain the probes; and the pinned pi
 * matches whatever is in vendor/ (when it has been fetched).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PI_PIN } from "../server/pi-version.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const problems = [];
const notes = [];

const pkg = JSON.parse(read("package.json"));
const version = pkg.version;

/* ---- version ↔ changelog ---- */
let changelog = "";
try {
  changelog = read("CHANGELOG.md");
} catch {
  problems.push("CHANGELOG.md is missing");
}
if (changelog && !new RegExp(`^##\\s*\\[?${version.replace(/\./g, "\\.")}\\]?`, "m").test(changelog)) {
  problems.push(`CHANGELOG.md has no "## ${version}" section`);
}

/* ---- version ↔ tag ---- */
const ref = process.env.GITHUB_REF_NAME || "";
const fromCi = /^v\d+\.\d+\.\d+/.test(ref);
if (fromCi) {
  if (ref !== `v${version}`) problems.push(`the tag is ${ref} but package.json says ${version}`);
  else notes.push(`tag ${ref} matches package.json`);
} else {
  try {
    const tag = execFileSync("git", ["describe", "--tags", "--exact-match"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (/^v\d+\.\d+\.\d+/.test(tag) && tag !== `v${version}`) problems.push(`HEAD is tagged ${tag} but package.json says ${version}`);
    else if (/^v\d+\.\d+\.\d+/.test(tag)) notes.push(`tag ${tag} matches package.json`);
  } catch {
    notes.push("no exact tag at HEAD (not a release build)");
  }
}

/* ---- what the installer must and must not contain ---- */
const files = pkg.build?.files || [];
if (!files.includes("vendor/**")) problems.push('build.files must include "vendor/**" — otherwise the app ships without its assistant');
if (files.includes("tools/**")) problems.push('build.files must not include "tools/**" — the probes are not part of the app');
if (!pkg.build?.afterSign) problems.push("build.afterSign is not set — nothing would notarize the DMG");
if (!pkg.build?.mac?.hardenedRuntime) problems.push("hardenedRuntime is off — notarization requires it");
for (const rel of [pkg.build?.mac?.entitlements, pkg.build?.mac?.entitlementsInherit, pkg.build?.afterSign]) {
  if (rel && !existsSync(path.join(ROOT, rel))) problems.push(`${rel} does not exist`);
}
if (pkg.build?.mac?.identity === null) problems.push("mac.identity is null — release builds must be able to pick a Developer ID");

/* ---- pinned assistant ---- */
if (existsSync(path.join(ROOT, "vendor/pi/package.json"))) {
  const vendored = JSON.parse(read("vendor/pi/package.json")).version;
  if (vendored !== PI_PIN) problems.push(`vendor/pi is ${vendored} but server/pi-version.js pins ${PI_PIN} — run npm run fetch:pi`);
  else notes.push(`assistant ${PI_PIN} is vendored`);
  /* pi keeps its image decoder outside the bundle and treats a missing one as "no images this
     turn", so a runtime without it ships an assistant that silently drops every picture. */
  try {
    notes.push(`image decoder ${JSON.parse(read("vendor/pi/node_modules/@silvia-odwyer/photon-node/package.json")).version}`);
  } catch {
    problems.push("vendor/pi has no image decoder — the assistant could not see a picture; run npm run fetch:pi -- --deps-only");
  }
} else {
  notes.push(`vendor/pi is not fetched yet (npm run fetch:pi installs ${PI_PIN})`);
}

for (const n of notes) console.log(`  · ${n}`);
if (problems.length) {
  console.error(`\nbuild:check FAILED (${version})`);
  for (const p of problems) console.error(`  ✗ ${p}`);
  process.exit(1);
}
console.log(`build:check passed for ${version}`);