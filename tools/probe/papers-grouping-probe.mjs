/* Papers, folded — the contract of Waka's Papers stack.
   Before: every paper the assistant left lay in ONE pile, separated only by turn, so a long session
   buried the desk. Now the stack files those papers either by the turn that produced them or by what
   they ARE (report / image / document / data / code / other), and in BOTH filings a group is one
   PAPER you can fold: the folded pile is not in the DOM at all until the human lifts the cover.
   Everything below is measured on the live page — real items, real memos, real marks, made by the
   repo's own agent.js/store.js against the rig's copy of a desk.
     1. by turn (the default): one cover per turn, newest highest, folded unless it needs reading;
     2. folding is real: a folded cover holds no sheets; clicking it lays them out, clicking again folds;
     3. the fold is the human's hand and survives a reload; a group that opened itself for fresh paper
        stays open when the five-second shake ends — the desk never moves work out from under them;
     4. by type: reports, images, documents, data, code, media, archives, other — each paper filed once,
        the memos (paper, but not files) leading the desk as their own cover;
     5. nothing owed goes out of sight: the 🖊 on a cover is the roll-up of what is folded under it, and
        the memo's own ☰ still READS the memo while a click on the cover folds the pile.
   Usage: ./kick.sh papers-grouping-probe.mjs [--shots=1]  (shots land in /tmp/kw-rig/shots)        */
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

/* ---------------- the desk, built by the assistant's own code ---------------- */
const desk = (await api("/api/workspaces", "POST", { name: "probe-papers" })).json;
const W = desk.id;
const D = path.join(RIG, "workspaces", W);

const { AgentManager } = await import(path.join(RIG, "server/agent.js"));
const { Store } = await import(path.join(RIG, "server/store.js"));
const store = new Store();
await store.loadRegistry();
const mgr = new AgentManager(store, () => {});
const ses = mgr.session(W);

// three turns' worth of paper, of every kind the desk is asked to tell apart
const P = {
  1: ["output/handoff.md", "findings/notes.md", "output/budget.csv"],
  2: ["findings/shots/mockup.png", "output/handoff.pdf", "output/README"],
  3: ["findings/analysis.md", "findings/shots/after.png", "output/plan.docx", "output/build.js", "output/state.json"],
};
const made = {};
for (const turn of [1, 2, 3]) {
  ses.turn = Number(turn);
  made[turn] = [];
  for (const rel of P[turn]) {
    const full = path.join(D, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, `# ${rel}\n\nprobe paper, turn ${turn}\n`);
    await ses.handleArtifact("write", { path: rel, content: "x" });
    const it = (await store.manifest(W)).items.find((i) => i.path === rel);
    if (it) made[turn].push(it);
  }
  await store.addMemo(W, {
    turn, startedAt: Date.now() - 60000, endedAt: Date.now() - (4 - turn) * 1000,
    headline: `turn ${turn} settled`, sheets: made[turn].map((i) => ({ id: i.id, path: i.path, title: i.title, size: i.size })),
    files: [], open: [], unread: turn === 3, // the newest memo is the one nobody has read yet
  });
}
ok("the desk holds three turns of real papers", made[1].length === 3 && made[2].length === 3 && made[3].length === 5,
  `${made[1].length}/${made[2].length}/${made[3].length}`);

// paper the assistant left before memos existed: a group with no memo to stand as its cover
await fs.writeFile(path.join(D, "findings/loose-end.md"), "# loose end\n");
const loose = await store.addItem(W, { kind: "artifact", title: "loose-end.md", relPath: "findings/loose-end.md", size: 14, source: "agent", meta: {}, turn: null });

// two open marks on a paper that will be folded away: what is owed must not go out of sight,
// and two (not one) so a rolled-up count cannot be mistaken for the sheet's own single badge
const pdf = made[2].find((i) => i.path.endsWith(".pdf"));
await api(`/api/marks/add?ws=${W}`, "POST", { sheetId: pdf.id, kind: "query", body: "Is this the final handoff, or still a draft?" });
await api(`/api/marks/add?ws=${W}`, "POST", { sheetId: pdf.id, kind: "objection", body: "The budget column is missing from this one." });

/* ---------------- the page ---------------- */
const chrome = await startChrome(`${BASE}/?ws=${W}`);
const c = await connect("8899");
await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
await sleep(1800);
await c.js(`loadState()`);
await sleep(700);

/* The profile outlives the run, and the fold is exactly the kind of thing that is meant to: clear it
   so this probe measures a desk nobody has arranged yet, and every later verdict starts from defaults. */
const startClean = async () => {
  await c.js(`localStorage.removeItem("deskwork.papersFold"); localStorage.removeItem("deskwork.papersAxis"); renderStacks();`);
  await sleep(200);
};
await startClean();

