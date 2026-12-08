/* The bug this probe exists for: DeskWork used to register `/sw.js` as a plain script, and a
   service-worker registration keeps the `type` it was born with. On every browser that ran the old
   app — and on an installed DeskWork app window, which looks perfectly healthy while it does this —
   the module worker could never take that address, and "Knock now" answered "the worker is not
   running". So: plant the old registration, load the app, and demand that the worker that answers
   is the module one, that the old registration is gone, and that the button in Settings then tells
   the truth about a real notification (AC-10).
   Exits non-zero on any FAIL. */
import { startChrome, connect, sleep } from "./cdp.mjs";
import { rmSync } from "node:fs";
const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

/* the file the old app registered: a classic script, no imports — the trap in file form.
   knock.py plants it in the rig's copy when LEGACY_SW=1 is set, which is how kick.sh is told to
   run this probe against the world the old app left behind. */

rmSync("/tmp/kdbug/chrome-profile-9333", { recursive: true, force: true });
const boot = await (await fetch(BASE + "/api/boot")).json();
const desk = boot.workspaces[0];

/* ---- a browser that has run the old app: a classic worker owns the scope ---- */
/* a page from this origin that is not the app, so the old worker is in place before app.js ever
   runs — otherwise the app registers its own worker first and the probe proves nothing */
await startChrome(`${BASE}/voice-probe.html`);
let c = await connect("8899");
await c.js(`navigator.serviceWorker.register("/sw.js")`);
await sleep(1500);
const before = await c.js(`(async () => {
  const rs = await navigator.serviceWorker.getRegistrations();
  return rs.map(r => ({ scope: r.scope, src: (r.active || r.waiting || r.installing)?.scriptURL || "?" }));
})()`);
ok("the old registration is in place before the upgrade", /\/sw\.js$/.test(before[0]?.src || ""), JSON.stringify(before));
const legacyAnswer = await c.js(`(async () => {
  const r = (await navigator.serviceWorker.getRegistrations())[0];
  return await new Promise((res) => {
    const on = (e) => { if (e.data?.type === "sw-pong") { navigator.serviceWorker.removeEventListener("message", on); res(e.data.module); } };
    navigator.serviceWorker.addEventListener("message", on);
    r.active.postMessage({ type: "hello" });
    setTimeout(() => res("no answer"), 1500);
  });
})()`);
ok("and it cannot answer as a module worker — the state that silenced every knock", legacyAnswer === false, String(legacyAnswer));
ok("the page it belongs to is not the app", !(await c.js(`typeof initNotify === "function"`)));

/* ---- the upgrade: same profile, same scope, nothing the human has to do by hand ---- */
await c.js(`location.href = ${JSON.stringify(`${BASE}/?ws=${desk.id}`)}`);
await sleep(4000);
c = await connect("8899");
const after = await c.js(`(async () => {
  const rs = await navigator.serviceWorker.getRegistrations();
  return { heard: swHeard, last: (JSON.parse(localStorage.getItem("deskwork.notify.last") || "{}")).why, regs: rs.map(r => (r.active || r.waiting || r.installing)?.scriptURL || "?"),
  sw: (JSON.parse(localStorage.getItem("deskwork.notify.sw") || "{}")).why };
})()`);
ok("the page ends up with a worker it has actually heard from", after.heard === true, JSON.stringify(after).slice(0, 160));
ok("it is the module worker, at its own address", /\/app-sw\.js$/.test(after.regs[0] || ""), JSON.stringify(after.regs));
ok("and exactly one registration is left standing", after.regs.length === 1, JSON.stringify(after.regs));
ok("and the page still says what it retired on the way past", /retired 1 old registration/.test(after.sw), JSON.stringify(after.sw));

/* ---- AC-10: the button the human clicked now reports a fact, not an excuse ---- */
await c.send("Browser.setPermission", { permission: { name: "notifications" }, setting: "granted", origin: BASE });
await sleep(600);
const knock = await c.js(`(async () => {
  document.querySelector("#btnGear").click();
  await new Promise(r => setTimeout(r, 700));
  document.querySelector("#setNotifyKnock").click();
  await new Promise(r => setTimeout(r, 1600));
  return { out: document.querySelector("#notifyKnock").textContent, hint: document.querySelector("#notifyHint").textContent };
})()`);
/* "posted, and Chrome is still holding it" is the honest ceiling: whether macOS puts it on screen, and
   for how long, is not this app's decision. What must not come back is a claim about the screen. */
ok("“Knock now” reports a delivery outcome, not a claim about the screen",
  /posted/.test(knock.out) && !/not attempted|not posted/.test(knock.out), JSON.stringify(knock.out));
const live = await c.js(`(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length)()`);
ok("and there really is one on the system", live === 1, String(live));
ok("the Settings row reads like a truth now", /Allowed by the browser/.test(knock.hint), JSON.stringify(knock.hint.slice(0, 70)));

/* ---- a second load must not churn the registration ---- */
await c.js(`location.reload()`);
await sleep(3500);
c = await connect("8899");
const twice = await c.js(`(async () => ({ heard: swHeard, regs: (await navigator.serviceWorker.getRegistrations()).map(r => (r.active||r.installing)?.scriptURL) }))()`);
ok("reloading does not stack registrations or lose the worker", twice.heard === true && twice.regs.length === 1, JSON.stringify(twice));

console.log(fails ? `\n${fails} FAIL` : "\nall passed");
process.exit(fails ? 1 : 0);
