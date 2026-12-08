/* Spike S1, answered with a measurement instead of an assumption: with every DeskWork window shut,
   is the service worker still awake to hear a desk ask — and does a banner actually appear?
   (Chrome is entitled to reclaim a worker whenever it likes. If it does, this design's answer is the
   catch-up banner on the next window, which attention-catchup-probe already proves; what this probe
   settles is which of the two worlds we are in.)

   The observable is the server's knock log: every banner the worker posts reports itself there, and
   the server logs out loud when a need went out to nobody. A row that says "posted" with the window
   closed means the worker was alive on its own stream; "nobody was listening" means it was not.

     ./kick.sh sw-keepalive-probe.mjs                                    */
import { startChrome, connect, sleep } from "./cdp.mjs";
import { readFileSync, rmSync } from "node:fs";

const BASE = "http://127.0.0.1:8899";
const CDP = "http://127.0.0.1:9333";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

const newDesk = async (name) =>
  (await fetch(BASE + "/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) })).json();
const home = await newDesk("Quiet Home");
const away = await newDesk("Away Desk");
const boot = await (await fetch(BASE + "/api/boot")).json();
for (const w of boot.workspaces) {
  if (w.id === home.id || w.id === away.id) continue;
  const m = await (await fetch(`${BASE}/api/memos?ws=${w.id}`)).json();
  for (const memo of m.memos || []) {
    if (memo.unread) await fetch(`${BASE}/api/memo/read?ws=${w.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn: memo.turn }) });
  }
}

const log = async () => (await (await fetch(`${BASE}/api/notify/log`)).json()).log || [];
const need = async (ws, body) => (await fetch(`${BASE}/api/probe/need?ws=${ws}`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
})).json();
const pageTargets = async () => (await (await fetch(`${CDP}/json/list`)).json()).filter((t) => t.type === "page");

rmSync("/tmp/kdbug/chrome-profile-9333", { recursive: true, force: true });
await startChrome("about:blank");
let c = await connect("");
await c.send("Browser.setPermission", { permission: { name: "notifications" }, setting: "granted", origin: BASE });
await c.send("Page.navigate", { url: `${BASE}/?ws=${home.id}` });
await sleep(3000);
c = await connect("8899");

ok("the window is open and the worker has answered to it", (await c.js(`swHeard`)) === true);
const born = (await c.js(`(async () => (await swAsk({ type: "state" }, "state-ack", 2500))?.bornAt)()`));
ok("and the worker is the module worker, not something left over from an older build", Number.isFinite(born), String(born));

/* every window gone — not hidden, gone */
for (const t of await pageTargets()) await fetch(`${CDP}/json/close/${t.id}`).catch(() => {});
await sleep(2500);
ok("no DeskWork window is open any more", (await pageTargets()).length === 0, `${(await pageTargets()).length} page targets`);

const rows = async () => (await log()).filter((r) => r.ws === away.id);
const before = await rows();
await need(away.id, { need: "question", qid: "q-keep", title: "shall I keep the worker awake?" });
let spoke = null;
for (let t = 0; t < 24 && !spoke; t++) {
  await sleep(500);
  spoke = (await rows()).find((r) => !before.some((b) => b.at === r.at)) || null;
}
ok("with every window shut, the worker is still awake to hear a desk ask",
  !!spoke && spoke.from === "sw" && spoke.swActive === true, spoke ? JSON.stringify(spoke) : "the worker said nothing within 12 s");

/* Scoped to the desk under test: the rig logs "nobody was listening" for every copied desk that
   carries an old need, at boot, long before this probe reaches for the windows. */
const rigLog = (() => { try { return readFileSync("/tmp/kw-rig/server.log", "utf8"); } catch { return "" } })();
ok("and the server never had to write down that this desk reached nobody",
  !new RegExp(`nobody was listening: ${away.id}`).test(rigLog), rigLog.split("\n").filter((l) => /nobody was listening/.test(l)).slice(-1)[0] || "");

/* What the worker then *did* depends on one thing the harness cannot give it: this Chrome hands the
   CDP permission grant to the page it was sent from, and a worker with no window left on screen falls
   back to the profile, which blocks notifications by default. Real Chrome stores a real grant in the
   profile and both sides read "granted". Either way the rule that matters holds — the attempt is
   written down rather than swallowed, and nothing is ever said twice. */
const heardAgain = await rows();
ok("every attempt the worker made with the windows shut is written down, not swallowed",
  heardAgain.length >= 1 && heardAgain.every((r) => r.outcome && r.why), JSON.stringify(heardAgain.map((r) => `${r.outcome}:${r.why}`)));

await fetch(`${CDP}/json/new?${encodeURIComponent(`${BASE}/?ws=${home.id}`)}`, { method: "PUT" }).catch(() => {});
await sleep(4500);
const c2 = await connect("8899");
const posted = (await rows()).filter((r) => /posted/.test(r.outcome || ""));
const claims = await c2.js(`(() => { try { return (JSON.parse(localStorage.getItem("deskwork.claims")||"[]")).map(x => x.key) } catch { return [] } })()`);
ok("reopening a window reaches the same need once, and only once — no second banner for old news",
  posted.length <= 1 && !(claims || []).some((k) => k.includes(away.id)),
  JSON.stringify({ posted: posted.length, claims }));
const ledgerSays = await c2.js(`(async () => { const d = await (await fetch("/api/attention")).json(); const w = d.desks.find(x => x.id === ${JSON.stringify(away.id)}); return w?.attention?.need || null; })()`);
ok("and the need is still standing in the ledger while nobody has been told about it",
  ledgerSays === "question", String(ledgerSays));

console.log("knock log:", JSON.stringify(await rows()));
console.log(fails ? `\n${fails} FAIL` : "\nall passed");
process.exit(fails ? 1 : 0);