const shot = async (name, only) => {
  if (!SHOTS) return;
  const box = await c.js(`(() => { const s = document.querySelector(${JSON.stringify(only || "#stacks .pgroups")}); if (!s) return null;
    if (${!!only}) { s.scrollIntoView({ block: "center" });          // a tucked cover usually lies below the fold
      const r = s.getBoundingClientRect(); return { x: Math.max(0, r.x - 10), y: Math.max(0, r.y - 10), width: r.width + 20, height: r.height + 20 }; }
    const r = s.closest('.stack').getBoundingClientRect();
    return { x: Math.max(0, r.x - 12), y: Math.max(0, r.y - 12), width: Math.min(r.width + 24, 1440), height: Math.min(r.height + 24, 1000 - Math.max(0, r.y - 12)) }; })()`);
  const b = await c.send("Page.captureScreenshot", { format: "png", ...(box ? { clip: { ...box, scale: 1 } } : {}) });
  await fs.mkdir(`${RIG}/shots`, { recursive: true });
  await fs.writeFile(`${RIG}/shots/${name}.png`, Buffer.from(b.data, "base64"));
  console.log(`  shot: ${RIG}/shots/${name}.png`);
};
const js = (expr) => c.js(`(async () => { const S = (0, eval)("S"); ${expr} })()`);
const click = (key) => c.js(`document.querySelector('#stacks .pgroup[data-group="${key}"] [data-group="${key}"]').click()`);

