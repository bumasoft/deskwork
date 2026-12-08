/* AC-1 / AC-2 — the ask, and a Settings row that cannot lie.
   A fresh profile, permission left at `default`, nothing in localStorage: DeskWork must not make a
   sound, must not ask without a click behind the question, must ask at most twice, and the
   Notifications row must not read "on" while the browser has not granted anything.
   Exits non-zero on any FAIL. */
import { startChrome, connect, sleep } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

import { rmSync } from "node:fs";

const boot = await (await fetch(BASE + "/api/boot")).json();
const desk = boot.workspaces[0];
/* A genuinely untouched browser is the whole subject of this probe: a profile left over from another
   run carries a permission decision — and once any probe has asked without a real click behind it,
   Chrome has quietly recorded "deny" for good, which is a fact about the last run, not about this one. */
rmSync("/tmp/kdbug/chrome-profile-9333", { recursive: true, force: true });
/* And the undecided state has to be *installed*, not inherited: this Chrome has no CDP way back to
   "not decided yet" (only granted/denied), and a brand-new headless profile starts blocked. So the
   permission surface is replaced in the page itself, before any of DeskWork's scripts run, and stays
   replaced across the reloads below. The subject here is what DeskWork does when the browser has not
   agreed to anything — including that it never pretends otherwise. */
const UNDECIDED = `(() => {
  window.__asked = 0;
  const perm = "default";
  Object.defineProperty(Notification, "permission", { get: () => perm, configurable: true });
  Notification.requestPermission = () => { window.__asked++; return Promise.resolve(perm); };
})()`;
await startChrome("about:blank");
const c = await connect("");
await c.send("Page.enable");
await c.send("Page.addScriptToEvaluateOnNewDocument", { source: UNDECIDED });
await c.send("Page.navigate", { url: `${BASE}/?ws=${desk.id}` });
await sleep(1800);

/* a clean browser: no permission decision, no preference, no ask counter, no claims */
await c.js(`localStorage.clear(); location.href = ${JSON.stringify(`${BASE}/?ws=${desk.id}`)}`);
await sleep(2200);
const c2 = await connect("8899");
const js = (e) => c2.js(e);

ok("the browser was never asked (permission is still default)", (await js(`Notification.permission`)) === "default", await js(`Notification.permission`));
ok("nothing was announced while nobody had agreed to hear it",
  (await js(`(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length)()`)) === 0);
ok("DeskWork did not ask on its own initiative", (await js(`window.__asked`)) === 0);
ok("the worker is running as a module worker (it shares notify-core with the page)",
  (await js(`swHeard`)) === true);

/* AC-1 · one sentence, one click behind it */
const primer = await js(`(() => { const b = document.querySelector("#notifyPrimer"); return { shown: !b.classList.contains("hidden"), text: b.textContent.trim().slice(0, 60) }; })()`);
ok("the ask is a sentence on the page, once", primer.shown === true, JSON.stringify(primer));
await js(`document.querySelector("#primerYes").click()`);
await sleep(400);
ok("clicking it is what calls requestPermission", (await js(`window.__asked`)) === 1, `asked=${await js("window.__asked")}`);
ok("and the browser was asked at most that one time so far", (await js(`Number(localStorage.getItem("deskwork.notifyAsk")||0)`)) === 1);

/* AC-2 · the row cannot read "on" without the permission behind it */
await js(`localStorage.setItem("deskwork.notify", "on"); document.querySelector("#btnGear").click();`);
await sleep(700);
const row = await js(`({ checked: document.querySelector("#setNotify").checked, disabled: document.querySelector("#setNotify").disabled, hint: document.querySelector("#notifyHint").textContent })`);
ok("the Notifications row cannot read on while the browser says not-yet", row.checked === false, JSON.stringify(row));
ok("and it says what is missing rather than nothing", /not been asked|blocking/i.test(row.hint), JSON.stringify(row.hint.slice(0, 90)));
const priv = await js(`({ exists: !!document.querySelector("#setNotifyPrivate"), checked: document.querySelector("#setNotifyPrivate")?.checked })`);
ok("the desk's words are kept off the lock screen only when asked for", priv.exists === true && priv.checked === false, JSON.stringify(priv));
const knock = await js(`(async () => { document.querySelector("#setNotifyKnock").click(); await new Promise(r => setTimeout(r, 900)); return document.querySelector("#notifyKnock").textContent; })()`);
ok("the test knock reports an outcome, never an intention", /not attempted|permission/i.test(knock), JSON.stringify(knock));
const log = await js(`(async () => { await renderNotifyLog(); return document.querySelector("#notifyLog").textContent; })()`);
ok("and the attempt is in the log the human can read", /not attempted/.test(log), JSON.stringify(log.slice(0, 110)));

/* declined: the sentence does not come back, and nothing barks later */
await js(`localStorage.clear(); localStorage.setItem("deskwork.notifyAsk", "0")`);
await js(`location.reload()`);
await sleep(2000);
const c3 = await connect("8899");
await js(`document.querySelector("#primerNo").click()`);
await sleep(300);
ok("after a decline the sentence is gone, and stays gone",
  (await js(`document.querySelector("#notifyPrimer").classList.contains("hidden")`)) === true);
await js(`location.reload()`);
await sleep(2000);
const c4 = await connect("8899");
ok("a reload does not forget that it was turned down",
  (await js(`document.querySelector("#notifyPrimer").classList.contains("hidden")`)) === true);
ok("and still nothing has been posted",
  (await js(`(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length)()`)) === 0);

console.log(fails ? `\n${fails} FAIL` : "\nall passed");
process.exit(fails ? 1 : 0);
