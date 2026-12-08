/* Client smoke probe — items 1, 3, 5, 6, 7 (the parts that live in the page).
   Exits non-zero on any FAIL. */
import { startChrome, connect, sleep } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

const boot = await (await fetch(BASE + "/api/boot")).json();
/* This probe reads whatever papers a copied desk happens to have, so "any desk" has to mean "a desk
   that still has the paper this contract is about" — an assistant whose memos were all read long ago
   leaves no ● to measure, and the verdict would fail for the shape of the human's desk, not the app's.
   Memos with unread stamps are read from the copied ledger before the tab opens. */
let desk = boot.workspaces.find((w) => w.id === "deskwork-mtlvfz1a");
if (!desk) {
  for (const w of boot.workspaces) {
    const memos = await (await fetch(`${BASE}/api/memos?ws=${w.id}`)).json().catch(() => null);
    if ((memos?.memos || []).some((m) => m.unread)) { desk = w; break; }
  }
  desk = desk || boot.workspaces[0];
}
const chrome = await startChrome(`${BASE}/?ws=${desk.id}`);
const c = await connect("8899");
await sleep(2000);

/* ---- item 1: stamps and names ---- */
const s1 = await c.js(`({
  artifactStamps: [...document.querySelectorAll('.sheet .stamp')].filter(n => !n.closest('.memo')).map(n => n.textContent),
  memoStamps: [...document.querySelectorAll('.sheet.memo .stamp')].map(n => n.textContent),
  stampRects: [...document.querySelectorAll('.sheet.memo .stamp')].map(n => { const r = n.getBoundingClientRect(); const cs = getComputedStyle(n); return { w: Math.round(r.width), rot: cs.transform !== 'none', border: cs.borderTopWidth }; }),
  headers: [...document.querySelectorAll('#stacks .stack > h2')].map(h => h.childNodes[0].textContent.trim()),
  shelfBtn: document.querySelector('#btnShelf').textContent.trim(),
})`);
ok("no artifact watermark anywhere", s1.artifactStamps.length === 0, JSON.stringify(s1.artifactStamps));
ok("memo ● unread stamps survive", s1.memoStamps.length > 0 && s1.memoStamps.every((t) => t.includes("unread")), JSON.stringify(s1.memoStamps));
ok("memo stamp keeps stamp geometry (border + rotation)", s1.stampRects.every((r) => r.rot && r.border === "2px"), JSON.stringify(s1.stampRects[0]));
ok("agent stack header is Waka's Papers", s1.headers.some((h) => h === "Waka's Papers"), JSON.stringify(s1.headers));