// the agent stack as the human sees it: which covers, folded or not, and the sheets actually present
const stack = () => c.js(`(() => {
  const pile = document.querySelector('#stacks .pgroups');
  if (!pile) return null;
  const groups = [...pile.querySelectorAll(".pgroup")].map((g) => {
    const cover = g.querySelector(".sheet[data-group]");
    const r = g.getBoundingClientRect();
    return {
      key: cover?.dataset.group || "", open: g.classList.contains("open"), tuck: g.classList.contains("tuck"),
      title: cover?.querySelector(".title")?.textContent || "",
      meta: cover?.querySelector(".meta")?.textContent || "",
      chev: cover?.querySelector(".chev")?.textContent || "",
      pens: [...(cover?.querySelectorAll(".pens") || [])].map((p) => p.textContent.trim()).join(","),
      sheets: [...g.querySelectorAll(".sheet:not(.group)")].map((s) => s.querySelector(".title")?.textContent || ""),
      top: Math.round(r.top), h: Math.round(r.height), read: !!g.querySelector(".op"),
    };
  });
  return {
    axis: pile.dataset.axis,
    seg: [...pile.closest(".stack").querySelectorAll("h2 .seg .segb")].map((b) => ({ label: b.textContent, on: b.getAttribute("aria-pressed") === "true" })),
    groups, sheetsTotal: pile.querySelectorAll(".sheet:not(.group)").length,
  };
})()`);
const seg = (label) => c.js(`[...document.querySelectorAll('#stacks h2 .seg .segb')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
const viewer = () => c.js(`({ open: !document.querySelector("#viewerScrim").classList.contains("hidden"), title: document.querySelector("#viewerTitle").textContent })`);

/* ---- 1. the default filing: by turn, one cover per turn, newest highest ---- */
let s = await stack();
ok("the stack is groups now, not one pile", !!s && s.groups.length === 4, JSON.stringify(s?.groups?.map((g) => g.key)));
ok("it is filed by turn until the human says otherwise", s?.axis === "turn", String(s?.axis));
ok("the newest turn lies highest on the desk", !!s && [...s.groups].sort((a, b) => a.top - b.top)[0].key === "turn:3", s ? s.groups.map((g) => `${g.key}@${g.top}`).join(" ") : "no stack");
ok("the turn order on the screen runs newest → oldest", !!s && JSON.stringify([...s.groups].sort((a, b) => a.top - b.top).map((g) => g.key).filter((k) => k !== "turn:0")) === JSON.stringify(["turn:3", "turn:2", "turn:1"]), s?.groups?.map((g) => `${g.key}@${g.top}`).join(" "));
ok("a turn with no memo gets a cover of its own", !!s && s.groups.some((g) => g.key === "turn:0" && /no memo/i.test(g.title)), s?.groups?.find((g) => g.key === "turn:0")?.title);
ok("the desk arrives tidy: one group open — the one with the most recent work — the rest folded",
  !!s && s.groups.filter((g) => g.open).map((g) => g.key).join() === "turn:3" && s.groups.filter((g) => !g.open).map((g) => g.key).sort().join() === "turn:0,turn:1,turn:2",
  JSON.stringify(s?.groups?.map((g) => `${g.key}:${g.open ? "open" : "folded"}`)));
ok("an open group lays out its own papers, nothing else", !!s && s.groups.find((g) => g.key === "turn:3")?.sheets.length === 5, JSON.stringify(s?.groups?.map((g) => g.sheets.length)));
await shot("papers-by-turn-default");

ok("a cover reads as a cover: dashed edge, its own stock", (await c.js(`(() => {
  const cover = document.querySelector('#stacks .pgroup[data-group="turn:1"] .sheet[data-group]');
  const s = getComputedStyle(cover);
  return s.borderStyle.split(" ").includes("dashed") && s.backgroundImage.includes("gradient");
})()`)) === true);
const chevReport = await c.js(`(() => {
  const cover = document.querySelector('#stacks .pgroup[data-group="turn:3"] .sheet[data-group]'); // the unread one: it carries the stamp
  const box = (sel) => { const n = cover.querySelector(sel); return n && n.getBoundingClientRect(); };
  const chev = box('.chev'), stamp = box('.stamp'), rm = box('.rm'), op = box('.op');
  const cross = (a, b) => !!a && !!b && a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top;
  const r = (b) => (b ? [Math.round(b.left), Math.round(b.right), Math.round(b.top), Math.round(b.bottom)].join(",") : "-");
  return (cross(chev, stamp) || cross(chev, rm) || cross(chev, op) || !(chev.width > 20))
    ? "collides: chev " + r(chev) + " | stamp " + r(stamp) + " | rm " + r(rm) + " | op " + r(op) : "clear";
})()`);
ok("the fold affordance never lands on the stamp, the ✕ or the ☰", chevReport === "clear", chevReport);

/* ---- 2. folding is real ---- */
const folded = s.groups.find((g) => g.key === "turn:2");
ok("a folded group keeps NO sheets on the desk", folded.sheets.length === 0 && s.sheetsTotal === 5, `${s.sheetsTotal} sheets present — the open turn's, nothing else`);
await click("turn:2");
await sleep(200);
s = await stack();
const t2 = s.groups.find((g) => g.key === "turn:2");
ok("clicking the turn paper lays its pile out", t2.open === true && t2.sheets.length === 3, JSON.stringify(t2.sheets));
ok("and the chevron changes its word", /fold/i.test(t2.chev), t2.chev);
ok("the cover still carries the door that reads the memo", t2.read === true);
ok("two folded covers overlap by the same 44px two sheets do", (() => {
  const a = s.groups.find((g) => g.key === "turn:0"), b = s.groups.find((g) => g.key === "turn:1");
  if (!a || !b || a.open || b.open) return false;
  const lower = a.top > b.top ? a : b, upper = a.top > b.top ? b : a;
  const overlap = upper.top + upper.h - lower.top;
  return lower.tuck === true && upper.tuck === false && overlap > 30 && overlap < 60;
})(), s.groups.map((g) => `${g.key} tuck=${g.tuck} top=${g.top} h=${g.h}`).join(" | "));
ok("a tucked cover keeps its name on the strip that stays out, an untucked one keeps its face", (await c.js(`(() => {
  const tucked = document.querySelector('#stacks .pgroup.tuck .sheet[data-group]');
  const plain = [...document.querySelectorAll('#stacks .pgroup.folded:not(.tuck) .sheet[data-group]')][0];
  if (!tucked || !plain) return false;
  const shown = (n, sel) => getComputedStyle(n.querySelector(sel)).display !== "none" && getComputedStyle(n.querySelector(sel)).visibility !== "hidden";
  return shown(tucked, ".edge") && !shown(tucked, ".title") && shown(plain, ".title") && !shown(plain, ".edge");
})()`)) === true, s.groups.map((g) => `${g.key}:${g.open ? "open" : g.tuck ? "tuck" : "folded"}`).join(" "));

/* The strip's own spacing, measured — the defect the human circled on the desk: a cover outside a pile
   got no margin between its glyph, its title and its count, and read "🖼Images6 papers · 1.6 MB". The
   label's parts must be legible as three things wherever the label is painted: on a tucked cover (no
   pile around it) and on a buried sheet in a pile (where the rules were first written).
   The sheet is rotated; measure the gaps with the rotation set aside, then put it back. */
const labelGaps = (sel) => c.js(`(() => {
  const cover = document.querySelector(${JSON.stringify(sel)});
  if (!cover) return null;
  const edge = cover.querySelector(".edge"); if (!edge) return null;
  const had = cover.style.getPropertyValue("--r");
  cover.style.setProperty("--r", "0deg");
  const parts = [...edge.childNodes]
    .filter((n) => (n.nodeType === 3 ? n.textContent.trim() : n.classList.contains("e-kind") || n.classList.contains("e-meta")))
    .map((n) => { const rg = document.createRange(); rg.selectNodeContents(n); const b = rg.getBoundingClientRect();
                  return { tag: n.nodeType === 3 ? "title" : n.className.split(" ")[0], l: b.left, r: b.right }; })
    .sort((a, b) => a.l - b.l);
  const gaps = [];
  for (let i = 1; i < parts.length; i++) gaps.push(+(parts[i].l - parts[i - 1].r).toFixed(1));
  if (had === "") cover.style.removeProperty("--r"); else cover.style.setProperty("--r", had);
  const px = (sel, side) => { const n = edge.querySelector(sel); if (!n) return 0;
    const cs = getComputedStyle(n); return parseFloat(side === "m" ? cs.marginLeft : cs.marginRight) || 0; };
  // the gap the eye judges is the CSS margin; the measured rect gap sits a hair under it, because an
  // emoji's ink box is narrower than its advance. Both are checked: a welded label scores ~0 either way.
  return { parts: parts.map((p) => p.tag), gaps, kind: px(".e-kind", "r"), meta: px(".e-meta", "m"), text: edge.textContent };
})()`);
const tuckLabel = await labelGaps("#stacks .pgroup.tuck .sheet[data-group]");
const legible = (L) => L?.parts?.join() === "e-kind,title,e-meta" && L.gaps.every((g) => g >= 2.5) && L.kind >= 4 && L.meta >= 5;
ok("a tucked cover's spine label keeps its glyph, title and count apart (the jam the human circled)",
  legible(tuckLabel), JSON.stringify(tuckLabel));
const pileLabel = await labelGaps("#stacks .pgroup.open .pile .sheet:not(:last-child)");
ok("and a buried sheet in a pile reads the same — one label, one spacing, wherever it is painted",
  legible(pileLabel),
  JSON.stringify(pileLabel));
await shot("papers-by-turn-one-open");
await shot("cover-edge-tucked", "#stacks .pgroup.tuck .sheet[data-group]");   // the spine label, close up

await click("turn:2");
await sleep(200);
s = await stack();
ok("clicking it again folds the pile away", s.groups.find((g) => g.key === "turn:2")?.open === false && s.sheetsTotal === 5, `sheets now ${s.sheetsTotal}`);
ok("the fold is the human's, and outlives the tab", /"turn:2":false/.test((await c.js(`localStorage.getItem("deskwork.papersFold")`)) || ""), await c.js(`localStorage.getItem("deskwork.papersFold")`));

await c.js(`location.reload()`);
await sleep(1800);
await c.js(`loadState()`);
await sleep(600);
s = await stack();
ok("after a reload the desk comes back as the human left it", s.groups.find((g) => g.key === "turn:2")?.open === false && s.groups.find((g) => g.key === "turn:3")?.open === true,
  JSON.stringify(s?.groups?.map((g) => [g.key, g.open])));

/* ---- 2b. the fold that used to do nothing: a turn's memo cover ----
   The human's report: folding worked on every group except the turn/memo ones. The reason lived in the
   desk, not in the click — an unread memo (or fresh paper) outranked the fold the moment it was written,
   so the desk painted the group open again. Their hand on the fold must always beat a desk-side signal. */
await click("turn:3");
await sleep(250);
s = await stack();
ok("▾ FOLD on the newest turn's memo cover folds it, like any other cover",
  s.groups.find((g) => g.key === "turn:3")?.open === false && s.sheetsTotal === 0,
  s.groups.map((g) => `${g.key}:${g.open ? "open" : "folded"}/${g.sheets.length}`).join(" "));
ok("the fold is stored against the very signal that used to fight it",
  String(await c.js(`localStorage.getItem("deskwork.papersFold")`)).includes('"turn:3":false'),
  await c.js(`localStorage.getItem("deskwork.papersFold")`));
await c.js(`location.reload()`);
await sleep(1700);
await c.js(`loadState()`);
await sleep(500);
s = await stack();
ok("and a reload does not unfold it — while the cover still wears its ● unread, so the memo is not lost",
  s.groups.find((g) => g.key === "turn:3")?.open === false && s.sheetsTotal === 0
    && (await c.js(`!!document.querySelector('#stacks .pgroup[data-group="turn:3"] .sheet .stamp')`)) === true,
  JSON.stringify(s?.groups?.map((g) => [g.key, g.open])));

/* ---- 3. fresh work announces itself, even into a pile the human shut ---- */
const p1 = made[1].find((i) => i.path === "output/handoff.md");
const freshIntoFolded = await js(`
  S.fresh.set(${JSON.stringify(p1.id)}, Date.now() + 4000);   // the app's own five-second clock
  renderStacks();
  const g = document.querySelector('#stacks .pgroup[data-group="turn:1"]');
  const cover = g.querySelector('.sheet[data-group]');
  return { folded: !g.classList.contains("open"), for: cover.dataset.freshFor || null,
           shaking: cover.classList.contains("fresh"), name: getComputedStyle(cover).animationName };
`);
ok("paper arriving this second does not unfold a pile the human shut", freshIntoFolded?.folded === true, JSON.stringify(freshIntoFolded));
ok("instead the cover shakes in its papers' place, so work is never seen to vanish",
  freshIntoFolded?.shaking === true && freshIntoFolded.for === p1.id && freshIntoFolded.name !== "none", JSON.stringify(freshIntoFolded));
const settled = await js(`
  await new Promise((r) => setTimeout(r, 900));               // the shake is over; nothing moves either way
  renderStacks();
  return document.querySelector('#stacks .pgroup[data-group="turn:1"]')?.classList.contains("open");
`);
ok("and it leaves nothing behind: the pile is exactly as the human left it", settled === false, String(settled));

/* ---- 4. the other filing: what the paper IS ---- */
await startClean();
await seg("by type");
await sleep(250);
s = await stack();
ok("the switch lives in the stack's own name-line", s.seg.length === 2 && s.seg.some((b) => b.label === "by turn" && !b.on) && s.seg.some((b) => b.label === "by type" && b.on), JSON.stringify(s.seg));
const keys = [...s.groups].sort((a, b) => a.top - b.top).map((g) => g.key);
ok("the kinds asked for are the kinds on the desk, in that order", JSON.stringify(keys) === JSON.stringify(["memos", "type:report", "type:image", "type:document", "type:data", "type:code", "type:other"]), JSON.stringify(keys));
ok("by type keeps the same rule: one group open, the rest covers with nothing under them",
  s.groups.filter((g) => g.open).map((g) => g.key).join() === "memos"
    && s.groups.filter((g) => g.key !== "memos").every((g) => g.open === false && g.sheets.length === 0),
  s.groups.map((g) => `${g.key}:${g.open ? "open" : "folded"}/${g.sheets.length}`).join(" "));
ok("the memos are paper but not files: they lead the desk as their own cover", keys[0] === "memos" && /memo/i.test(s.groups.find((g) => g.key === "memos")?.title || ""), s.groups.find((g) => g.key === "memos")?.title);
await shot("papers-by-type-folded");

// every group open at once: the filing itself, counted rather than described
await c.js(`localStorage.setItem("deskwork.papersFold", JSON.stringify(Object.fromEntries([...document.querySelectorAll('#stacks .pgroup')].map((g) => [g.dataset.group, true])))); renderStacks();`);
await sleep(250);
s = await stack();
const filed = s.groups.filter((g) => g.key !== "memos").flatMap((g) => g.sheets);
const KIND_TEST = {
  "type:report": /\.md$/i, "type:image": /\.(png|jpe?g|gif|webp|svg)$/i, "type:document": /\.(pdf|docx?|xlsx?)$/i,
  "type:data": /\.(csv|json|ya?ml|tsv)$/i, "type:code": /\.(js|ts|mjs|py|css|html)$/i, "type:other": /^README$/i,
};
ok("opened, by type files all twelve papers", filed.length === 12, `${filed.length} sheets across the kinds`);
ok("and every paper lands in exactly one kind", new Set(filed).size === 12, `${new Set(filed).size} distinct names`);
ok("each group holds only its own kind", s.groups.filter((g) => KIND_TEST[g.key]).every((g) => g.sheets.every((t) => KIND_TEST[g.key].test(t))),
  s.groups.map((g) => `${g.key}=[${g.sheets.join(",")}]`).join(" "));
ok("md→report, png→image, pdf/docx→document, csv/json→data, js→code, no-extension→other", (() => {
  const g = (k) => s.groups.find((x) => x.key === k) || { sheets: [], title: "" };
  return g("type:report").sheets.length === 4 && g("type:image").sheets.length === 2 && g("type:document").sheets.length === 2 &&
    g("type:data").sheets.length === 2 && g("type:code").sheets.length === 1 && g("type:other").sheets.length === 1 &&
    /report/i.test(g("type:report").title) && /image/i.test(g("type:image").title) && /document/i.test(g("type:document").title);
})(), s.groups.map((g) => `${g.title}:${g.sheets.length}`).join(" | "));
ok("the memos group holds the memos", s.groups.find((g) => g.key === "memos")?.sheets.length === 3, JSON.stringify(s.groups.find((g) => g.key === "memos")?.sheets));
// filed by type, a memo is an ordinary sheet again: clicking it means reading it, not folding anything
await c.js(`document.querySelector('#stacks .pgroup[data-group="memos"] #memo-3').click()`);
await sleep(400);
const vType = await viewer();
ok("filed by type, clicking a memo reads it — it is not a cover there", vType.open === true && /memo — turn 3/.test(vType.title), JSON.stringify(vType));
ok("…and it grew no fold affordance of its own", (await c.js(`!!document.querySelector('#stacks .pgroup[data-group="memos"] #memo-3 .chev')`)) === false);
await c.js(`document.querySelector("#viewerClose").click()`);
await sleep(200);
// and back to folded, so the click below is a lift rather than a fold
await c.js(`localStorage.setItem("deskwork.papersFold", "{}"); renderStacks();`);
await sleep(200);

await click("type:image");
await sleep(200);
s = await stack();
const img = s.groups.find((g) => g.key === "type:image");
ok("lifting the image paper brings out the screenshots and nothing else", img.open === true && img.sheets.length === 2 && img.sheets.every((t) => /\.png$/.test(t)), JSON.stringify(img.sheets));
ok("the neighbours stay folded while you look", s.groups.find((g) => g.key === "type:document")?.open === false);
ok("the filing is remembered too: a reload comes back by type", (await c.js(`localStorage.getItem("deskwork.papersAxis")`)) === "type");
await shot("papers-by-type-images-open");

/* ---- 5. nothing owed goes out of sight ---- */
await seg("by turn");
await sleep(250);
s = await stack();
const t2b = s.groups.find((g) => g.key === "turn:2");
ok("a folded cover carries the 🖊 of everything under it", t2b.open === false && /2/.test(t2b.pens), `pens="${t2b.pens}" with ${t2b.sheets.length} sheets hidden`);
await click("turn:2");
await sleep(200);
s = await stack();
const sheetsMarks = await c.js(`[...document.querySelectorAll('#stacks .pgroup[data-group="turn:2"] .sheet:not(.group) .pens')].map((p) => p.textContent.trim())`);
ok("opened, the mark shows on the sheet that actually carries it", sheetsMarks.join(",").includes("2"), JSON.stringify(sheetsMarks));
const coverStill = await c.js(`document.querySelector('#stacks .pgroup[data-group="turn:2"] .sheet[data-group] .pens')?.textContent?.trim() || "(none)"`);
ok("and an open cover does not say it twice — the sheets carry their own pens", coverStill === "(none)", `cover reads "${coverStill}"`);

/* ---- 6. the memo cover: the click folds, the ☰ reads ---- */
await click("turn:1");
await sleep(200);
let v = await viewer();
ok("clicking a memo cover works on the pile, never on the memo itself", v.open === false, JSON.stringify(v));
await c.js(`document.querySelector('#stacks .pgroup[data-group="turn:1"] [data-group="turn:1"] .op').click()`);
await sleep(400);
v = await viewer();
ok("☰ on the cover reads that turn's memo", v.open === true && /memo — turn 1/.test(v.title), JSON.stringify(v));
await c.js(`document.querySelector("#viewerClose").click()`);
await sleep(200);

/* ---- 7. the desk's own machinery still works through a group ---- */
const sheets = await c.js(`[...document.querySelectorAll('#stacks .pgroup[data-group="turn:1"] .sheet:not(.group)')].map((s) => s.dataset.id)`);
ok("sheets inside a group are ordinary sheets: openable, shelvable, rm and ↗ and all", sheets.length === 3 && (await c.js(`!!document.querySelector('#stacks .pgroup[data-group="turn:1"] .sheet:not(.group) .rm') && !!document.querySelector('#stacks .pgroup[data-group="turn:1"] .sheet:not(.group) .op')`)) === true, JSON.stringify(sheets));
const takeOne = await c.js(`(() => { document.querySelector('#stacks .pgroup[data-group="turn:1"] .sheet:not(.group) .rm').click(); return true; })()`);
await sleep(600);
const afterTake = await stack();
const t1 = afterTake.groups.find((g) => g.key === "turn:1");
ok("taking one sheet from an open group leaves the group and its other sheets", t1?.open === true && t1?.sheets?.length === 2, JSON.stringify(t1?.sheets));
ok("and the group does not vanish while it still has papers", t1 !== undefined, JSON.stringify(afterTake.groups.map((g) => g.key)));

/* ---- 8. the dossier: what a group cover is, and what it has to say ---- */
await startClean();
await sleep(250);

const ds = (key) => c.js(`(() => {
  const cover = document.querySelector('#stacks .pgroup[data-group="${key}"] .sheet[data-group]');
  if (!cover) return null;
  const cs = getComputedStyle(cover);
  const ix = cover.querySelector(".ds-index");
  return {
    ref: cover.querySelector(".ds-ref")?.textContent || "",
    tab: cover.querySelector(".ds-tab-tx")?.textContent || "",
    nos: [...cover.querySelectorAll(".ds-row .ds-no")].map((n) => n.textContent),
    rows: [...cover.querySelectorAll(".ds-row .ds-name")].map((n) => n.textContent),
    more: cover.querySelector(".ds-more")?.textContent || "",
    index: !!ix && getComputedStyle(ix).display !== "none",
    holes: (cs.backgroundImage.match(/radial-gradient/g) || []).length,
    tie: cover.querySelector(".ds-str") ? getComputedStyle(cover.querySelector(".ds-str")).transform : "",
  };
})()`);
// decorative furniture must never stand where a door is
const clearOfDoors = (key) => c.js(`(() => {
  const cover = document.querySelector('#stacks .pgroup[data-group="${key}"] .sheet[data-group]');
  if (!cover) return "no cover";
  const box = (sel) => { const n = cover.querySelector(sel); if (!n || getComputedStyle(n).display === "none") return null; const b = n.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
  const hit = (a, b) => !!a && !!b && a.r > b.l && b.r > a.l && a.b > b.t && b.b > a.t;
  const doors = [".rm", ".op", ".chev", ".pens", ".stamp"];
  for (const d of [".ds-tab", ".ds-tie", ".ds-index", ".ds-ref", ".glyph"]) {
    const a = box(d);
    for (const sel of doors) { const p = box(sel); if (hit(a, p)) return d + " over " + sel + " [" + Math.round(a.t) + "," + Math.round(a.b) + "] vs [" + Math.round(p.t) + "," + Math.round(p.b) + "]"; }
  }
  const cb = cover.getBoundingClientRect();
  const frame = { l: cb.left, r: cb.right, t: cb.top, b: cb.bottom };
  for (const d of [".ds-index", ".ds-ref", ".ds-tie"]) { const a = box(d); if (a && (a.l < frame.l - 1 || a.r > frame.r + 1)) return d + " runs outside the folder"; }
  return "clear";
})()`);

const t2papers = await c.js(`S.items.filter((i) => i.turn === 2).map((i) => i.title)`);
const expect = t2papers.slice().reverse().slice(0, 3);
// turn:2 is the shut cover whose FACE is showing: the turn above it lies open, so it is not tucked away
const shut = await ds("turn:2");
ok("a SHUT folder prints what is filed inside — the reason the card is a dossier", shut?.rows.join() === expect.join(), `index ${JSON.stringify(shut?.rows)} vs the desk ${JSON.stringify(expect)}`);
ok("the enclosures are numbered the way the eye meets them, top sheet first", shut?.nos.join() === expect.map((_, i) => String(i + 1).padStart(2, "0")).join() && shut.rows.length === expect.length,
  JSON.stringify(shut?.nos));
ok("the case line says which case this is", /dossier · № 02 · \d/.test(shut?.ref || ""), shut?.ref);
ok("the tab wears the group's own name", shut?.tab === "turn 2", shut?.tab);
ok("the holes are punched through the folder's left strip, not drawn as a glyph", shut?.holes === 2, `${shut?.holes} holes painted`);
ok("a file with more papers than the index holds says so instead of pretending", (await ds("turn:3"))?.more === "+2 more in this file", (await ds("turn:3"))?.more);
ok("open the file and the index goes away — the papers themselves are the index now", (await ds("turn:3"))?.index === false && shut?.index === true,
  `shut index ${shut?.index}, open index ${(await ds("turn:3"))?.index}`);
ok("a folder tucked under another one keeps the strip that is left: the spine label, not a second index",
  (await ds("turn:1"))?.index === false && (await c.js(`!!document.querySelector('#stacks .pgroup[data-group="turn:1"].tuck .edge')`)) === true,
  `tucked index ${(await ds("turn:1"))?.index}`);
ok("the string tie is taut on a shut file and swung aside on an open one", shut?.tie !== (await ds("turn:3"))?.tie
  && /matrix/.test((await ds("turn:3"))?.tie || "") === true, `shut "${shut?.tie}" open "${(await ds("turn:3"))?.tie}"`);
const doorReports = async () => (await Promise.all(["turn:1", "turn:2", "turn:3"].map(clearOfDoors))).map((r, i) => `turn:${i + 1}: ${r}`).join(" | ");
ok("the dossier's furniture never stands in front of a door", (await doorReports()) === "turn:1: clear | turn:2: clear | turn:3: clear", await doorReports());
const coverLabel = await c.js(`document.querySelector('#stacks .pgroup[data-group="turn:2"] .sheet[data-group]').getAttribute("aria-label") || ""`);
ok("the shut folder says its enclosures to the ear too, in one sentence", /turn 2/.test(coverLabel) && /README/.test(coverLabel) && !/01\s/.test(coverLabel), coverLabel);
const tabRoom = await c.js(`(() => {
  // measure with the sheets' own rotation set aside: the clearance a tab has is 14px of margin minus the
  // 9px it stands proud, and ±1.5° of rotation inflates a bounding box by more than that
  const gs = [...document.querySelectorAll("#stacks .pgroup:not(.tuck)")].map((g) => {
    const cover = g.querySelector(".sheet[data-group]");
    const had = cover?.style.getPropertyValue("--r");
    if (cover) cover.style.setProperty("--r", "0deg");
    return { top: g.getBoundingClientRect().top, h: g.getBoundingClientRect().height, cover, had };
  });
  const out = (() => {
    const gs2 = gs.slice().sort((a, b) => a.top - b.top);
    for (let i = 1; i < gs2.length; i++) {
      const above = gs2[i - 1], below = gs2[i];
      const tab = below.cover?.querySelector(".ds-tab");
      if (!tab) continue;
      const tb = tab.getBoundingClientRect();
      if (tb.top < above.top + above.h - 1) return "the tab of one folder lies under the folder above it: tab top " + Math.round(tb.top) + ", folder above ends " + Math.round(above.top + above.h);
    }
    return "clear";
  })();
  gs.forEach((g) => { if (g.cover) { if (g.had === "") g.cover.style.removeProperty("--r"); else g.cover.style.setProperty("--r", g.had); } });
  return out;
})()`);
ok("every tab has room to stand: no folder's tab lies under the folder above it", tabRoom === "clear", tabRoom);
await shot("dossier-shut-and-open");
await shot("dossier-cover-shut", '#stacks .pgroup[data-group="turn:2"] .sheet[data-group]');
await shot("dossier-cover-memo", '#stacks .pgroup[data-group="turn:3"] .sheet[data-group]');
await shot("dossier-cover-tucked", '#stacks .pgroup[data-group="turn:1"].tuck .sheet[data-group]');

/* ---- 9. the trail: ◂ ▸ through the pile a paper was lifted out of ---- */
await startClean();
await sleep(250);
const nav = () => c.js(`(() => {
  const n = document.querySelector("#viewerNav");
  return {
    vis: !!n && !n.classList.contains("hidden"),
    at: n?.querySelector(".vp-n")?.textContent || "", total: n?.querySelector(".vp-total")?.textContent || "",
    where: n?.querySelector(".vp-where")?.textContent || "",
    prev: document.querySelector("#viewerPrev")?.title || "", next: document.querySelector("#viewerNext")?.title || "",
    title: document.querySelector("#viewerTitle").textContent,
    open: !document.querySelector("#viewerScrim").classList.contains("hidden"),
  };
})()`);
const step = (d) => c.js(`document.querySelector("#viewer${d > 0 ? "Next" : "Prev"}").click()`);
const press = async (k) => {
  const [key, code, vk] = { ArrowLeft: ["ArrowLeft", "ArrowLeft", 37], ArrowRight: ["ArrowRight", "ArrowRight", 39], Escape: ["Escape", "Escape", 27] }[k];
  await c.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk });
  await c.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
};
const closeViewer = () => c.js(`document.querySelector("#viewerClose").click()`);

