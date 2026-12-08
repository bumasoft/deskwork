/* Two columns, both filed as dossiers — the contract of the desk's OWN side.
   Before: the human's sheets lay in six free-standing stacks that tiled across the desk in whatever order
   they happened to fill, while Waka's papers were filed into foldable dossiers. Now the desk is two
   columns and BOTH are dossiers: your papers on the left filed by what they ARE (Folders, Specs, Notes,
   Files, Images — the kinds the desk itself handed them, and the only filing their side gets), Waka's
   papers on the right filed by turn or by type as before.
   What this probe holds to account, all of it measured in a real tab against real items made through the
   repo's own routes:
     1. the desk is two columns — left yours, right the assistant's, each with its own name-line;
     2. your side is filed by kind ONLY: no axis switch, dossiers in desk order, empty kinds not filed;
     3. a dossier is a case file: tab, printed case line, string tie, punched holes, an INDEX of what is
        filed inside — and a folded one keeps no sheets in the DOM at all;
     4. one dossier lies open (the topmost) and the human's own fold outlives the tab, remembered PER DESK;
     5. the pile that comes out from under a cover is still the desk's own pile: bottom-up, 44px seams,
        buried sheets wearing their names on the edge that stays out;
     6. nothing owed goes out of sight: the 🖊 on a cover is the roll-up of the marks under it;
     7. the doors still work — the per-dossier `clear` takes that kind to the shelf (undo puts it back),
        the column `clear` takes all of them, the column `fold` shuts every dossier under it, and no folder
        furniture stands in front of any door;
     8. an arrival from the human's own hand lifts its own cover — the desk never hides what they just put
        down — while reorder stays inside the file it started in and never offers a cross-kind drop.
   Usage: ./kick.sh dossier-columns-probe.mjs [--shots=1]  (shots land in /tmp/kw-rig/shots)            */
import { promises as fs } from "node:fs";
import path from "node:path";
import { startChrome, connect, sleep } from "./cdp.mjs";

const BASE = "http://127.0.0.1:8899";
const RIG = "/tmp/kw-rig";
const SHOTS = process.argv.includes("--shots=1");
let fails = 0;
const ok = (n, c, x = "") => { console.log(`VERDICT ${c ? "PASS" : "FAIL"} — ${n}${x ? " · " + x : ""}`); if (!c) fails++; };

