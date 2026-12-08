/* AC-5 · catch-up — the listener was away and the desks kept needing things.
   The honest shape of that is the browser being shut and opened again: the worker, its claims and
   the human's two preferences are all that survived, and the server's ledger is the memory in
   between. Four desks raise needs while the browser is gone; when it comes back the human must hear
   about them — one banner per desk, oldest need first, three at most and then one honest line about
   the rest, every one of them claimed so a second tab does not say it again.
   Exits non-zero on any FAIL. */
import { startChrome, connect, sleep } from "./cdp.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
const CDP = "http://127.0.0.1:9333";
const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

/* The rig copies the human's real desks, and that desk really does have unread memos. A banner for
   it is correct behaviour — and would be counted as this probe's own, so every desk this probe is
   not measuring is read clean first, through the app's own route, on the rig's copy only. */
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
const newDesk = async (name) =>
  (await fetch(BASE + "/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) })).json();
const need = async (ws, body) =>
  (await fetch(`${BASE}/api/probe/need?ws=${ws}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const logLines = () => { try { return readFileSync("/tmp/kw-rig/server.log", "utf8"); } catch { return ""; } };
const shutChrome = () => { try { execFileSync("pkill", ["-9", "-f", "chrome-profile-9333"]); } catch { /* already gone */ } };

/* every desk this probe measures is its own: the human's real desk has news that is genuinely its own */
const home = await newDesk("Quiet Home");
const desks = [];
for (const name of ["Sleep One", "Sleep Two", "Sleep Three", "Sleep Four"]) desks.push(await newDesk(name));
await silenceOtherDesks([home.id, ...desks.map((d) => d.id)]);

/* ---- a browser that has been to this desk once: it registered the worker and told it the human's
   two preferences. Everything after this happens with the browser shut. ---- */
rmSync("/tmp/kdbug/chrome-profile-9333", { recursive: true, force: true });
/* headless Chrome hands out the forced grant to a browser session, not to a profile, so it is given
   before the desk is opened — a page that loads first would be judged by the state it had on arrival */
await startChrome("about:blank");
let c = await connect("");
await c.send("Browser.setPermission", { permission: { name: "notifications" }, setting: "granted", origin: BASE });
await c.send("Page.navigate", { url: `${BASE}/?ws=${home.id}` });
await sleep(2600);
c = await connect("8899");
ok("the worker came up and took the preferences it will need when it is alone", (await c.js(`swHeard`)) === true);
const quiet = await c.js(`(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length)()`);
ok("and it announced nothing at a desk that wanted nothing", quiet === 0, String(quiet));

shutChrome();
await sleep(1200);

/* ---- the human is away: four desks, four needs, nothing listening ---- */
const before = (await (await fetch(`${BASE}/api/notify/log`)).json()).log.length;
for (const [i, d] of desks.entries()) {
  if (i < 2) await need(d.id, { need: "memo", turn: 20 + i, headline: `papers are waiting at ${d.name}` });
  else if (i === 2) await need(d.id, { need: "question", qid: `q${i}`, title: `an answer is owed at ${d.name}` });
  else await need(d.id, { need: "error", headline: `the assistant stepped away at ${d.name}` });
  await sleep(180);
}
await sleep(1800);
const mid = (await (await fetch(`${BASE}/api/notify/log`)).json()).log;
ok("nothing was knocked while nobody could hear it", mid.length === before, `${mid.length - before} new rows`);
ok("and the server said out loud that nobody was listening",
  /nobody was listening/.test(logLines()), (logLines().match(/nobody was listening.*/) || ["—"])[0].slice(0, 78));

/* ---- the human comes back: the browser is started again on the same profile ---- */
await startChrome("about:blank");
c = await connect("");
await c.send("Browser.setPermission", { permission: { name: "notifications" }, setting: "granted", origin: BASE });
await c.send("Page.navigate", { url: `${BASE}/?ws=${home.id}` });
const until = Date.now() + 7000;
let ns = [];
while (Date.now() < until) {
  await sleep(400);
  ns = await c.js(`(async () => { const r = await navigator.serviceWorker.ready; const n = await r.getNotifications(); return n.map(x => ({ title: x.title, body: x.body, tag: x.tag })); })()`).catch(() => []);
  if (ns.length >= 4) break;
}
const took = 7000 - (until - Date.now());
ok("one banner per desk that needed something, within five seconds of coming back", ns.length === 4 && took < 5000, `${ns.length} banners ${took}ms after the window came back`);
const deskBanners = ns.filter((n) => n.tag !== "kw-catchup-rollup");
ok("three at most, then one line about the rest", deskBanners.length === 3 && ns.length === 4, JSON.stringify(ns.map((n) => n.tag)));
/* Which three get said is decided by age; the delivery order of three banners raised in the same
   second is not, because each one asks the server for its desk's name before it can be worded. */
const said = deskBanners.map((n) => n.title.split(" — ")[0]).sort();
ok("the three oldest needs are the three that speak",
  said.join(",") === [desks[0].name, desks[1].name, desks[2].name].sort().join(","), JSON.stringify(said));
const rollup = ns.find((n) => n.tag === "kw-catchup-rollup");
ok("the newest desk is rolled up, not dropped", rollup && /4 desks needed you/.test(rollup.title), JSON.stringify(rollup?.title));
ok("each banner says what is waiting there", deskBanners[0]?.body.includes(desks[0].name), JSON.stringify(deskBanners[0]?.body));

const claims = await c.js(`JSON.parse(localStorage.getItem("deskwork.claims") || "[]")`);
const keys = [...new Set(claims.map((x) => x.key))];
ok("every one of them is claimed, so no second tab says it again", keys.length >= 4, `${keys.length} claims`);

await (await fetch(`${CDP}/json/new?${BASE}/?ws=${home.id}`, { method: "PUT" })).json();
await sleep(2500);
const again = await c.js(`(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length)()`);
ok("opening another tab does not repeat a single one of them", again === 4, String(again));

const title = await c.js(`document.title`);
ok("the tab itself carries the count of desks waiting", /^\(\d\) DeskWork/.test(title), title);

const tail = (await (await fetch(`${BASE}/api/notify/log`)).json()).log.slice(-4);
console.log("knock log:", JSON.stringify(tail.map((r) => `${r.outcome}${r.why ? " — " + r.why : ""}`)));
console.log(fails ? `\n${fails} FAIL` : "\nall passed");
process.exit(fails ? 1 : 0);