await c.js(`document.querySelector('#stacks .pgroup[data-group="turn:3"] .pile > .sheet:last-child').click()`);
await sleep(500);
let w = await nav();
ok("opening a paper out of a pile brings the pile into the modal with it", w.vis === true && w.open && w.at === "2" && w.total === "6", JSON.stringify(w));
await shot("viewer-trail-nav", "#viewerModal");
ok("the strip names the pile you are standing in", /turn 3/.test(w.where || ""), w.where);
ok("and the arrows say which paper is coming before you ask for it", /“turn 3 settled”/.test(w.prev) && /“build\.js”/.test(w.next), `◂ ${w.prev} ▸ ${w.next}`);
await step(1); await sleep(450); w = await nav();
ok("▸ takes you to the next paper down the pile", /build\.js/.test(w.title) && w.at === "3", JSON.stringify(w));
await step(-1); await sleep(450); w = await nav();
ok("◂ walks back up it", /state\.json/.test(w.title) && w.at === "2", JSON.stringify(w));
await step(-1); await sleep(450); w = await nav();
ok("the turn's own memo is the first paper of its file, not a header above it", /memo — turn 3/.test(w.title) && w.at === "1", JSON.stringify(w));
await step(-1); await sleep(450); w = await nav();
ok("the run wraps — a pile is a stack of paper, not a scroll bar", w.at === "6" && /analysis\.md/.test(w.title), JSON.stringify(w));
await press("ArrowRight"); await sleep(450); w = await nav();
ok("→ on the keyboard does the same thing as ▸", w.at === "1" && /memo — turn 3/.test(w.title), JSON.stringify(w));
await press("ArrowLeft"); await sleep(450); w = await nav();
ok("and ← does the same thing as ◂", w.at === "6" && /analysis\.md/.test(w.title), JSON.stringify(w));