async function api(p, method = "GET", body) {
  const r = await fetch(BASE + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const PNG1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");

/* ---------------- two desks, built through the desk's own doors ---------------- */
const mk = async (name) => (await api("/api/workspaces", "POST", { name })).json;
const desk = await mk("probe-columns");
const W = desk.id;
const D = path.join(RIG, "workspaces", W);

const { Store } = await import(path.join(RIG, "server/store.js"));
const { AgentManager } = await import(path.join(RIG, "server/agent.js"));
const store = new Store();
await store.loadRegistry();
const mgr = new AgentManager(store, () => {});
const ses = mgr.session(W);

const specTitles = ["alpha spec", "beta spec"];
const noteTitles = ["first note", "second note", "voice memo"];
for (const t of specTitles) await api(`/api/items/spec?ws=${W}`, "POST", { title: t, body: `${t} body — long enough to be a real sheet` });
for (const t of noteTitles.slice(0, 2)) await api(`/api/items/note?ws=${W}`, "POST", { title: t, body: `${t} body` });
await api(`/api/items/note?ws=${W}`, "POST", { title: "voice memo", kind: "voice", body: "transcribed speech from the pad" });
await api(`/api/items/upload?ws=${W}`, "POST", { kind: "file", files: [{ rel: "budget.csv", data: Buffer.from("a,b\n1,2\n").toString("base64") }, { rel: "plan.txt", data: Buffer.from("the plan\n").toString("base64") }] });
await api(`/api/items/upload?ws=${W}`, "POST", { kind: "image", files: [{ rel: "mock.png", data: PNG1.toString("base64") }, { rel: "after.png", data: PNG1.toString("base64") }] });
for (const name of ["repo-a", "repo-b"]) {
  const t = path.join(RIG, "column-targets", name);
  await fs.mkdir(t, { recursive: true });
  await fs.writeFile(path.join(t, "readme.txt"), "x");
  await api(`/api/items/folder?ws=${W}`, "POST", { path: t });
}

// one paper of the assistant's, with its memo, so the right column exists and can be measured against
await fs.mkdir(path.join(D, "output"), { recursive: true });
await fs.writeFile(path.join(D, "output/report.md"), "# report\n");
ses.turn = 1;
await ses.handleArtifact("write", { path: "output/report.md", content: "# report\n" });
await store.addMemo(W, { turn: 1, startedAt: Date.now() - 60000, endedAt: Date.now(), headline: "columns probe memo", sheets: [], files: [], open: [], unread: true });

const manifest = await store.manifest(W);
const byKind = (k) => manifest.items.filter((i) => i.kind === k);
const titlesOf = (k) => byKind(k).slice().sort((a, b) => a.addedAt - b.addedAt).map((i) => i.title);
ok("the desk holds sheets of every kind the desk hands out",
  ["spec", "note", "voice", "file", "image", "folder"].every((k) => byKind(k).length >= (k === "voice" ? 1 : 2)),
  ["spec", "note", "voice", "file", "image", "folder"].map((k) => `${k}:${byKind(k).length}`).join(" "));

/* ---------------- the page ---------------- */
const chrome = await startChrome(`${BASE}/?ws=${W}`);
const c = await connect("8899");
await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
await sleep(1800);
await c.js(`loadState()`);
await sleep(700);

/* The profile outlives the run and the fold is meant to: clear it, so every verdict below starts from a
   desk nobody has arranged and the remembered folds this probe makes are its own. */
const startClean = async () => { await c.js(`localStorage.removeItem("deskwork.papersFold"); localStorage.removeItem("deskwork.papersAxis"); renderStacks();`); await sleep(250); };
/* Write the browser's remembered fold directly — the same storage the desk's own fold door writes. */
const setFold = (map) => c.js(`localStorage.setItem("deskwork.papersFold", ${JSON.stringify(JSON.stringify(map))}); renderStacks();`);
await startClean();

const shot = async (name, only) => {
  if (!SHOTS) return;
  const box = await c.js(`(() => { const s = document.querySelector(${JSON.stringify(only || "#stacks")}); if (!s) return null; s.scrollIntoView({ block: "start" });
    const r = s.getBoundingClientRect(); return { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(r.width, 1440), height: Math.min(r.height, 1000) }; })()`);
  if (!box) return;
  await c.send("Page.captureScreenshot", { format: "png", clip: { ...box, scale: 1 } }).then((r) =>
    fs.writeFile(path.join(RIG, "shots", `${name}.png`), Buffer.from(r.data, "base64"))).catch(() => {});
};

const dgroups = () => c.js(`[...document.querySelectorAll('#stacks .dgroup')].map(g => {
  const cover = g.querySelector('.sheet.group'), pile = g.querySelector('.pile');
  return { key: g.dataset.group, open: g.classList.contains('open'), tuck: g.classList.contains('tuck'),
    tab: cover?.querySelector('.ds-tab-tx')?.textContent || "", ref: cover?.querySelector('.ds-ref')?.textContent || "",
    title: cover?.querySelector('.title')?.textContent || "", meta: cover?.querySelector('.meta')?.textContent || "",
    chev: cover?.querySelector('.chev')?.textContent || "", clear: cover?.querySelector('.ds-clear')?.textContent || "",
    pens: cover?.querySelector('.pens')?.textContent.trim() || "", tie: !!cover?.querySelector('.ds-str'),
    holes: (getComputedStyle(cover).backgroundImage.match(/radial-gradient/g) || []).length,
    ix: [...(cover?.querySelectorAll('.ds-row .ds-name') || [])].map(n => n.textContent),
    agent: cover?.classList.contains('agent') || false,
    pileStack: pile?.dataset.stack || null,
    sheets: pile ? [...pile.querySelectorAll('.sheet')].map(s => s.querySelector('.title')?.textContent || "") : null,
    top: Math.round(g.getBoundingClientRect().top) }; })`);

/* ---- 1 · two columns, and each one knows whose it is ---- */
const cols = await c.js(`(() => {
  const s = document.querySelector('#stacks'), cs = getComputedStyle(s);
  const L = s.querySelector('.stack.desk-col'), R = s.querySelector('.stack.agent-col');
  const lb = L?.getBoundingClientRect(), rb = R?.getBoundingClientRect();
  return { display: cs.display, tracks: cs.gridTemplateColumns.split(" ").length,
    heads: [...s.querySelectorAll('.stack > h2')].map(h => h.childNodes[0].textContent.trim()),
    left: lb ? { x: Math.round(lb.x), y: Math.round(lb.y), w: Math.round(lb.width) } : null,
    right: rb ? { x: Math.round(rb.x), y: Math.round(rb.y), w: Math.round(rb.width) } : null,
    leftSeg: !!L?.querySelector('h2 .seg'), rightSeg: !!R?.querySelector('h2 .seg'),
    leftClear: L?.querySelector('h2 .clear')?.title || "", rightPiles: [...R.querySelectorAll('.pile')].map(p => p.dataset.stack) }; })()`);
ok("the desk is two columns, not a wrapping field", cols.display === "grid" && cols.tracks === 2, `${cols.display}/${cols.tracks} tracks`);
ok("your papers on the LEFT, Waka's papers on the RIGHT, side by side",
  !!cols.left && !!cols.right && cols.left.x < cols.right.x && Math.abs(cols.left.y - cols.right.y) < 8,
  JSON.stringify([cols.left, cols.right]));
ok("each column names itself: your papers · Waka's Papers", cols.heads.join("|") === "your papers|Waka's Papers", JSON.stringify(cols.heads));
ok("the by turn / by type switch stays on the papers' side — yours is filed by kind only", !cols.leftSeg && cols.rightSeg, `left:${cols.leftSeg} right:${cols.rightSeg}`);
ok("the papers' column never borrowed the sheets' furniture", cols.rightPiles.every((s) => s === "agent"), JSON.stringify(cols.rightPiles));

/* ---- 2 · your side is filed by kind, in desk order ---- */
let g = await dgroups();
ok("the dossiers are the kinds the desk hands out, in desk order, empty kinds not filed",
  g.map((x) => x.key).reverse().join(",") === "kind:folders,kind:specs,kind:notes,kind:files,kind:images",
  g.map((x) => x.key).join(","));
ok("the topmost dossier lies highest on the desk", g.reduce((a, b) => (b.top < a.top ? b : a)).key === "kind:folders",
  JSON.stringify(g.map((x) => `${x.key}@${x.top}`)));
ok("exactly one dossier opens itself, and it is the topmost of the filing (Folders)",
  g.filter((x) => x.open).map((x) => x.key).join() === "kind:folders" && g.at(-1).open,
  g.map((x) => `${x.key}:${x.open ? "open" : "shut"}`).join(" "));
ok("a folded dossier keeps no sheets on the desk at all", g.filter((x) => !x.open).every((x) => x.sheets === null),
  g.filter((x) => !x.open).map((x) => `${x.key}:${x.sheets?.length}`).join(" "));
ok("your dossier is cut from YOUR paper, never the assistant's stock", g.every((x) => !x.agent), "no .agent cover on the left");

/* ---- 3 · the dossier is a case file, not a button ---- */
const specs = g.find((x) => x.key === "kind:specs");
ok("it wears a tab printed with its kind and a case line with its number",
  specs.tab === "Specs" && specs.ref === "dossier · № 02 · specs", `${specs.tab} / ${specs.ref}`);
ok("the string tie is there and the strip is punched", specs.tie === true && specs.holes === 2, `tie:${specs.tie} holes:${specs.holes}`);
ok("a shut dossier prints what is filed inside — top sheet first",
  specs.ix.join(" | ") === [...titlesOf("spec")].reverse().join(" | "), `${JSON.stringify(specs.ix)} vs ${JSON.stringify(titlesOf("spec"))}`);
ok("the fold door and the clear door are both on the cover, and both say so",
  specs.chev === "▸ open" && specs.clear === "clear", `${specs.chev} / ${specs.clear}`);
await shot("columns-shut");

/* ---- 3b · a cover is never flat, and it leans the same way on both sides ----
   A sheet may lie straight by accident — a paper that happens to fall flat is still a paper. A COVER that
   lands flat reads as printed rather than placed, and it used to happen: a turn's cover is its own memo, and
   that memo took its lean from `memo-<turn>`, which on one desk hashed to 0.0° and on the next to -0.1° —
   two dossiers dead straight at the head of the pile while the human's leaned like everyone else's. Every
   cover now leans out of one band, always to the left, and no key can take it out of it. */
const lean = await c.js(`(() => {
  const deg = (n) => { const m = new DOMMatrix(getComputedStyle(n).transform); return Math.atan2(m.b, m.a) * 180 / Math.PI; };
  const read = (sel) => [...document.querySelectorAll(sel)].map(g => { const c = g.querySelector('.sheet'); return c ? { key: g.dataset.group, deg: Math.round(deg(c) * 10) / 10 } : null; }).filter(Boolean);
  const out = { left: read('#stacks .dgroup'), right: read('#stacks .pgroup') };
  // and under the other filing, where the covers are the memos' own group and one per kind: more covers,
  // more keys, the same promise
  localStorage.setItem("deskwork.papersAxis", "type"); renderStacks();
  out.rightType = read('#stacks .pgroup');
  localStorage.setItem("deskwork.papersAxis", "turn"); renderStacks();
  return out; })()`);
const allCovers = [...lean.left, ...lean.right, ...(lean.rightType || [])];
ok("no dossier lies flat on either side of the desk, in either filing",
  allCovers.length >= 7 && lean.left.length >= 4 && lean.right.length >= 1 && lean.rightType.length >= 2 &&
    allCovers.every((x) => x.deg <= -1.2 && x.deg >= -4.6),
  JSON.stringify(allCovers.map((x) => `${x.key}:${x.deg}`)));
ok("and every dossier leans the SAME way: to the left", allCovers.every((x) => x.deg < 0),
  JSON.stringify({ left: lean.left.map((x) => x.deg), right: lean.right.map((x) => x.deg), byType: (lean.rightType || []).map((x) => x.deg) }));
ok("the covers still differ from one another — a band is not a stencil",
  new Set(allCovers.map((x) => x.deg)).size >= Math.min(6, allCovers.length),
  `${new Set(allCovers.map((x) => x.deg)).size} distinct leans across ${allCovers.length} covers`);

/* ---- 4 · lifting a cover lays the pile out, and the pile is still the desk's own ---- */
const clickCover = (key) => c.js(`document.querySelector('#stacks .dgroup[data-group="${key}"] .sheet[data-group]').click()`);
await clickCover("kind:specs"); await sleep(300);
g = await dgroups();
const opened = g.find((x) => x.key === "kind:specs");
ok("clicking a cover lays its papers out — and only its papers",
  opened.open && opened.sheets?.length === 2 && opened.chev === "▾ fold" && g.filter((x) => x.open).length === 2,
  JSON.stringify(opened.sheets));
ok("the pile under a cover names its own kind, so the desk can still measure it", opened.pileStack === "specs", opened.pileStack);
const pileGeom = await c.js(`(() => { const p = document.querySelector('#stacks .pile[data-stack="specs"]'); if (!p) return null;
  const s = [...p.querySelectorAll('.sheet')].map(n => { const e = n.querySelector('.edge'); const r = n.getBoundingClientRect();
    return { top: n.offsetTop, h: n.offsetHeight, left: n.offsetLeft, edge: e ? getComputedStyle(e).display !== "none" : null }; });
  return s; })()`);
ok("the pile under a dossier runs bottom-up: newest highest, 44px seams",
  pileGeom?.length === 2 && pileGeom[1].top < pileGeom[0].top && Math.abs(pileGeom[1].top + pileGeom[1].h - pileGeom[0].top) === 44,
  JSON.stringify(pileGeom));
ok("the buried sheet wears its name on the edge that stays out", pileGeom?.[0].edge === true && pileGeom[1].edge === false, JSON.stringify(pileGeom?.map((p) => p.edge)));
await clickCover("kind:specs"); await sleep(300);
g = await dgroups();
ok("clicking again folds it back up, papers and all", g.find((x) => x.key === "kind:specs").sheets === null, "no pile in the DOM");

/* ---- 5 · the fold is the human's hand, remembered per desk ---- */
await clickCover("kind:notes"); await sleep(250); // lift it…
await clickCover("kind:notes"); await sleep(250); // …and shut it again, by hand, the way the desk does it
g = await dgroups();
const stored = await c.js(`localStorage.getItem("deskwork.papersFold")`);
ok("folding your dossier by hand is remembered, under THIS desk's own key",
  g.find((x) => x.key === "kind:notes").sheets === null && String(stored).includes(`"${W}|kind:notes":false`), String(stored));
await c.js(`location.reload()`); await sleep(1700); await c.js(`loadState()`); await sleep(500);
g = await dgroups();
ok("a reload comes back exactly as the human left it — nothing re-opens itself",
  g.find((x) => x.key === "kind:notes").sheets === null && g.filter((x) => x.open).map((x) => x.key).join() === "kind:folders",
  g.map((x) => `${x.key}:${x.open ? "open" : "shut"}`).join(" "));
// the same kind, another desk: their fold is theirs, and does not travel
const deskB = await mk("probe-columns-b");
await api(`/api/items/note?ws=${deskB.id}`, "POST", { title: "other desk note", body: "another desk, its own fold" });
await c.js(`switchDesk(${JSON.stringify(deskB.id)})`); await sleep(900);
g = await dgroups();
ok("another desk keeps its own arrangement: its Notes lie open though you shut yours",
  g.length === 1 && g[0].key === "kind:notes" && g[0].open, JSON.stringify(g.map((x) => `${x.key}:${x.open}`)));
await c.js(`switchDesk(${JSON.stringify(W)})`); await sleep(900);

/* ---- 6 · nothing owed goes out of sight ---- */
const note = byKind("note")[0];
await api(`/api/marks/add?ws=${W}`, "POST", { sheetId: note.id, kind: "query", body: "Is the second paragraph still what you meant?" });
await startClean();
await setFold({ [`${W}|kind:notes`]: false });
await sleep(300);
g = await dgroups();
const notesShut = g.find((x) => x.key === "kind:notes");
ok("a folded dossier rolls up what is owed in the margin under it", notesShut.sheets === null && notesShut.pens === "🖊 1", `${notesShut.pens} with ${notesShut.sheets} sheets showing`);
await clickCover("kind:notes"); await sleep(300);
g = await dgroups();
const notesOpen = g.find((x) => x.key === "kind:notes");
const sheetPens = await c.js(`[...document.querySelectorAll('#stacks .dgroup[data-group="kind:notes"] .sheet:not(.group) .pens')].map(p => p.textContent.trim())`);
ok("opened, the mark shows on the sheet that actually carries it — and the cover does not say it twice",
  sheetPens.join() === "🖊 1" && notesOpen.pens === "", `sheets ${JSON.stringify(sheetPens)} cover "${notesOpen.pens}"`);
ok("the voice note lies with the notes, not in a dossier of its own",
  notesOpen.sheets?.some((t) => t.startsWith("voice memo")) === true, JSON.stringify(notesOpen.sheets));

/* ---- 7 · no folder furniture stands in front of a door ---- */
const doors = await c.js(`(() => {
  const out = [];
  for (const g of document.querySelectorAll('#stacks .dgroup')) {
    const cover = g.querySelector('.sheet[data-group]');
    const hit = (a, b) => { if (!a || !b) return null; const x = (n) => n.getBoundingClientRect();
      const A = x(a), B = x(b); return !(A.right <= B.left || B.right <= A.left || A.bottom <= B.top || B.bottom <= A.top); };
    const clear = cover.querySelector('.ds-clear'), chev = cover.querySelector('.chev'), ix = cover.querySelector('.ds-index');
    out.push({ key: g.dataset.group, clearOnChev: hit(clear, chev), clearOnIndex: hit(clear, ix), chevOnIndex: hit(chev, ix) });
  }
  return out; })()`);
ok("the tab, the tie and the index never stand in front of a door",
  doors.length >= 4 && doors.every((d) => !d.clearOnChev && !d.clearOnIndex && !d.chevOnIndex), JSON.stringify(doors));

/* ---- 8 · the doors work ---- */
const shelfBefore = await c.js(`document.querySelector('#shelfN').textContent`);
// shut the file first: an undo that lands the sheets inside a dossier you had shut did not put them back
await setFold({ [`${W}|kind:images`]: false });
await c.js(`document.querySelector('#stacks .dgroup[data-group="kind:images"] .ds-clear').click()`);
await sleep(1200);
g = await dgroups();
let toasts = await c.js(`[...document.querySelectorAll('#toaster .toast')].map(t => t.textContent).join(" ; ")`);
ok("clear on a dossier takes THAT kind off the desk — and the dossier goes with it",
  !g.some((x) => x.key === "kind:images") && /2 sheets/.test(toasts), toasts.slice(0, 120));
ok("…to the shelf, not into the bin", (await c.js(`document.querySelector('#shelfN').textContent`)) !== shelfBefore, `${shelfBefore} → ${await c.js(`document.querySelector('#shelfN').textContent`)}`);
await c.js(`[...document.querySelectorAll('#toaster .toast .undo')].find(b => /put them back/.test(b.textContent))?.click()`);
await sleep(1200);
g = await dgroups();
const backAgain = g.find((x) => x.key === "kind:images");
ok("the toast puts them back — back where you can see them, not inside a file you had shut",
  !!backAgain && backAgain.open && backAgain.sheets?.length === 2, JSON.stringify(backAgain && { open: backAgain.open, sheets: backAgain.sheets }));

/* ---- 9 · an arrival from your own hand lifts its own cover ---- */
await setFold({ [`${W}|kind:notes`]: false });
await sleep(250);
await api(`/api/items/note?ws=${W}`, "POST", { title: "just dropped", body: "placed while the file was shut" });
await sleep(900);
g = await dgroups();
const notesAfter = g.find((x) => x.key === "kind:notes");
ok("a sheet the human just placed is never filed out of sight — its dossier opens",
  notesAfter.open && notesAfter.sheets?.some((t) => t.startsWith("just dropped")), JSON.stringify(notesAfter.sheets));
ok("and every other dossier keeps the shape the human left it in — the topmost still opens itself, nothing else does",
  g.filter((x) => x.open).map((x) => x.key).join() === "kind:notes,kind:folders", g.map((x) => `${x.key}:${x.open}`).join(" "));

/* ---- 10 · an opened sheet still knows which file it came out of ---- */
await c.js(`document.querySelector('#stacks .dgroup[data-group="kind:specs"] .sheet[data-group]').click()`); await sleep(300);
await c.js(`document.querySelector('#stacks .dgroup[data-group="kind:specs"] .pile .sheet').click()`); await sleep(700);
const nav = await c.js(`({ vis: !document.querySelector('#viewerScrim').classList.contains('hidden'),
  where: document.querySelector('#viewerNav .vp-where')?.textContent || "", total: document.querySelector('#viewerNav .vp-total')?.textContent || "" })`);
ok("opening a sheet out of a dossier brings the file into the modal with it",
  nav.vis && /Specs/.test(nav.where) && nav.total === "2", JSON.stringify(nav));
await c.js(`document.querySelector('#viewerClose').click()`); await sleep(300);

/* ---- 11 · reorder stays inside the file ---- */
const dragGuard = await c.js(`(() => {
  const inside = document.querySelector('#stacks .dgroup[data-group="kind:specs"] .pile .sheet');
  const other = document.querySelector('#stacks .dgroup[data-group="kind:notes"] .pile .sheet');
  const next = inside.nextElementSibling;
  const out = {};
  dragId = inside.dataset.id;               // the desk's own drag state, exactly as dragstart leaves it
  const over = (n) => { document.querySelectorAll('.dropbefore').forEach(x => x.classList.remove('dropbefore'));
    n.dispatchEvent(new DragEvent('dragover', { bubbles: true })); };
  over(other); out.crossKindMarked = !!document.querySelector('.dropbefore');
  over(next); out.sameKindMarked = !!document.querySelector('.dropbefore');
  dragId = null;
  document.querySelectorAll('.dropbefore').forEach(x => x.classList.remove('dropbefore'));
  return out; })()`);
ok("a sheet may be dropped among its own kind and nowhere else",
  dragGuard.crossKindMarked === false && dragGuard.sameKindMarked === true, JSON.stringify(dragGuard));

/* ---- 12 · the column's own FOLD door shuts every dossier under it ---- */
await startClean();
await sleep(300);
const doors0 = await c.js(`(() => {
  const L = document.querySelector('.stack.desk-col'), R = document.querySelector('.stack.agent-col');
  return { leftFold: L?.querySelector('h2 .fold')?.textContent || "", rightFold: R?.querySelector('h2 .fold')?.textContent || "",
    leftClear: L?.querySelector('h2 .clear')?.textContent || "", rightClear: R?.querySelector('h2 .clear')?.textContent || "" }; })()`);
ok("each column carries its own fold door, beside clear",
  doors0.leftFold === "fold" && doors0.rightFold === "fold" && doors0.leftClear === "clear" && doors0.rightClear === "clear",
  JSON.stringify(doors0));
await c.js(`document.querySelector('.stack.desk-col h2 .fold').click()`); await sleep(300);
g = await dgroups();
ok("one click on the left column's FOLD shuts every dossier on the left",
  g.length >= 4 && g.every((x) => !x.open && x.sheets === null), g.map((x) => `${x.key}:${x.open ? "open" : "shut"}`).join(" "));
await c.js(`document.querySelector('.stack.agent-col h2 .fold').click()`); await sleep(300);
const rightFolded = await c.js(`({ open: [...document.querySelectorAll('#stacks .pgroup')].filter(x => x.classList.contains('open')).length, total: document.querySelectorAll('#stacks .pgroup').length })`);
ok("one click on the papers' column FOLD shuts every dossier there too",
  rightFolded.open === 0 && rightFolded.total >= 1, JSON.stringify(rightFolded));

/* ---- 13 · a narrow desk folds back to one column, an empty one keeps its drop zone ---- */
await c.send("Emulation.setDeviceMetricsOverride", { width: 700, height: 1000, deviceScaleFactor: 1, mobile: false });
await sleep(400);
const narrow = await c.js(`(() => { const cs = getComputedStyle(document.querySelector('#stacks'));
  const L = document.querySelector('.stack.desk-col').getBoundingClientRect(), R = document.querySelector('.stack.agent-col').getBoundingClientRect();
  return { tracks: cs.gridTemplateColumns.split(" ").length, stacked: R.y >= L.y + L.height - 8 }; })()`);
ok("under 820px the desk is one column and the papers follow the sheets", narrow.tracks === 1 && narrow.stacked, JSON.stringify(narrow));
await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
await sleep(300);

/* the human's sheets all go to the shelf, the papers stay: an empty column beside a full one */
await c.js(`shelfMany(S.items.filter(i => i.kind !== "artifact").map(i => i.id))`); await sleep(1400);
const bare = await c.js(`(() => { const L = document.querySelector('.stack.desk-col');
  return { hint: !!L && L.classList.contains('empty-hint'), drop: !!L?.querySelector('.pile'),
    sheets: L?.querySelectorAll('.sheet').length, papers: !!document.querySelector('.stack.agent-col'),
    ghost: !!document.querySelector('.ghost-desk') }; })()`);
ok("an empty column still invites a drop: the dashed outline stays while the papers keep their side",
  bare.hint && bare.drop && bare.sheets === 0 && bare.papers && !bare.ghost, JSON.stringify(bare));

await c.js(`clearStack("agent")`); await sleep(1400);
const untouched = await c.js(`({ ghost: !!document.querySelector('.ghost-desk'), stacks: document.querySelectorAll('#stacks .stack').length })`);
ok("a desk nobody has touched is still the welcome note's, not an empty pair of columns", untouched.ghost && untouched.stacks === 0, JSON.stringify(untouched));

await shot("columns-open", "#stacks .stack.desk-col");
console.log(fails ? `\n${fails} FAILURE(S)` : "\nall two-column dossier verdicts passed");
process.exit(fails ? 1 : 0);