/* ---- item 6: the note box folds under the pointer ---- */
const s6 = await c.js(`(() => {
  const pad = document.querySelector('#pad');
  const h0 = pad.getBoundingClientRect().height;                      // the resting desk: shut
  const hasToggle = !!document.querySelector('#padFold');
  pad.dispatchEvent(new MouseEvent('mouseenter'));                    // the pointer arrives
  return { h0, hasToggle, canHover: padCanHover(), foldedOnHover: document.body.classList.contains('pad-folded') };
})()`);
await sleep(250);
const s6b = await c.js(`(() => {
  const pad = document.querySelector('#pad');
  const r = (sel) => { const n = document.querySelector(sel); const b = n.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), visible: b.width > 0 && b.height > 0, disp: getComputedStyle(n).display }; };
  return {
    hH: Math.round(pad.getBoundingClientRect().height),
    body: getComputedStyle(document.querySelector('#padBody')).maxHeight,
    mic: r('#padMic'), summon: r('#btnSummon'), hint: document.querySelector('#padHint').textContent,
    typed: (() => { document.querySelector('#padText').value = 'unsent words'; document.querySelector('#padText').dispatchEvent(new Event('input')); return document.querySelector('#padDot') && !document.querySelector('#padDot').classList.contains('hidden'); })(),
  };
})()`);
ok("the fold toggle is gone from the note box", s6.hasToggle === false);
ok("the pad rests folded and the pointer lays it open", s6.canHover && !s6.foldedOnHover && s6b.hH > s6.h0 + 30, `h0=${s6.h0} hH=${s6b.hH}`);
ok("open: mic reachable ≥24px", s6b.mic.visible && s6b.mic.w >= 24 && s6b.mic.h >= 24, JSON.stringify(s6b.mic));
ok("open: summon reachable ≥24px", s6b.summon.visible && s6b.summon.w >= 24, JSON.stringify(s6b.summon));
ok("open bar names the state", /⌘↵|summon/.test(s6b.hint), s6b.hint);
ok("unsent dot shows while the box has text", s6b.typed === true);
// leaving with no keyboard inside shuts the box; the dot still says words are in it
const s6c = await c.js(`(() => {
  const pad = document.querySelector('#pad');
  document.querySelector('#padText').blur();
  pad.dispatchEvent(new MouseEvent('mouseleave'));
  return document.body.classList.contains('pad-folded');
})()`);
ok("leaving the pad folds it again", s6c === true);
// the keyboard holds it open even when the pointer leaves
const s6d = await c.js(`(() => {
  const pad = document.querySelector('#pad');
  pad.dispatchEvent(new MouseEvent('mouseenter'));
  document.querySelector('#padText').focus();
  pad.dispatchEvent(new MouseEvent('mouseleave'));
  return !document.body.classList.contains('pad-folded');
})()`);
ok("focus inside holds the box open after the pointer leaves", s6d === true);
// a device that cannot hover never auto-folds: there would be no gesture to bring it back
const s6e = await c.js(`(() => {
  const real = window.matchMedia;
  window.matchMedia = (q) => (/hover/.test(q) ? { matches: false } : real.call(window, q));
  document.querySelector('#padText').blur();
  syncPadFold();
  const staysOpen = !document.body.classList.contains('pad-folded');
  window.matchMedia = real;
  return staysOpen;
})()`);
ok("a device with no hover keeps the box open", s6e === true);
// persistence across reload (let the 250ms draft debounce land first)
await sleep(400);
await c.js(`location.reload()`);
await sleep(1800);
const foldedStill = await c.js(`({ folded: document.body.classList.contains('pad-folded'), text: document.querySelector('#padText').value })`);
ok("the pad rests folded again after a reload", foldedStill.folded === true);
ok("text typed while folded survives reload", foldedStill.text === "unsent words", JSON.stringify(foldedStill));
// switch desks mid-sentence and back — the words wait
const dsk = await c.js(`(async () => {
  setPadFold(false);
  const t = document.querySelector('#padText'); t.value = 'fold mid-sentence…'; t.dispatchEvent(new Event('input'));
  await new Promise(r => setTimeout(r, 350));
  const other = S.boot.workspaces.find(w => w.id !== S.wsId);
  await switchDesk(other.id, { reason: 'probe' });
  const otherSees = document.querySelector('#padText').value;
  await switchDesk(t0id, { reason: 'probe' });
  return { otherSees, backAgain: document.querySelector('#padText').value };
})()`.replace('t0id', JSON.stringify(desk.id)));
ok("switching desks and back returns the draft, and the other desk never sees it",
  dsk.otherSees === "" && dsk.backAgain === "fold mid-sentence…", JSON.stringify(dsk));
// typing into the pad auto-expands
await c.js(`(() => { const t = document.querySelector('#padText'); t.focus(); t.dispatchEvent(new Event('focus')); })()`);
await sleep(120);
ok("focus into the pad auto-expands", await c.js(`!document.body.classList.contains('pad-folded')`));
// Escape while pad focused folds again
await c.js(`document.querySelector('#padText').focus()`);
await c.js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
await sleep(120);
ok("Escape on the focused pad folds it", await c.js(`document.body.classList.contains('pad-folded')`));
await c.js(`setPadFold(false)`);

/* ---- item 3: the pad mic, exercised through the sink (headless has no audio) ---- */
const s3 = await c.js(`(() => {
  const mic = document.querySelector('#padMic');
  return { disabled: mic.disabled, label: mic.getAttribute('aria-label'), title: mic.title };
})()`);
ok("pad mic enabled here (Chrome has an engine) with honest tooltip", !s3.disabled && /dictate a correction/.test(s3.title) && s3.label === "dictate a correction", JSON.stringify(s3));
const s3b = await c.js(`(async () => {
  const t = document.querySelector('#padText');
  t.value = 'already typed '; t.dispatchEvent(new Event('input'));
  document.querySelector('#padMic').click();     // the real button, the real path
  await new Promise(r => setTimeout(r, 900));    // let gUM + the engine come up
  PAD_SINK.writeHeard('dictated words');         // pretend the engine answered
  return {
    value: t.value,
    hint: document.querySelector('#padHint').textContent,
    micGlyph: document.querySelector('#padMic').textContent,
    pressed: document.querySelector('#padMic').getAttribute('aria-pressed'),
    rec: recActive,
  };
})()`);
ok("dictation appends into #padText with one space", /^already typed dictated words$/.test(s3b.value), JSON.stringify(s3b.value));
ok("padHint carries listening + timer", /listening.*0:0\d/.test(s3b.hint), s3b.hint);
ok("mic shows 🔴 + aria-pressed while listening", s3b.micGlyph === "🔴" && s3b.pressed === "true");
const s3c = await c.js(`(() => { stopRec(); return { glyph: document.querySelector('#padMic').textContent, value: document.querySelector('#padText').value, scrimOpen: !!document.querySelector('#voiceScrim:not(.hidden)') }; })()`);
ok("stop returns the mic to 🎙 and leaves the text", s3c.glyph === "🎙" && s3c.value.includes("dictated words"));
ok("nothing was filed or sent by the mic (voice modal never opened, no note posted)", !s3c.scrimOpen);
// one mic at a time: open the pad, then click the panel's mic → the recording moves + toast
const s3d = await c.js(`(async () => {
  document.querySelector('#padText').value = '';
  startDictation(PAD_SINK);
  document.querySelector('#voiceBtn').click();   // the panel claims the mic back
  await new Promise(r => setTimeout(r, 120));
  return { sink: sink.scope, toasts: [...document.querySelectorAll('#toaster .toast')].map(t => t.textContent).join(' ; ') };
})()`);
ok("panel mic moves the recording off the pad and says so", s3d.sink === "pad" && /voice panel|note box/.test(s3d.toasts), JSON.stringify(s3d));
await c.js(`stopRec(); sink = VOICE_SINK; renderPad();`);
// switchDesk stops the mic
const s3e = await c.js(`(async () => {
  startDictation(PAD_SINK);
  await switchDesk(S.wsId, { reason: 'probe' });
  return { rec: recActive, dict: padDictating };
})()`);
ok("switching desks stops pad dictation", s3e.rec === false && s3e.dict === false);
await c.js(`sink = VOICE_SINK; renderPad();`);

