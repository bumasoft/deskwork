#!/usr/bin/env node
/* The first four steps, clicked the way a person clicks them.
 *
 *   node tools/probe/setup-probe.mjs
 *
 * Boots a server with a throwaway data folder and a throwaway HOME (so it can never read or write the
 * developer's own pi credentials), opens the real page in Chrome, and walks the setup sheet: welcome →
 * a provider key → optional tools → ready. It also proves the summon gate before a model exists and
 * that the first desk arrives with its welcome note.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { connectOn, sleep, startChrome } from "./cdp.mjs";

// kick.sh copies the probes flat into the rig, one level above no repo at all: KW_ROOT names the app.
const ROOT = process.env.KW_ROOT || path.resolve(import.meta.dirname, "../..");
const PORT = 9250 + (process.pid % 300);
const CDP = 8750 + (process.pid % 200);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), "dw-setup-data-"));
const HOME = mkdtempSync(path.join(tmpdir(), "dw-setup-home-"));

let pass = 0;
let fail = 0;
const verdict = (name, ok, extra = "") => {
  if (ok) { pass++; console.log(`  ok    ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`); }
};

const env = { ...process.env, PORT: String(PORT), DESKWORK_DATA: DATA, HOME, DESKWORK_ASR_AUTOINSTALL: "0" };
for (const k of ["DESKWORK_ALLOW_ANON", "DESKWORK_API_TOKEN", "DESKWORK_PI_BIN"]) delete env[k];
const server = spawn(process.execPath, [path.join(ROOT, "server/server.js")], { env, cwd: ROOT });
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

const waitFor = async (fn, ms = 20000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if (await fn()) return true; } catch { /* not yet */ }
    await sleep(150);
  }
  return false;
};

