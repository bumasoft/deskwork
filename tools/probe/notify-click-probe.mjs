/* AC-9 · a banner is only useful if following it lands somewhere.

   A click on a banner tells the page where to go: `?ws=&ask=` for a question, `#memo-<turn>` for a
   note. The click itself is Chrome's, so what is tested here is the half DeskWork owns — the URL a
   banner produces, loaded cold, must put the human in front of the thing that asked, focused and
   ready for an answer, or open the paper that is waiting.

     ./kick.sh notify-click-probe.mjs                                    */
import { startChrome, connect, sleep } from "./cdp.mjs";
import { rmSync } from "node:fs";

const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

const newDesk = async (name) =>
  (await fetch(BASE + "/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) })).json();
const desk = await newDesk("Click Landing");
const need = async (body) => (await fetch(`${BASE}/api/probe/need?ws=${desk.id}`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
})).json();

const boot = await (await fetch(BASE + "/api/boot")).json();
for (const w of boot.workspaces) {
  if (w.id === desk.id) continue;
  const m = await (await fetch(`${BASE}/api/memos?ws=${w.id}`)).json();
  for (const memo of m.memos || []) {
    if (memo.unread) await fetch(`${BASE}/api/memo/read?ws=${w.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn: memo.turn }) });
  }
}

rmSync("/tmp/kdbug/chrome-profile-9333", { recursive: true, force: true });

const Q = "which of the two routes does the banner ride?";
await need({ need: "question", qid: "q-land", title: Q });
await need({ need: "memo", turn: 41, headline: "the click route is written down" });

/* ---- a question banner: `?ask=` must land on the card, with the keyboard on an answer ---- */
await startChrome(`${BASE}/?ws=${desk.id}&ask=q-land`);
let c = await connect("8899");
await sleep(3200);
let landed = await c.js(`(() => {
  const card = document.querySelector('.qcard[data-qid="q-land"]');
  return {
    cards: document.querySelectorAll(".qcard").length,
    found: !!card,
    asked: card ? (card.textContent || "").slice(0, 60) : "",
    options: card ? card.querySelectorAll(".opts .opt, input").length : 0,
    focused: card ? card.contains(document.activeElement) : false,
  };
})()`);
ok("following a question banner lands on the question it asked",
  landed.found === true && landed.asked.includes(Q.slice(0, 24)), JSON.stringify(landed));
ok("the answer is ready to type or click — the keyboard is already on it",
  landed.options >= 1 && landed.focused === true, JSON.stringify(landed));

/* and the same card, reached while the page is already open (a focused tab gets told, not reloaded) */
await c.js(`history.pushState({}, "", "/?ws=${desk.id}")`);
await c.js(`showAsk("q-land")`);
await sleep(700);
const roused = await c.js(`(() => { const card = document.querySelector('.qcard[data-qid="q-land"]'); return { fresh: !!card && card.classList.contains("fresh"), focused: !!card && card.contains(document.activeElement) }; })()`);
ok("and an open tab is pointed at the same card without a reload", roused.fresh === true, JSON.stringify(roused));

/* ---- a memo banner: `#memo-<turn>` must open the paper, not just name the desk ---- */
await c.send("Page.navigate", { url: `${BASE}/?ws=${desk.id}#memo-41` });
await sleep(3200);
c = await connect("8899");
const paper = await c.js(`(() => {
  const t = [...document.querySelectorAll("#stacks .sheet .title, #stacks .sheet .headline, .sheet[data-turn=\\"41\\"] .title")];
  const any = [...document.querySelectorAll(".sheet")].map((s) => (s.textContent || "").slice(0, 40));
  return { sheets: t.length, hit: any.filter((x) => /click route is written down/.test(x)).length, hash: location.hash };
})()`);
ok("following a memo banner lands on the note itself", paper.hit >= 1, JSON.stringify(paper));
const landed2 = await c.js(`(() => { const n = document.getElementById("memo-41"); if (!n) return null; const r = n.getBoundingClientRect(); return { onscreen: r.top >= 0 && r.bottom <= innerHeight + 4, flash: n.classList.contains("flash"), dot: !!n.querySelector(".unread") }; })()`);
ok("the note is put in front of them, not merely named by the tab", landed2?.onscreen === true, JSON.stringify(landed2));

const memos = await c.js(`(async () => { const m = await (await fetch("/api/memos")).json(); const row = (m.memos||[]).find(x => x.turn === 41); return row ? { unread: row.unread } : null; })()`);
/* The dot means "the human has opened this", and a banner click is not an opening. It waits for the
   sheet itself — otherwise a glance would silence a need the human never actually read. */
ok("a banner click does not claim the human read it — the dot waits for the sheet",
  memos?.unread === true, JSON.stringify(memos));

const ledger = await c.js(`(async () => { const d = await (await fetch("/api/attention")).json(); const w = d.desks.find(x => x.id === ${JSON.stringify(desk.id)}); return w?.attention?.need || null; })()`);
ok("and the ledger still names what has not been met", ledger === "question", String(ledger));

console.log(fails ? `\n${fails} FAIL` : "\nall passed");
process.exit(fails ? 1 : 0);