/* ---- item 7: the >_ button exists where it should (launch tested separately) ---- */
const s7 = await c.js(`({
  folderTerms: document.querySelectorAll('.sheet:has(.term)').length,
  termTitles: [...document.querySelectorAll('.sheet .term')].map(b => b.title.slice(0, 40)),
  termPos: (() => { const b = document.querySelector('.sheet .term'); const r = b.getBoundingClientRect(); const card = b.closest('.sheet').getBoundingClientRect(); return { left: Math.round(r.left - card.left), size: Math.round(r.width) }; })(),
  otherCardsWithTerm: [...document.querySelectorAll('.sheet')].filter(n => n.querySelector('.term') && !n.title.textContent && n.classList.contains('memo')).length,
})`);
ok("folder sheet carries a >_ button at left≈61", s7.folderTerms >= 1 && s7.termPos.left >= 55 && s7.termPos.left <= 70 && s7.termPos.size >= 20, JSON.stringify(s7));
ok("tooltip names the real target", s7.termTitles.some((t) => /open a terminal at \//.test(t)), JSON.stringify(s7.termTitles));

/* ---- item 5: one confirm, three effects, sheets stay undoable ---- */
const s5 = await c.js(`(() => {
  // arm the tidy bar and press the whole-desk clear
  setTidy(true);
  document.querySelector('#bulkDesk').click();
  return document.querySelector('#askText').textContent;
})()`);
ok("confirm names papers, forgetting, and sessions-cleared", /go to the shelf/.test(s5) && /forgets this desk entirely/.test(s5) && /sessions-cleared/.test(s5), s5.slice(0, 130));
await c.js(`document.querySelector('#askOk').click()`);
await sleep(2500);
const s5b = await c.js(`({
  sheets: document.querySelectorAll('#stacks .sheet').length,
  trace: document.querySelectorAll('#trace .te').length,
  plan: [...document.querySelectorAll('#planList li')].length,
  bubble: document.querySelector('#bubble').classList.contains('hidden') ? '(hidden)' : 'VISIBLE',
  pill: document.querySelector('#pillText').textContent,
  shelfN: document.querySelector('#shelfN').textContent,
  toasts: [...document.querySelectorAll('#toaster .toast')].map(t => t.textContent).join(' ; '),
  undo: !!document.querySelector('#toaster .toast .undo'),
})`);
ok("desk is bare and everything came off", s5b.sheets === 0 && s5b.trace === 0 && s5b.plan === 0 && s5b.bubble === "(hidden)", JSON.stringify(s5b));
ok("papers wait on the shelf with an undo", Number(s5b.shelfN) > 0 && s5b.undo, `shelf=${s5b.shelfN} toasts=${s5b.toasts.slice(0, 90)}`);
// undo puts the sheets back
await c.js(`document.querySelector('#toaster .toast .undo').click()`);
await sleep(2000);
const s5c = await c.js(`document.querySelectorAll('#stacks .sheet').length`);
ok("undo returns the sheets to the desk", s5c > 0, `sheets=${s5c}`);

console.log(fails ? `\n${fails} FAILURE(S)` : "\nall client verdicts passed");
c.ws.close();
chrome.kill();
process.exit(fails ? 1 : 0);
