#!/usr/bin/env node
/* Fetch the pinned assistant runtime into a folder — the app's own copy of pi.
 *
 *   npm run fetch:pi                     → vendor/pi in this checkout (build time)
 *   npm run fetch:pi -- --check          → say which version is installed, fetch nothing
 *   node scripts/fetch-pi.mjs --dest DIR → the app's repair action, into its data folder
 *
 * The version is pinned in server/pi-version.js, the tarball comes from the npm registry, and its
 * sha512 is checked against the registry's own integrity string before anything is unpacked. The
 * download is unpacked beside the target and moved into place only once it is whole, so a failed
 * fetch can never leave a half-written runtime where the app expects one.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PI_PIN } from "../server/pi-version.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const arg = (name) => (argv.indexOf(name) >= 0 ? argv[argv.indexOf(name) + 1] : "");
const DEST = path.resolve(arg("--dest") || path.join(ROOT, "vendor/pi"));
const MARK = path.join(DEST, ".deskwork.json");
const REGISTRY = "https://registry.npmjs.org/@earendil-works/pi-coding-agent";
const say = (line) => console.log(`[fetch-pi] ${line}`);

const installed = () => {
  try {
    const mark = JSON.parse(readFileSync(MARK, "utf8"));
    const pkg = JSON.parse(readFileSync(path.join(DEST, "package.json"), "utf8"));
    return pkg.version === mark.version ? pkg.version : `${mark.version} (folder says ${pkg.version})`;
  } catch {
    return "";
  }
};

/* ---- the one package pi needs beside its bundle ----
   pi ships as a single bundle that inlines everything it uses except @silvia-odwyer/photon-node, a
   Rust/WASM decoder its image pipeline imports at runtime. A tarball install never brings a
   node_modules, so without this the assistant is simply blind: every picture it is asked to look at
   is dropped, and the drop is silent — pi treats a missing decoder as "no images this turn", and the
   model is handed `[Image omitted: could not be resized below the inline image size limit.]` instead.
   Nothing in the app failed, so nothing in the app said so.

   So the decoder is fetched from the registry the way pi is — pinned to the version pi declares in
   its own package.json, sha512-checked against the registry's integrity, unpacked beside the target
   and moved into place once it loads — and `--deps-only` repairs a runtime that already exists
   without re-downloading pi itself, which is what a copy fetched before this existed needs. */
const DECODER = "@silvia-odwyer/photon-node";
const DECODER_DIR = path.join("node_modules", ...DECODER.split("/"));

const decoderIn = (dir) => {
  try {
    return JSON.parse(readFileSync(path.join(dir, DECODER_DIR, "package.json"), "utf8")).version || "";
  } catch {
    return "";
  }
};

/* A file on disk is not a working decoder: the module reads its .wasm at require time. Asking Node
   to load it is the only check that proves pi will be able to see a picture later. */
const decoderLoads = (dir) => {
  const home = path.join(dir, DECODER_DIR);
  let main = "photon_rs.js";
  try {
    main = JSON.parse(readFileSync(path.join(home, "package.json"), "utf8")).main || main;
  } catch {
    return false;
  }
  try {
    execFileSync(process.execPath, ["-e", `const m = require(${JSON.stringify(path.join(home, main))}); if (typeof m.PhotonImage !== "function") process.exit(3);`], {
      stdio: "pipe",
      timeout: 30000,
    });
    return true;
  } catch {
    return false;
  }
};

