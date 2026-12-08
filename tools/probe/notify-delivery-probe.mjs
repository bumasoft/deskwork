/* AC-3 / AC-4 / AC-6 / AC-8 / AC-9 — one need, one banner, in the right tag, at the right desk.
   Three tabs all sit on desk A; the questions and the memos happen at desk B. Permission is granted
   the way the root cause was proven (Browser.setPermission) and the assertion primitive is
   registration.getNotifications(), which is what Chrome actually has on screen.
   Exits non-zero on any FAIL. */
import { startChrome, connect, sleep } from "./cdp.mjs";
import { rmSync } from "node:fs";
const CDP = "http://127.0.0.1:9333";
const BASE = "http://127.0.0.1:8899";

/* The rig copies the human's real desks, and the real desk really does have unread memos. A banner
   for one of those is correct behaviour — and would be counted as this probe's own, so every desk
   this probe is not measuring is read clean first, through the app's own route, on the rig's copy. */
async function silenceOtherDesks(keep) {
  const b = await (await fetch(BASE + "/api/boot")).json();
  for (const w of b.workspaces) {
    if (keep.includes(w.id)) continue;
    const m = await (await fetch(`${BASE}/api/memos?ws=${w.id}`)).json();
    for (const memo of m.memos || []) {
      if (!memo.unread) continue;
      await fetch(`${BASE}/api/memo/read?ws=${w.id}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn: memo.turn }),
      });
    }
  }
}
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

/* a browser with no memory of the last run: no permission, no claims, no localStorage */
rmSync("/tmp/kdbug/chrome-profile-9333", { recursive: true, force: true });

const boot = await (await fetch(BASE + "/api/boot")).json();
/* the desks are made here, not borrowed: the human's own desk has memos that really are unread,
   and a probe that counts banners has to know which ones it caused */
const A = await (await fetch(BASE + "/api/workspaces", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Delivery Home" }),
})).json();
/* the second desk is made here, not assumed: the point of the probe is news at a desk nobody is on */
const B = await (await fetch(BASE + "/api/workspaces", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Ledger Probe" }),
})).json();
await silenceOtherDesks([A.id, B.id]); // before a window opens, or the human's own desk is announced first
await startChrome(`${BASE}/?ws=${A.id}`);
const t1 = await connect("8899");
await t1.send("Browser.setPermission", {
  permission: { name: "notifications" }, setting: "granted", origin: BASE,
});
/* three tabs on the desk the human is looking at: one event must still make one banner */
for (let i = 0; i < 2; i++) { await (await fetch(`${CDP}/json/new?${BASE}/?ws=${A.id}`, { method: "PUT" })).json(); await sleep(900); }
await sleep(2600);
const list = await (await fetch(`${CDP}/json/list`)).json();
const pages = list.filter((t) => t.type === "page" && t.url.includes("8899"));
const tabs = [t1];
for (const p of pages.slice(1, 3)) tabs.push(await connect(p.url));
const T = tabs[0];

ok("three tabs are open on desk A", pages.length >= 3, `${pages.length} pages`);
ok("permission is granted for this origin", (await T.js(`Notification.permission`)) === "granted");
ok("the worker answers as a module worker", (await T.js(`swHeard`)) === true);
const seen = async () => T.js(`(async () => { const r = await navigator.serviceWorker.ready; const ns = await r.getNotifications(); return ns.map(n => ({ title: n.title, body: n.body, tag: n.tag, data: n.data })); })()`);
ok("nothing has been announced yet", (await seen()).length === 0);

const seen2 = seen;
const need = async (ws, body) => (await fetch(`${BASE}/api/probe/need?ws=${ws}`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
})).json();

/* ---- AC-4 · a turn ends at desk B with a note nobody has read ---- */
const MEMO = "the ledger is written and replayable now";
await need(B.id, { need: "memo", turn: 12, headline: MEMO });
await sleep(1500);
let ns = await seen();
ok("a finished turn at another desk arrives within two seconds", ns.length === 1, JSON.stringify(ns.map((n) => n.tag)));
const memoBanner = ns[0];
ok("the memo's banner says what the memo says", memoBanner?.body === MEMO && memoBanner?.data.memo === 12, JSON.stringify(memoBanner?.data));
ok("the banner names the desk it came from", memoBanner?.title.startsWith(B.name), memoBanner?.title);
ok("its tag is the need, not the desk", memoBanner?.tag === `kw-${B.id}-turn`, memoBanner?.tag);

/* ---- AC-3 + AC-8 · and the question that follows does not erase it ---- */
const Q = "should the ledger ride the stream or a poll?";
await need(B.id, { need: "question", qid: "q-7", title: Q });
await sleep(1500);
ns = await seen();
const tags = ns.map((n) => n.tag).sort();
ok("one banner for the question and one for the memo, however many tabs saw them", ns.length === 2, JSON.stringify(tags));
ok("the two needs stand side by side, never on top of each other",
  tags.join(",") === [`${`kw-${B.id}-question`}`, `kw-${B.id}-turn`].sort().join(","), JSON.stringify(tags));
const asking = ns.find((n) => n.tag === `kw-${B.id}-question`);
ok("and carries what was asked", asking?.body === Q.slice(0, 110), JSON.stringify(asking?.body));
ok("clicking it would land on the question itself", asking?.data.desk === B.id && asking?.data.ask === "q-7", JSON.stringify(asking?.data));
const stillDone = await T.js(`(async () => (await (await navigator.serviceWorker.ready).getNotifications({tag:${JSON.stringify(`kw-${B.id}-turn`)}})).length)()`);
ok("an unanswered question never replaces the finished turn behind it", stillDone === 1, String(stillDone));

/* ---- the claims: one announcement per need, mirrored where a human can read it ---- */
const claims = await T.js(`JSON.parse(localStorage.getItem("deskwork.claims") || "[]")`);
const keys = [...new Set(claims.map((c) => c.key))];
ok("the claim keys are desk|need|seq, both needs present",
  keys.some((k) => k === `${B.id}|turn|1`) && keys.some((k) => k === `${B.id}|question|2`), JSON.stringify(keys));

/* ---- AC-7 half A · answering stops the reminders, and says nothing twice ---- */
const whileOpen = await T.js(`(async () => (await fetch("/api/attention").then(x=>x.json())).desks.find(d=>d.id===${JSON.stringify(B.id)}).attention)()`);
ok("the ledger leads with the question while it is open", whileOpen?.need === "question", JSON.stringify(whileOpen));
await need(B.id, { need: "answer", qid: "q-7" });
await sleep(1500);
const afterAnswer = await T.js(`(async () => (await fetch("/api/attention").then(x=>x.json())).desks.find(d=>d.id===${JSON.stringify(B.id)}).attention)()`);
ok("answering it leaves the unread memo as what the desk waits on", afterAnswer?.need === "turn", JSON.stringify(afterAnswer));
/* Counted in the knock log, not in the live list: macOS decides how long a banner stays on screen
   (System Settings → Notifications → Google Chrome → Banners fade, Alerts stay) and `requireInteraction`
   cannot overrule it. What the design owes is that nothing is *said* twice — that is the log's business. */
const postedB = async () => (((await (await fetch(`${BASE}/api/notify/log`)).json()).log || [])
  .filter((r) => r.ws === B.id && /posted/.test(r.outcome || "")).length);
ok("and the memo already announced is not announced again", (await postedB()) === 2, `${await postedB()} posts for desk B`);

/* ---- the human came back to the desk: a need there is seen, not shouted about ---- */
await T.js(`swTell({ type: "presence", desk: ${JSON.stringify(A.id)}, visible: true, focused: true })`);
await sleep(200);
await need(A.id, { need: "memo", turn: 3, headline: "papers are on this desk" });
await sleep(1600);
ns = await seen();
const mine = ns.filter((n) => n.tag.startsWith(`kw-${A.id}`));
const logNow = ((await (await fetch(`${BASE}/api/notify/log`)).json()).log || []);
const claimsNow = await T.js(`JSON.parse(localStorage.getItem("deskwork.claims") || "[]")`);
ok("the desk in front of them makes no sound", mine.length === 0, JSON.stringify(mine.map((n) => n.tag)));
ok("because it was seen, and said so — not because the need went nowhere",
  !logNow.some((r) => r.ws === A.id && /posted/.test(r.outcome || ""))
  && logNow.some((r) => r.ws === A.id && r.outcome === "skipped")
  && (claimsNow || []).some((c) => c.key.startsWith(`${A.id}|`)),
  JSON.stringify(logNow.filter((r) => r.ws === A.id).map((r) => r.outcome)));

/* ---- and the page's own row tells the truth about all of this ---- */
const hint = await T.js(`(async () => { await openSettings(); return document.querySelector("#notifyHint").textContent; })()`);
ok("Settings says the knocks are allowed and what they are for", /Allowed by the browser/.test(hint), JSON.stringify(hint.slice(0, 70)));

const logs = await (await fetch(`${BASE}/api/notify/log`)).json();
const posted = (logs.log || []).filter((r) => /posted/.test(r.outcome || ""));
ok("every banner is accounted for in the server's knock log", posted.length === 2, `${posted.length} posted rows`);
ok("the need it stayed quiet about is in the log too",
  (logs.log || []).some((r) => r.outcome === "skipped" && r.ws === A.id), JSON.stringify((logs.log || []).map((r) => r.outcome)));
ok("and none of them threw", !(logs.log || []).some((r) => /throw/.test(r.outcome || "")));

console.log(fails ? `\n${fails} FAIL` : "\nall passed");
process.exit(fails ? 1 : 0);