let chrome = null;
const finish = (code) => {
  try { chrome?.kill(); } catch { /* gone */ }
  server.kill("SIGTERM");
  try { rmSync(DATA, { recursive: true, force: true }); } catch { /* temp */ }
  try { rmSync(HOME, { recursive: true, force: true }); } catch { /* temp */ }
  if (fail && serverLog) console.log(`\n--- server log ---\n${serverLog.slice(-1500)}`);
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
  const q = (js) => c.js(js);

  verdict("the setup sheet opens on a fresh machine", await waitFor(async () => (await q("!document.querySelector('#setupScrim').classList.contains('hidden')")) === true));
  verdict("it starts at the welcome page", (await q("document.querySelector('#setupTitle').textContent")) === "welcome");

  /* A person who cannot see the sheet still needs to be able to fill it in. */
  const D = "document.querySelector('#setupModal')";
  verdict("the sheet is a real dialog", (await q(`${D}.getAttribute('role') === 'dialog' && ${D}.getAttribute('aria-modal') === 'true' && ${D}.getAttribute('aria-labelledby') === 'setupTitle'`)) === true);
  verdict("focus is inside the sheet", (await q(`${D}.contains(document.activeElement)`)) === true);

  /* Tab must cycle inside the sheet, not wander out onto the desk behind it. */
  await q(`(()=>{const f=[...${D}.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter(e=>e.offsetParent!==null);f[f.length-1].focus();window.__first=f[0];window.__last=f[f.length-1];})()`);
  for (const type of ["rawKeyDown", "keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  await sleep(200);
  verdict("Tab from the last control wraps to the first", (await q("document.activeElement === window.__first")) === true);

  /* The card itself. It shipped with UA buttons, a label column wider than the modal and a hint cut off
     with an ellipsis; these measure the layout rather than trusting the stylesheet. */
  const geom = async () =>
    JSON.parse(
      await q(`JSON.stringify((()=>{
        const m=document.querySelector('#setupModal'), b=document.querySelector('#setupBody');
        const r=(el)=>el?el.getBoundingClientRect():null;
        const title=$("#setupTitle").getBoundingClientRect(), para=r(b.querySelector('.setpara')), hint=$("#setupHint");
        const next=$("#setupNext").getBoundingClientRect();
        const sel=r(document.querySelector('#setupProvider')), key=r(document.querySelector('#setupKey'));
        const cs=getComputedStyle($("#setupNext"));
        return {
          titleLeft: Math.round(title.left-m.getBoundingClientRect().left),
          paraLeft: para?Math.round(para.left-m.getBoundingClientRect().left):null,
          nextH: Math.round(next.height), nextLines: Math.round(next.height/parseFloat(cs.lineHeight||"16")),
          nextRight: Math.round(m.getBoundingClientRect().right-next.right),
          hintCut: hint.scrollWidth > hint.clientWidth + 1,
          bodyOverflowX: b.scrollWidth > b.clientWidth + 1,
          selH: sel?Math.round(sel.height):null, keyH: key?Math.round(key.height):null,
          selRight: sel?Math.round(m.getBoundingClientRect().right-sel.right):null,
          selW: sel?Math.round(sel.width):null, keyW: key?Math.round(key.width):null,
        };
      })())`),
    );
  const g0 = await geom();
  verdict("the title lines up with the body text", g0.titleLeft === g0.paraLeft, JSON.stringify(g0));
  verdict("the hint is not cut to an ellipsis", g0.hintCut === false);
  verdict("the primary button is one line and inside the card", g0.nextLines <= 1 && g0.nextRight > 0, `h=${g0.nextH} right=${g0.nextRight}`);
  verdict("the body never scrolls sideways", g0.bodyOverflowX === false);

  /* The welcome note is on the desk behind the sheet, not a blank surface. */
  verdict("the first desk carries a welcome note", await waitFor(async () => (await q("document.querySelectorAll('#stacks .sheet').length")) >= 1));

  /* The gate: close the sheet and try to summon with no model. The sheet must come back, not a turn. */
  await q("document.querySelector('#setupClose').click()");
  await sleep(300);
  await q("document.querySelector('#padText').value = 'hello'; document.querySelector('#pad').requestSubmit()");
  verdict("summoning with no model reopens setup", await waitFor(async () => (await q("!document.querySelector('#setupScrim').classList.contains('hidden')")) === true));

  await q("document.querySelector('#setupNext').click()"); // welcome → connect
  await sleep(300);
  const g1 = await geom();
  verdict("the provider and key controls are the same height", g1.selH === g1.keyH, `select=${g1.selH} key=${g1.keyH}`);
  verdict("the provider control fits inside the card", g1.selRight > 0, `right margin=${g1.selRight}`);
  verdict("both fields span the same width", g1.selW === g1.keyW, `select=${g1.selW} key=${g1.keyW}`);
  verdict("the connected-state buttons are one line", g1.nextLines <= 1);

  verdict("the second step asks for a model", (await q("document.querySelector('#setupTitle').textContent")) === "connect a model");
  verdict("its fields carry labels", (await q(`!!document.querySelector('label[for="setupProvider"]') && !!document.querySelector('label[for="setupKey"]')`)) === true);
  verdict("the step refuses to move without a model", (await q("document.querySelector('#setupNext').disabled")) === true);

  await q("document.querySelector('#setupProvider').value = 'openrouter'");
  await q("document.querySelector('#setupKey').value = 'sk-or-v1-probe-probe-probe-probe'");
  await q("document.querySelector('#setupConnect').click()");
  const connected = await waitFor(async () => (await q("!document.querySelector('#setupModelGroup').classList.contains('hidden')")), 30000);
  verdict("a key connects and reveals the provider's models", connected);
  verdict("a model is preselected", (await q("document.querySelector('#setupModel')?.options.length || 0")) > 0);
  verdict("the next button is unlocked", (await q("document.querySelector('#setupNext').disabled")) === false);

  await q("document.querySelector('#setupNext').click()"); // → optional tools
  await sleep(300);
  verdict("the third step offers the optional tools", (await q("document.querySelector('#setupTitle').textContent")) === "optional tools");

  await q("document.querySelector('#setupNext').click()"); // → ready (writes .setup.json)
  await sleep(800);
  verdict("the last step is ready", await waitFor(async () => (await q("document.querySelector('#setupTitle').textContent")) === "ready", 5000));
  verdict("setup was recorded on disk", existsSync(path.join(DATA, ".setup.json")));

  const saved = existsSync(path.join(DATA, ".setup.json")) ? JSON.parse(readFileSync(path.join(DATA, ".setup.json"), "utf8")) : {};
  verdict("the chosen model was written into pi's settings", !!saved.model, JSON.stringify(saved).slice(0, 120));
  const authPath = path.join(DATA, "server/pi-home/auth.json");
  const auth = existsSync(authPath) ? JSON.parse(readFileSync(authPath, "utf8")) : {};
  verdict("the key landed in the app's own auth file", auth?.openrouter?.type === "api_key" && auth.openrouter.key.startsWith("sk-or-v1-"));

  /* Escape closes the sheet (the keyboard's way out) and the page keeps working behind it. */
  for (const type of ["rawKeyDown", "keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(300);
  verdict("Escape closes the sheet", (await q("document.querySelector('#setupScrim').classList.contains('hidden')")) === true);
  await q("openSetup()");
  await sleep(300);
  verdict("the sheet can be reopened", (await q("!document.querySelector('#setupScrim').classList.contains('hidden')")) === true);
  await q("document.querySelector('#setupClose').click()"); // the ✕ is still the way out
  await sleep(400);
  verdict("the sheet closes", (await q("document.querySelector('#setupScrim').classList.contains('hidden')")) === true);

  const st = await q("dwFetch('/api/setup').then(r => r.json())");
  verdict("the app now considers itself set up", st?.complete === true && st?.model?.connected === true);
  verdict("no page exception during the whole walk", c.logs.filter((l) => l.startsWith("EXCEPTION")).length === 0, c.logs.join(" | ").slice(0, 300));
} catch (e) {
  console.log(`  FAIL  the probe itself failed — ${e.message}`);
  fail++;
}

finish(0);