await c.js(`document.querySelector("#viewerPos").click()`); await sleep(250);
const ix = await c.js(`(() => { const l = document.querySelector(".vnav-list"); return l && {
  head: l.querySelector(".vnav-h").textContent, rows: [...l.querySelectorAll(".vnav-row .vr-t")].map((n) => n.textContent),
  on: l.querySelectorAll(".vnav-row.on").length, expanded: document.querySelector("#viewerPos").getAttribute("aria-expanded") }; })()`);
ok("the counter is also the index of the whole run", ix?.rows?.length === 6 && ix.on === 1 && ix.expanded === "true" && /turn 3/.test(ix.head || ""), JSON.stringify(ix));
await shot("viewer-pile-index", "#viewerModal");
await press("Escape"); await sleep(250);
ok("Escape puts the index away and leaves the paper standing", (await c.js(`!document.querySelector(".vnav-list") && !document.querySelector("#viewerScrim").classList.contains("hidden")`)) === true);
await c.js(`document.querySelector("#viewerPos").click()`); await sleep(200);
await c.js(`[...document.querySelectorAll(".vnav-list .vnav-row")][4].click()`); await sleep(500);
w = await nav();
ok("a row of the index jumps straight to that paper — no ▸'ing your way there", w.at === "5" && /after\.png/.test(w.title), JSON.stringify(w));