async function installDecoder(dir) {
  let wanted = "";
  try {
    wanted = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).dependencies?.[DECODER] || "";
  } catch {
    return { ok: false, why: "there is no package.json to read the decoder version from" };
  }
  if (!wanted) return { ok: true, version: "", why: "this pi does not ask for an image decoder" };
  const version = wanted.replace(/^[^0-9]*/, ""); // "0.3.4" and "^0.3.4" both name the same tarball
  if (!/^\d+\.\d+\.\d+/.test(version)) {
    return { ok: false, why: `cannot pin ${DECODER} from "${wanted}" — this script only understands plain versions` };
  }

  say(`fetching the image decoder ${DECODER} ${version}`);
  let meta;
  try {
    const res = await fetch(`https://registry.npmjs.org/${DECODER}/${version}`, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`registry answered ${res.status}`);
    meta = await res.json();
  } catch (e) {
    return { ok: false, why: `could not reach the npm registry (${e.message})` };
  }
  if (!meta?.dist?.tarball) return { ok: false, why: `the registry has no tarball for ${DECODER} ${version}` };

  let buf;
  try {
    const res = await fetch(meta.dist.tarball);
    if (!res.ok) throw new Error(`tarball answered ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    return { ok: false, why: `the download failed (${e.message})` };
  }
  const want = meta.dist.integrity || "";
  const digest = `sha512-${createHash("sha512").update(buf).digest("base64")}`;
  if (want && digest !== want) return { ok: false, why: `integrity mismatch (expected ${want}, got ${digest})` };

  const stage = path.join(dir, ".decoder-incoming");
  const tgz = path.join(dir, ".decoder-incoming.tgz");
  try {
    rmSync(stage, { recursive: true, force: true });
    writeFileSync(tgz, buf);
    mkdirSync(stage, { recursive: true });
    execFileSync("tar", ["-xzf", tgz, "-C", stage, "--strip-components=1"], { stdio: "pipe" });
    const pkg = JSON.parse(readFileSync(path.join(stage, "package.json"), "utf8"));
    if (pkg.version !== version) throw new Error(`the tarball contains ${pkg.version}, not ${version}`);
    if (!existsSync(path.join(stage, "photon_rs_bg.wasm"))) throw new Error("the tarball has no photon_rs_bg.wasm");
    const home = path.join(dir, DECODER_DIR);
    rmSync(home, { recursive: true, force: true });
    mkdirSync(path.dirname(home), { recursive: true });
    renameSync(stage, home);
  } catch (e) {
    rmSync(stage, { recursive: true, force: true });
    return { ok: false, why: e.message };
  } finally {
    rmSync(tgz, { force: true });
  }
  if (!decoderLoads(dir)) return { ok: false, why: "the decoder was unpacked but Node could not load its .wasm" };
  say(`image decoder ${DECODER} ${version} is in place`);
  return { ok: true, version, why: "" };
}

const have = installed();
if (argv.includes("--check")) {
  if (!have) {
    console.log(`${DEST}: not installed (want ${PI_PIN})`);
    process.exit(1);
  }
  const decoder = decoderIn(DEST);
  const missing = "image decoder missing — the assistant cannot see pictures (run with --deps-only)";
  console.log(`${DEST}: pi ${have}${decoder ? ` + image decoder ${decoder}` : ` · ${missing}`}`);
  process.exit(0);
}

/* Repair only the decoder, for whoever has a runtime already and must not re-download pi under a
   conversation that is using it. */
if (argv.includes("--deps-only")) {
  if (!have) {
    console.error(`[fetch-pi] ${DEST} has no pi in it — fetch one without --deps-only first`);
    process.exit(1);
  }
  if (decoderIn(DEST) && decoderLoads(DEST)) {
    console.log(`${DEST}: image decoder ${decoderIn(DEST)} is already in place`);
    process.exit(0);
  }
  const res = await installDecoder(DEST);
  if (!res.ok) {
    console.error(`[fetch-pi] the image decoder could not be installed: ${res.why}`);
    process.exit(1);
  }
  if (!res.version) say(`nothing to install: ${res.why}`);
  process.exit(0);
}

if (have === PI_PIN && !argv.includes("--force")) {
  /* A runtime fetched before the decoder existed is a complete pi with a blind assistant inside it,
     so "already installed" is only the truth once the decoder is in place too. */
  if (!decoderIn(DEST)) {
    say(`pi ${PI_PIN} is in ${DEST}, but its image decoder is missing`);
    const res = await installDecoder(DEST);
    if (!res.ok) {
      console.error(`[fetch-pi] pi ${PI_PIN} is in place, but its image decoder could not be installed: ${res.why}`);
      process.exit(1);
    }
  }
  console.log(`pi ${PI_PIN} is already in ${DEST}`);
  process.exit(0);
}

let meta;
try {
  say(`resolving ${PI_PIN} from the registry`);
  const res = await fetch(`${REGISTRY}/${PI_PIN}`, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`registry answered ${res.status}`);
  meta = await res.json();
} catch (e) {
  console.error(`[fetch-pi] could not reach the npm registry (${e.message}); the app keeps its current copy`);
  process.exit(1);
}

const want = meta?.dist?.integrity || "";
if (!meta?.dist?.tarball) {
  console.error(`[fetch-pi] the registry has no tarball for ${PI_PIN}`);
  process.exit(1);
}

say(`downloading ${meta.dist.tarball}`);
let buf;
try {
  const res = await fetch(meta.dist.tarball);
  if (!res.ok) throw new Error(`tarball answered ${res.status}`);
  buf = Buffer.from(await res.arrayBuffer());
} catch (e) {
  console.error(`[fetch-pi] the download failed (${e.message}); nothing was changed`);
  process.exit(1);
}

const digest = `sha512-${createHash("sha512").update(buf).digest("base64")}`;
if (want && digest !== want) {
  console.error(`[fetch-pi] integrity mismatch — expected ${want}, got ${digest}; nothing was changed`);
  process.exit(1);
}
say(`sha512 verified (${(buf.length / 1024 / 1024).toFixed(1)} MB)`);

/* Unpack next to the target first: a rename is atomic, a half-unpacked runtime is not. */
const stage = `${DEST}.incoming`;
const tgz = `${stage}.tgz`;
mkdirSync(path.dirname(DEST), { recursive: true });
rmSync(stage, { recursive: true, force: true });
rmSync(tgz, { force: true });
writeFileSync(tgz, buf);
mkdirSync(stage, { recursive: true });
try {
  execFileSync("tar", ["-xzf", tgz, "-C", stage, "--strip-components=1"], { stdio: "pipe" });
  const pkg = JSON.parse(readFileSync(path.join(stage, "package.json"), "utf8"));
  if (pkg.version !== PI_PIN) throw new Error(`the tarball contains ${pkg.version}, not ${PI_PIN}`);
  if (!existsSync(path.join(stage, "dist/bundle/cli.js"))) throw new Error("the tarball has no dist/bundle/cli.js");
  /* Before the atomic move, so a runtime is never put in place without the decoder it needs. */
  const decoder = await installDecoder(stage);
  if (!decoder.ok) throw new Error(`the image decoder could not be installed: ${decoder.why}`);
} catch (e) {
  console.error(`[fetch-pi] unpacking failed (${e.message}); nothing was changed`);
  rmSync(stage, { recursive: true, force: true });
  rmSync(tgz, { force: true });
  process.exit(1);
}

rmSync(DEST, { recursive: true, force: true });
renameSync(stage, DEST);
rmSync(tgz, { force: true });
writeFileSync(
  MARK,
  JSON.stringify({ version: PI_PIN, integrity: want, decoder: decoderIn(DEST), fetchedAt: new Date().toISOString() }, null, 2),
);
say(`installed pi ${PI_PIN} into ${DEST}`);