await closeViewer(); await sleep(200);
await c.js(`openViewer(${JSON.stringify(loose.id)})`); await sleep(500); w = await nav();
ok("a paper opened from nowhere carries no stale pile with it", w.vis === false && w.open === true, JSON.stringify(w));
await closeViewer(); await sleep(200);
await click("turn:0"); await sleep(250);
await c.js(`document.querySelector('#stacks .pgroup[data-group="turn:0"] .pile > .sheet').click()`); await sleep(500); w = await nav();
ok("a sheet that is the only paper in its pile is not offered a tour", w.vis === false && /loose-end\.md/.test(w.title), JSON.stringify(w));

await closeViewer(); await sleep(200);
await c.js(`document.querySelector('#stacks .pgroup[data-group="turn:3"] .sheet[data-group] .op').click()`); await sleep(600); w = await nav();
ok("reading a turn's memo from its cover puts you at the head of that file", w.vis === true && w.at === "1" && w.total === "6" && /memo — turn 3/.test(w.title), JSON.stringify(w));
await c.js(`document.querySelector(".memo-view .mgo").click()`); await sleep(550); w = await nav();
ok("the memo's own doors keep you walking the same run", w.vis === true && w.at === "2" && /state\.json/.test(w.title), JSON.stringify(w));
await closeViewer(); await sleep(200);
await click("turn:3"); await sleep(250);   // fold the file shut again
await c.js(`document.querySelector('#stacks .pgroup[data-group="turn:3"] .sheet[data-group] .op').click()`); await sleep(600); w = await nav();
ok("a folded turn's memo still knows its own papers — the file is the memo plus what it left", w.vis === true && w.total === "6", JSON.stringify(w));
await closeViewer(); await sleep(200);

/* the run is a snapshot; a paper taken off the desk while you read is not in it any more */
await closeViewer(); await sleep(200);
await click("turn:3"); await sleep(300);   // lift the file shut in the previous verdict back open
await c.js(`document.querySelector('#stacks .pgroup[data-group="turn:3"] .pile > .sheet:last-child').click()`); await sleep(500);
const planId = ((await api(`/api/state?ws=${W}`)).json.items.find((i) => i.title === "plan.docx") || {}).id;
await api(`/api/items/${planId}?ws=${W}`, "DELETE");
await c.js(`loadState()`); await sleep(500);
await step(1); await sleep(450);
await step(1); await sleep(550);
w = await nav();
ok("a paper that left the desk drops out of the run instead of being offered again", w.total === "5" && /build\.js/.test(w.title) && /· 5 papers/.test(w.where), JSON.stringify(w));
await step(1); await sleep(450); w = await nav();
ok("and ▸ now lands on the page that is really there", /after\.png/.test(w.title) && w.at === "4", JSON.stringify(w));
await closeViewer(); await sleep(200);

/* the same filing under the desk's other lamp — the dossier is printed paper in both themes */
await seg("by type");
await sleep(300);
await c.js(`localStorage.setItem("deskwork.papersFold", "{}"); renderStacks();`);
await sleep(250);
await c.js(`document.body.classList.add("dark")`); await sleep(200);
await shot("dossier-dark-by-type", "#stacks .pgroups");
await c.js(`document.body.classList.remove("dark")`); await sleep(150);
await seg("by turn");
await sleep(300);

ok("the page never threw", (c.logs || []).filter((l) => /^EXCEPTION/.test(l)).length === 0, (c.logs || []).filter((l) => /^EXCEPTION/.test(l)).slice(0, 4).join(" | "));

c.ws.close();
try { chrome.kill(); } catch {}
console.log(`\n${fails === 0 ? "ALL VERDICTS PASSED" : fails + " VERDICT(S) FAILED"}`);
process.exit(fails ? 1 : 0);
