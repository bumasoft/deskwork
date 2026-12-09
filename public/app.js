/* DeskWork frontend — vanilla, no build step. */
"use strict";

/* ---------------- tiny dom helpers ---------------- */
const $ = (s) => document.querySelector(s);
const el = (tag, cls, ...kids) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  for (const k of kids) n.append(k.nodeType ? k : document.createTextNode(k));
  return n;
};
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const fmtSize = (n) => (n == null ? "" : n > 999999 ? `${(n / 1048576).toFixed(1)} MB` : n > 999 ? `${Math.round(n / 1024)} KB` : `${n} B`);

/* ---------------- state ---------------- */
const S = {
  boot: { activeId: null, workspaces: [] },
  // the desk THIS TAB looks at — kept per tab so one window can work a desk
  // while assistants stay seated at others. Server activeId is only a default.
  wsId: null,
  deskStates: {}, // wsId -> agent state, so background desks show as busy
  ws: null,
  items: [],
  plan: { status: "", items: [] },
  memos: [], // one memo per finished turn — what the assistant left behind
  touched: { folders: [] }, // what changed in the human's own folders, measured on disk
  /* What the linked folders look like to git, asked after the desk has painted and never saved.
     A repo's state is not the desk's paper and not its memory: yesterday's answer is not a fact
     today, so this map is emptied on every desk switch and on every turn that ends. */
  git: {},
  hasMemos: false, // false against an older server that sends no memos at all
  agentState: "off", // off | idle | working
  activity: "",
  streamPhase: "", // "" | "think" | "say": which block the assistant is writing right now
  questions: new Map(),
  /* What each desk is waiting on, from the server's ledger: wsId -> {need, seq, headline, …}. It is
     deliberately not cleared on a desk switch — a desk this tab is not looking at keeps needing the
     human — and it is what the badge, the catch-up and the "who is waiting" count read. */
  attention: {},
  ledgerSeen: false, // false against a server with no ledger, where the old per-event knock remains
  traceFilter: "all",
  /* The side chat's own view state, per desk like everything else on this object: it is a different
     session from the desk assistant, so its state is kept apart from `agentState` on purpose — the
     pill beside the gears means "the desk assistant", and a chatting assistant is not seated. */
  chatState: "off", // off | idle | working
  chatActivity: "", // which tool it is reaching for right now, shown in the panel's own pill
  chatAsks: new Map(), // ask_user questions answered inside the panel, never in the desk's question rail
  shelf: [], // sheets taken off the desk — .desk/trash on disk
  /* This desk's packed-away work sessions (workspaces/<id>/archive/), newest first, and whether
     the desk currently holds work an archive would take — folder references alone are not work. */
  archives: [],
  archiveHasWork: false,
  /* Marginalia. Counts travel with the desk (a card's badge and the tray read them); the marks
     themselves arrive for one sheet at a time, when that sheet is opened. */
  markCounts: { open: 0, orphaned: 0, bySheet: {} },
  viewerMarks: [],
  markDoubtsDefault: false, // what this desk's Settings say about the pencil, for the pad's box
  /* *Check the assumptions* — the review the assistant puts in front of the human before it builds:
     every sentence it is about to take for granted, and the human's verdict on each. `open` is the
     review holding the turn right now (at most one), `reviews` are the answered ones for this desk,
     newest first, which is what the memo and a reopened review read from. */
  reviewAssumptionsDefault: false,
  assumptions: { open: null, reviews: [] },
  selecting: false,
  picked: new Set(),
  anchor: null, // last picked sheet, so shift-click can range a stack
  fresh: new Map(), // node key -> deadline: papers the assistant just left, still shaking
  bubbleText: "",
  streaming: false,
  bubbleCollapsed: false, // the avatar folds the current reply away
  /* The prompt library: prompts the human kept, machine-wide (not this desk's), fetched once at boot
     and again whenever a tab saves or deletes one. Newest-reached-for first, as the server orders it. */
  prompts: [],
};

/* the desk this tab shows: a clicked notification seeds it via ?ws=, otherwise
   it resumes the desk this tab last looked at (sessionStorage is per tab). */
const bootDesk = new URLSearchParams(location.search).get("ws");
if (bootDesk && /^[a-z0-9-]+$/.test(bootDesk)) sessionStorage.setItem("deskwork.desk", bootDesk);
S.wsId = sessionStorage.getItem("deskwork.desk") || null;

/* The assistant's name, as the desk labels it. The single source of truth for the pile
   that carries their papers; server/prompt.md carries the same name in prose. */
const ASSISTANT_NAME = "Waka";

const KIND_META = {
  file: { icon: "📄", stack: "files", label: "Files" },
  folder: { icon: "🗂", stack: "folders", label: "Folders" },
  image: { icon: "🖼", stack: "images", label: "Images" },
  spec: { icon: "📐", stack: "specs", label: "Specs" },
  note: { icon: "📝", stack: "notes", label: "Notes" },
  voice: { icon: "🎙", stack: "notes", label: "Notes" },
  artifact: { icon: "🕶", stack: "agent", label: `${ASSISTANT_NAME}'s Papers` },
  // a memo put away is paper on the shelf too — declared last so "artifact" still names the stack
  memo: { icon: "📋", stack: "agent", label: `${ASSISTANT_NAME}'s Papers` },
};
/* The five kinds the desk hands the human — and the ONLY filing their side of the desk gets. There is no
   by-turn/by-type switch there because there is no other axis to switch to: their sheets are what the desk
   called them. The order is the order they lie on the desk, topmost first, so a repo you are working in
   stands at the head of the column and the pictures lie at the foot of it. */
const DESK_STACKS = ["folders", "specs", "notes", "files", "images"];
/* The kind that names a stack — "notes" is Notes 📝 whether the sheet came from the pad or the mic. */
const stackMeta = (stack) => KIND_META[Object.keys(KIND_META).find((k) => KIND_META[k].stack === stack)];
const EDITABLE = new Set(["spec", "note", "voice", "artifact"]);

/* ---------------- Waka's papers: what each one IS ----------------
   To the ledger every paper the assistant leaves is kind "artifact": a screenshot and a report are
   cut from the same cloth there. What a paper IS lives in its filename, and grouping is the desk's
   furniture rather than the paper's — so the type is read here and never written to the manifest,
   which is how a sheet the human dropped stays exactly the kind the desk gave it.
   The order of this list is the order the groups lie on the desk: what the assistant mostly leaves
   (reports, then screenshots) first, the rarer stuff last, "Other" always last so nothing is lost. */
const PAPER_TYPES = [
  { key: "report", label: "Reports", icon: "📑", exts: "md markdown mdx txt rtf adoc rst" },
  { key: "image", label: "Images", icon: "🖼", exts: "png jpg jpeg gif webp svg bmp heic avif ico tif tiff" },
  { key: "document", label: "Documents", icon: "📄", exts: "pdf doc docx odt pages xls xlsx xlsm ods ppt pptx key epub" },
  { key: "data", label: "Data", icon: "📊", exts: "csv tsv json jsonl ndjson yaml yml xml toml ini env sqlite db parquet" },
  { key: "code", label: "Code", icon: "🧾", exts: "js mjs cjs ts tsx jsx py rb go rs java kt swift c h cpp hpp cs sh zsh sql html css scss vue ipynb" },
  { key: "media", label: "Media", icon: "🎞", exts: "mp3 wav m4a ogg opus flac mp4 mov webm avi" },
  { key: "archive", label: "Archives", icon: "📦", exts: "zip tar tgz gz bz2 xz 7z rar dmg" },
  { key: "other", label: "Other paper", icon: "📎", exts: "" },
];
const PAPER_BY_EXT = new Map();
for (const t of PAPER_TYPES) for (const e of t.exts.split(" ")) if (e && !PAPER_BY_EXT.has(e)) PAPER_BY_EXT.set(e, t);

/* The type of one sheet, from its name — a dot at position 0 is a hidden file, not an extension. */
function paperTypeOf(it) {
  const name = String(it?.path || it?.title || "").split("/").pop() || "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return PAPER_BY_EXT.get(ext) || PAPER_TYPES[PAPER_TYPES.length - 1];
}

/* Two ways to arrange the assistant's papers, and the human's choice outlives the tab:
   "turn" (default) — each turn's papers folded under its own memo, the desk's own story;
   "type" — every report together, every screenshot together, whatever turn produced them. */
const PAPERS_AXIS_KEY = "deskwork.papersAxis";
const PAPERS_FOLD_KEY = "deskwork.papersFold"; // groupKey -> true open / false folded: the human's own hand
const papersAxis = () => { try { return localStorage.getItem(PAPERS_AXIS_KEY) === "type" ? "type" : "turn"; } catch { return "turn"; } };
function setPapersAxis(mode) {
  try { localStorage.setItem(PAPERS_AXIS_KEY, mode === "type" ? "type" : "turn"); } catch {}
  renderStacks();
}
const paperFoldMap = () => { try { return JSON.parse(localStorage.getItem(PAPERS_FOLD_KEY) || "{}"); } catch { return {}; } };

/* Is this group lying open? Two lines, and the order between them is the whole design.
   The human's own fold always wins — the desk may suggest, it must never unfold something they shut,
   which is the bug that made ▾ FOLD do nothing on the newest turn's memo. With no fold of theirs the
   desk lies tidy: ONE group opens itself, `groups[0]` — the topmost of the filing, where the most
   recent work lies — and every other group arrives folded. The caller passes that as a position, not
   as a shake timer, so the open group never quietly shuts itself five seconds after the work landed. */
function groupOpen(key, isDefault) {
  const folded = paperFoldMap();
  if (key in folded) return !!folded[key];
  return !!isDefault;
}
function setGroupOpen(key, open) {
  try { localStorage.setItem(PAPERS_FOLD_KEY, JSON.stringify({ ...paperFoldMap(), [key]: !!open })); } catch {}
  renderStacks();
}
/* A column's own door: one click shuts every dossier filed under it. It writes the same fold map a
   single cover writes, for every key at once, and renders once — so the human's hand per dossier is
   still what it always was, only the whole column obeyed this time. */
function foldAll(keys) {
  if (!keys.length) return;
  const map = paperFoldMap();
  let changed = false;
  for (const k of keys) if (map[k] !== false) { map[k] = false; changed = true; }
  if (!changed) return;
  try { localStorage.setItem(PAPERS_FOLD_KEY, JSON.stringify(map)); } catch {}
  renderStacks();
}
/* Everything owed in the margin behind a group — the memo's own marks plus its papers' — so folding
   a pile never hides a mark the human still owes an answer to. */
function groupPens(sheets, memoTurn) {
  let n = memoTurn == null ? 0 : markCountFor(`memo:${memoTurn}`);
  for (const s of sheets || []) n += markCountFor(s.id);
  return n;
}

/* ---------------- api ---------------- */
async function api(path, method = "GET", body, opt = {}) {
  // every desk-scoped call names its desk — the stream and the server never
  // guess which desk this tab means
  if (S.wsId) {
    const bare = path.split("?")[0];
    const global = /^\/api\/(boot|events)$/.test(bare) || bare === "/api/workspaces";
    if (!global) path += (path.includes("?") ? "&" : "?") + "ws=" + encodeURIComponent(S.wsId);
  }
  const opt2 = { method, headers: {}, signal: opt.signal };
  if (body !== undefined) {
    opt2.headers["content-type"] = "application/json";
    opt2.body = JSON.stringify(body);
  }
  const r = await dwFetch(path, opt2);
  if (!r.ok) {
    let msg = `${r.status}`;
    let body = null;
    try { body = await r.json(); } catch {}
    if (body?.error) msg = body.error;
    const e = new Error(msg);
    e.status = r.status;
    e.missingRoute = body?.error === "no such route"; // a frontend newer than the server
    throw e;
  }
  return r.status === 204 ? null : r.json();
}

/* ---------------- boot / state ----------------
   The paint contract, item 4 of the desk updates: a desk switch clears every view
   first, then one state fetch paints it — and that fetch tells its three failures
   apart instead of leaving the old desk on the screen in silence. */
let stateSeq = 0;
let switchAbort = null; // one controller per switch: a load for a desk we left is aborted, not painted
/* When the stream last showed this desk's turn settling (a reply finished, the assistant stepped
   back). A state fetch started before that moment describes a turn that was still running — the
   stream's settled paint is newer than anything the snapshot can say, so the fetch must not
   overwrite it with half-written ink and a caret that would blink forever. */
let turnSettledAt = 0;

async function loadState(id = S.wsId, ctrl = switchAbort) {
  const want = id;
  const seq = ++stateSeq;
  const fetchedAt = Date.now();
  let st;
  try {
    st = await api("/api/state", "GET", undefined, { signal: ctrl?.signal });
  } catch (e) {
    // (a) superseded by a newer switch — this result belongs to a desk we already left
    if (e.name === "AbortError" || seq !== stateSeq || S.wsId !== want) return null;
    // (b) the desk is gone (burned under this tab) — relocate to the server's survivor.
    // Never paint another desk's items from here: switchDesk clears first.
    if (e.status === 404 && !e.missingRoute) {
      await loadBoot().catch(() => {});
      if (S.wsId !== want) return null; // a newer switch took the tab over meanwhile
      await switchDesk(S.boot.activeId ?? null, { reason: "desk-gone", burned: want });
      return null;
    }
    // (c) any other failure — an honest empty desk with a Retry beats stale papers
    clearDeskViews();
    renderAll();
    toast(`couldn't load this desk — ${e.message}`, "error", {
      label: "retry",
      fn: () => { if (S.wsId === want) loadState(want, ctrl); },
    });
    return null;
  }
  // an in-flight fetch for another desk must never paint this one
  if (seq !== stateSeq || S.wsId !== want) return null;
  S.ws = st.workspace;
  S.items = st.items;
  S.shelf = st.shelf || [];
  S.archives = st.archives?.list || [];
  S.archiveHasWork = st.archives?.deskHasWork === true;
  S.picked.clear();
  S.plan = st.plan || { status: "", items: [] };
  S.hasMemos = Array.isArray(st.memos);
  S.ledgerSeen = "attention" in st;
  if (S.ledgerSeen) {
    if (st.attention) S.attention[want] = { ws: want, ...st.attention };
    else delete S.attention[want];
    updateBadge();
  }
  S.memos = st.memos || [];
  S.touched = st.touched || { folders: [] };
  S.markCounts = st.markCounts || { open: 0, orphaned: 0, bySheet: {} }; // a card's pen, and the tray's number
  S.viewerMarks = [];
  /* The pad's pencil box follows the desk's own setting until the human touches it — after that their
     click wins for this summoning, because a box that springs back is a box that lies about what is
     about to be sent. */
  S.markDoubtsDefault = st.markDoubts === true;
  if (!padDoubtsTouched) $("#padMarkDoubts").checked = S.markDoubtsDefault;
  S.reviewAssumptionsDefault = st.reviewAssumptions === true;
  if (!padReviewTouched) $("#padReviewAssumptions").checked = S.reviewAssumptionsDefault;
  S.agentState = st.agent.state || "off";
  if (want) S.deskStates[want] = S.agentState;
  /* The assumption review travels with the snapshot the way a question does, so a tab that reloads
     mid-review finds the modal waiting instead of a turn sitting silently held on the server. An answer
     given elsewhere closes it here rather than leaving a card that no longer answers anything. */
  const asx = st.assumptions || { open: null, reviews: [] };
  S.assumptions = { open: asx.open || null, reviews: asx.reviews || [] };
  if (asx.open) { if (!reviewShown() || reviewDraft?.id !== asx.open.id) openReview(asx.open); }
  else if (reviewShown()) closeReview(true);
  // replace, don't merge: questions from a desk this tab just left must not ride along
  S.questions.clear();
  for (const q of st.agent.questions || []) S.questions.set(q.id, q);
  /* The reply bubble is the assistant's last words, and it stays until a new turn takes it away. Only
     startTurn clears lastSay on the server, so an empty lastSay is the one honest reason to hide it —
     a desk switch or a reload paints the words back. A bubble the view already holds is left alone, so
     a repaint never re-opens one the human folded away, and a live turn's partial bubble belongs to
     the process still writing it. */
  const liveSay = (st.agent.live || []).filter((b) => b.k === "text").map((b) => b.text).join("");
  const wasStreaming = S.streaming;
  if (S.agentState !== "working") {
    S.streaming = false;
    if (!S.bubbleText && st.agent.lastSay) {
      S.bubbleText = st.agent.lastSay;
      S.bubbleCollapsed = false;
      showBubble(S.bubbleText, false);
    } else if (!st.agent.lastSay) {
      S.bubbleText = "";
      S.bubbleCollapsed = false;
      $("#bubble").classList.add("hidden");
      $("#bubble").innerHTML = ""; // hidden is not the same as empty: no stale answer left in the node
    }
  } else if (S.agentState === "working" && turnSettledAt <= fetchedAt) {
    /* Mid-turn rehydration: this tab was elsewhere (another desk, a reload, a resync) while the
       assistant was writing. What was already written arrives in the snapshot — the deltas from
       here on only add to it, so the bubble and the trace show the whole answer, not just the
       part written after the tab started looking. A prefix guard keeps a delta that raced this
       fetch: what this tab already holds is ahead of the snapshot, never behind it. And if the
       turn settled while the fetch was in flight, the stream's settled paint outranks this
       older snapshot entirely — adopting its wet ink would un-write the finished reply. */
    S.streaming = false;
    if (liveSay) {
      // a fold the human made stays folded: showBubble keeps collecting behind it either way
      if (!wasStreaming || !S.bubbleText.startsWith(liveSay)) S.bubbleText = liveSay;
      S.streaming = true;
      showBubble(S.bubbleText, true);
    } else if (st.agent.lastSay) {
      // an earlier message of this turn already said its piece; the ink on now is thinking or tools
      S.bubbleText = st.agent.lastSay;
      showBubble(S.bubbleText, false);
    } else {
      // the turn is young: nothing said yet, nothing to show — the next delta opens the bubble
      S.bubbleText = "";
      $("#bubble").classList.add("hidden");
      $("#bubble").innerHTML = "";
    }
  }
  resetTrace();
  // a chat belongs to the desk it was opened at: clear it, and refill it only if it is still open
  resetChatViews();
  if (chatVisible()) chatLoad();
  for (const t of st.trace) addTrace(t);
  if (S.agentState === "working" && turnSettledAt <= fetchedAt) {
    /* The wet ink, after the settled rows: each in-flight block re-opens its live row with the text
       it already carries, the caret only on blocks still open — from here the deltas land in the
       same rows (same k/i/g keys) and the drawer reads as if it had watched from the first word.
       The settled-at guard: a turn that finished while this fetch was in flight was already painted
       whole by the stream — the snapshot's half-written rows are older news than that. */
    for (const b of st.agent.live || []) {
      const kind = b.k === "think" ? "think" : "say";
      const rec = openLive(kind, b.i, b.g);
      if (b.text && !rec.text.startsWith(b.text)) {
        rec.text = b.text.length > LIVE_CAP ? b.text.slice(0, LIVE_CAP) : b.text;
        rec.node.nodeValue = rec.text;
      }
      if (b.ph === "end") { rec.caret.remove(); rec.row.classList.remove("live"); }
      if (rec.text && filterHas(kind)) wantTraceScroll();
      S.streamPhase = kind === "think" ? "think" : "say"; // the pill follows the newest block
    }
    S.activity = st.agent.activity || S.activity; // the pen line: what the desk was doing while away
  }
  restorePadDraft(); // the half-written note this desk was left with — a reload never discards it
  renderAll();
  // the papers paint first, always. What git thinks of a folder is asked after the desk is on
  // screen and never blocks a sheet landing on it — and a desk with no folder sheets asks nothing.
  scheduleGitProbe();
  // the team is desk furniture, not paper: the assignment and any runs in flight load alongside it
  loadTeamAssignment();
  loadTeamRuns();
  return st;
}

/* Refresh the desk list only. It no longer paints the desk space or relocates the tab:
   a tab whose desk is gone gets moved by switchDesk — the one authoritative switch. */
async function loadBoot() {
  S.boot = await api("/api/boot");
  S.trayCount = null; // a fresh boot is a fresher measurement than a tray opened earlier in the session
  /* The desk list carries what each desk is waiting on, so a tab that has just opened knows about
     the four desks it is not looking at without visiting them. Merged, never replaced: a live
     `attention` frame is newer than any list, so only a record at least as recent moves one. */
  let moved = false;
  for (const w of S.boot.workspaces || []) {
    if (!w.attention || !w.attention.need) continue;
    const cur = S.attention[w.id];
    if (cur && Number(cur.seq || 0) > Number(w.attention.seq || 0)) continue;
    S.attention[w.id] = { ws: w.id, ...w.attention };
    moved = true;
  }
  if (moved) updateBadge();
  syncTrayBadge(); // a desk this tab is not looking at can still have pens on it
  return { deskGone: !!S.wsId && !S.boot.workspaces.some((w) => w.id === S.wsId) };
}
// keep the address bar honest about the desk — clicked notifications look for
// a tab whose URL already names the desk they want
function syncDeskUrl() {
  try {
    const u = new URL(location.href);
    if (S.wsId) u.searchParams.set("ws", S.wsId); else u.searchParams.delete("ws");
    history.replaceState(null, "", u);
  } catch {}
}

/* ---------------- the desk this tab looks at ----------------
   Switching is local: wipe this tab's views, name the new desk, then paint it from
   its own state. The server-side "select" only moves the default for tabs that don't
   name a desk; it never moves this tab and never disturbs any seated assistant.
   The reset always runs — whoever calls it, and even when the id did not move — so a
   burned desk's content is un-showable, not merely usually-replaced. */
function clearDeskViews() {
  endClipboardWipe(false); // the wipe belongs to the desk it started on
  S.fresh.clear(); // and so does a paper still shaking for a desk this tab is leaving
  S.ws = null;
  S.items = [];
  S.shelf = [];
  S.archives = [];
  S.archiveHasWork = false;
  S.plan = { status: "", items: [] };
  S.memos = [];
  S.touched = { folders: [] };
  S.memoMarks = [];
  closeMarkPop();
  closeLib(); // the library was anchored to a box that is about to say another desk's draft
  closeReview(true); // another desk's review is not this desk's to answer
  S.assumptions = { open: null, reviews: [] };
  S.markCounts = { open: 0, orphaned: 0, bySheet: {} }; // one desk's margin must not ride onto another
  S.viewerMarks = [];
  closeMarkPop();
  S.git = {}; // a repo's state is not the desk's memory: yesterday's answer is not a fact today
  closeDiffPanel(); // and a panel left open on another desk's folder would be quoting its diff
  S.hasMemos = false;
  S.agentState = "off";
  S.activity = "";
  S.streamPhase = "";
  S.questions.clear();
  S.picked.clear();
  S.bubbleText = "";
  S.streaming = false;
  S.bubbleCollapsed = false;
  $("#bubble").classList.add("hidden");
  resetTrace();
  if (S.selecting) setTidy(false);
  settingsData = null; // the dialog edits this desk's override: nothing cached survives a desk switch
  if (!$("#settingsScrim").classList.contains("hidden")) openSettings(); // re-fill it for the new desk
}

async function switchDesk(id, { reason = "switch", burned = null } = {}) {
  if (burned) delete S.deskStates[burned];
  rememberPadDraft(true); // whatever was half-typed waits for this desk, wherever the tab goes next
  if (recActive) stopRec("the desk changed — the microphone stopped"); // pad or modal, whichever holds the mic
  else if (localActive) stopLocal(); // a whisper take belongs to the desk it started on
  if (switchAbort) switchAbort.abort(); // whatever is still loading belongs to the desk we're leaving
  switchAbort = new AbortController();
  S.wsId = id;
  if (id) sessionStorage.setItem("deskwork.desk", id);
  else sessionStorage.removeItem("deskwork.desk");
  syncDeskUrl();
  clearDeskViews();
  $("#padText").value = ""; // the outgoing draft is stashed; the box must never cross desks
  padDictBase = "";
  restorePadDraft(); // this desk's own half-written note comes back, never another desk's
  renderAll(); // the empty desk paints at once — the new desk's papers arrive with its state
  reportPresence(); // "this tab is looking at <id>" is what keeps that desk quiet
  return loadState(id, switchAbort);
}
// the one switch every caller uses — the old same-id shortcut is what left burned desks on screen
function useDesk(id) {
  return switchDesk(id, { reason: "menu" });
}

/* The server's {t:"workspaces"} event used to start a boot+state chain per event, and a
   delete fires two at once. A burst now coalesces into one refresh, and the refresh only
   moves the tab through switchDesk when the desk is actually gone. */
let bootRefresh = null;
function refreshWorkspaces() {
  if (bootRefresh) { bootRefresh.pending = true; return; }
  const job = { pending: false };
  bootRefresh = job;
  (async () => {
    do {
      job.pending = false;
      let gone = false;
      try { gone = (await loadBoot()).deskGone; } catch { /* a dead boot leaves the old list standing */ }
      if (gone) await switchDesk(S.boot.activeId ?? null, { reason: "desk-gone" }).catch(() => {});
      else {
        renderWs(); // chrome only — this desk is alive, its views stay untouched
        loadState().catch(() => {}); // loadState reports its own failures now
      }
    } while (job.pending);
    bootRefresh = null;
  })();
}

/* ---------------- render: top bar / pill ---------------- */
function renderAll() {
  renderWs();
  renderPill();
  renderStacks();
  syncShelfUI();
  syncArchiveUI();
  syncTrayBadge();
  renderPlan();
  renderQuestions();
  renderPad();
}

function renderWs() {
  const w = S.ws || S.boot.workspaces.find((x) => x.id === S.wsId);
  $("#wsName").textContent = w ? w.name : "no desk";
}

/* ---------------- the pen: the line beside the gears writes itself ----------------
   The assistant's state used to swap in as a whole sentence, which reads like a sign rather
   than like somebody working at the desk. Now the line is inked one character at a time with a
   pencil riding the last character. While a state is still live the pencil keeps working — it
   adds the dots of the ellipsis one at a time, so "Thinking" is visibly still being thought
   rather than being a caption. When the line is finished and the assistant is off the clock,
   the pencil lifts off the paper and goes away. Reduced motion: the sentence says itself at
   once and there is no pencil at all. */
const PEN_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true">' +
  '<path class="tip" d="M3.2 20.9l.9-3.6 3.6.9z"/>' +
  '<path class="body" d="M5.2 16.7l9.9-9.9 3.1 3.1-9.9 9.9-3.5.8z"/>' +
  '<path class="ferrule" d="M14.4 5.9l1.6-1.6a1.7 1.7 0 0 1 2.4 0l1.3 1.3a1.7 1.7 0 0 1 0 2.4l-1.6 1.6z"/>' +
  "</svg>";

const PEN = { base: "", shown: 0, live: false, dots: 0, raf: 0, last: 0, dotTimer: 0, node: null, pen: null };
const PEN_CPS = 46; // characters a second: fast to read, slow enough to look written
const PEN_DOT_MS = 620; // while a state is live, the pencil adds a dot this often
const reduceMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };

function penMk() {
  const line = $("#agentLine");
  if (PEN.node && line.contains(PEN.node)) return line;
  line.textContent = "";
  PEN.node = document.createTextNode("");
  PEN.pen = el("span", "pencil");
  PEN.pen.setAttribute("aria-hidden", "true");
  PEN.pen.innerHTML = PEN_SVG;
  line.append(PEN.node, PEN.pen);
  return line;
}

const penTarget = () => PEN.base + (PEN.live ? ".".repeat(PEN.dots) : "");

/* Called again and again — renderPill runs on every sort of event. The same sentence must
   never restart the writing, and a sentence that only grows ("Thinking" → "Thinking.") keeps
   its ink and carries on from where the pencil stands. */
function setAgentLine(text, { live = false } = {}) {
  const settled = reduceMotion.matches;
  text = String(text ?? "");
  if (live) text = settled ? `${text.replace(/[.…]+$/, "")}…` : text.replace(/[.…]+$/, ""); // the dots are the pencil's own work
  live = live && !settled; // no pencil, no dot cycle: the line simply says itself
  if (text === PEN.base && live === PEN.live) return;
  const written = penTarget().slice(0, Math.floor(PEN.shown)); // what the reader can see this moment
  PEN.base = text;
  PEN.live = live;
  // a sentence that merely grew keeps the ink on the page and carries on from where the pencil stands
  if (!penTarget().startsWith(written)) { PEN.shown = 0; PEN.dots = 0; }
  if (settled) PEN.shown = penTarget().length;
  penRun();
}

function penPaint() {
  const line = penMk();
  const target = penTarget();
  PEN.shown = Math.min(PEN.shown, target.length);
  PEN.node.nodeValue = target.slice(0, Math.floor(PEN.shown));
  const writing = PEN.live || PEN.shown < target.length;
  PEN.pen.classList.toggle("lifted", !writing); // full line, settled state: the pencil goes
  PEN.pen.classList.toggle("resting", writing && PEN.shown >= target.length);
  line.classList.toggle("writing", writing);
}

function penArm(ms) {
  penUnarm();
  PEN.dotTimer = setTimeout(() => {
    PEN.dotTimer = 0;
    PEN.dots = PEN.dots >= 3 ? 0 : PEN.dots + 1; // Thinking. → .. → … → a breath → again
    penRun();
  }, ms);
}

function penUnarm() {
  if (!PEN.dotTimer) return;
  clearTimeout(PEN.dotTimer);
  PEN.dotTimer = 0;
}

function penRun() {
  penUnarm();
  if (PEN.raf) return;
  if (PEN.shown >= penTarget().length) { penPaint(); penIdle(); return; }
  PEN.last = 0;
  PEN.raf = requestAnimationFrame(penStep);
}

function penStep(now) {
  PEN.raf = 0;
  const target = penTarget();
  const pending = target.length - PEN.shown;
  if (pending <= 0) { penPaint(); penIdle(); return; }
  const dt = PEN.last ? Math.min((now - PEN.last) / 1000, 0.2) : 0.016;
  PEN.last = now;
  // a short state is written at a readable pace; a long one catches up instead of droning
  const cps = Math.min(220, Math.max(PEN_CPS, pending * 5));
  PEN.shown = Math.min(target.length, PEN.shown + Math.max(1, cps * dt));
  penPaint();
  if (PEN.shown >= penTarget().length) penIdle();
  else PEN.raf = requestAnimationFrame(penStep);
}

/* Nothing left to write this moment: one timer, never a running loop. A live state gets its
   next dot soon; a finished sentence leaves the pencil lifted and the tab idle. */
function penIdle() {
  penUnarm();
  if (!PEN.live) return;
  penArm(PEN_DOT_MS);
}

if (reduceMotion.addEventListener)
  reduceMotion.addEventListener("change", () => { const was = PEN.base; PEN.base = "\u0000"; PEN.shown = 0; setAgentLine(was, { live: PEN.live }); });

function renderPill() {
  const pill = $("#agentPill");
  pill.className = "pill " + (S.agentState === "working" ? "working" : S.agentState === "idle" ? "idle" : "off");
  const unread = unreadMemos();
  if (S.agentState !== "working" && unread.length) {
    // work came back and nobody has read it yet — say so where the human already looks
    const n = unread.reduce((a, m) => a + (m.sheets?.length || 0), 0);
    pill.className = "pill idle done";
    $("#pillText").textContent = n ? `done — ${n} paper${n === 1 ? "" : "s"}` : "done — read the memo";
  } else {
    $("#pillText").textContent =
      S.agentState === "working" ? "at work…" : S.agentState === "idle" ? "ready" : "not at the desk";
  }
  const av = $("#avatar");
  av.className = S.agentState === "working" ? "working" : "offduty";
  if ([...S.questions.keys()].length) av.classList.add("asking");
  if (S.bubbleCollapsed) av.classList.add("folded");
  /* What the line beside the gears reads, right now. A tool call is not the only thing the
     assistant does: while it is reasoning or writing, the line says so instead of going on
     wearing the last tool call it finished. */
  let text, live = false;
  if (S.agentState === "off") text = "The assistant is off duty. Arrange the desk, then press summon.";
  else if (unread.length && S.agentState !== "working")
    text = `The assistant left ${unread.length === 1 ? "a memo" : unread.length + " memos"} on top of the pile.`;
  else if (S.agentState === "idle") text = S.activity || "Ready for the next word.";
  else {
    live = true;
    text = S.streamPhase === "think" ? "Thinking" : S.streamPhase === "say" ? "Writing the answer" : S.activity || "Working";
  }
  setAgentLine(text, { live });
}

/* The name a buried sheet wears on the edge that stays out of the pile — glyph, title and the
   same meta line the sheet carries, in one ellipsised strip. See .sheet .edge in app.css: the
   pile is bottom-up (newest sheet highest on the viewport), so what sticks out of a pile is a
   sheet's bottom edge, and that is where its name has to live. Decorative: the real title and
   meta are still in the sheet, only hidden while something lies on top of them. */
function edgeLabel(icon, title, meta) {
  const edge = el("div", "edge");
  edge.setAttribute("aria-hidden", "true");
  edge.append(el("span", "e-kind", icon));
  edge.append(String(title || ""));
  if (meta) edge.append(el("span", "e-meta", meta));
  return edge;
}

/* ---------------- render: desk stacks ---------------- */
function itemsByStack() {
  const g = {};
  for (const it of S.items) {
    const st = KIND_META[it.kind]?.stack || "files";
    (g[st] ||= []).push(it);
  }
  return g;
}

function metaLine(it) {
  if (it.kind === "folder") {
    const live = S.git[it.id];
    /* What changed leads, the path comes last: a sheet is ~210px wide and this line is ellipsised, so
       the order decides which half survives — and the path is the half the human already knows, while
       the branch is a click away in the peek. Below ~200px the branch is what gets cut, never the count. */
    if (live?.repo) {
      return live.counts?.files ? gitCountLine(live) : `${live.branch || "this repo"} · nothing changed since the last commit`;
    }
    const parts = [it.meta?.ref ? `linked · ${it.meta.ref}` : `${it.meta?.files ?? "…"} files · ${it.path}`];
    const t = (S.touched?.folders || []).find((f) => f.id === it.id);
    /* the turn's snapshot, for a folder git was never asked about: the memo's numbers are true, and
       they are also from when the turn ended, which is not now */
    if (t?.missing) parts.push("link broken since this turn");
    else if (t?.changedCount) {
      parts.push(`${t.changedCount} file${t.changedCount === 1 ? "" : "s"} changed${t.git ? ` · +${t.added} −${t.removed}` : ""}${t.untracked ? ` · ${t.untracked} new` : ""}${t.truncated ? " · …and more" : ""}`);
    }
    return parts.join(" · ");
  }
  if (it.kind === "voice") return it.meta?.speechSeconds ? `~${it.meta.speechSeconds}s of speech` : "voice note";
  const when = fmtSize(it.size) || new Date(it.addedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  // which turn filed this paper — the memo sheet above it in the pile says the same thing
  return it.turn ? `turn ${it.turn} · ${when}` : when;
}

/* ---------------- the desk: two columns, both filed as dossiers ----------------
   The desk is one surface with two sides, and both are now filed the same way. On the LEFT lie the sheets
   the human placed, in dossiers by what they ARE and nothing else — Folders, Specs, Notes, Files, Images,
   the kinds the desk itself handed them. On the RIGHT lie Waka's papers, in dossiers by the turn that
   produced them or by what they are, whichever way the human last asked. Both columns are cut from one
   set of furniture: one paper per dossier, the cover prints the index of what lies inside, and lifting the
   cover is what lays the pile out. Two consequences the human already accepted on the papers' side and
   gets here too: a folded dossier keeps no sheets on the desk at all, and what is owed in the margin
   (🖊) rides up onto the cover so folding never hides a debt.
   The welcome note still owns a desk nobody has touched; an empty left column keeps the dashed outline
   the bare desk always wore, because the desk still invites a drop. */
function renderStacks() {
  const host = $("#stacks");
  host.innerHTML = "";
  const groups = itemsByStack();
  // the welcome note only owns an untouched desk: papers the assistant left — memos included —
  // are work waiting to be read, not an empty desk
  const empty = S.items.length === 0 && !S.memos.length;
  if (empty && S.agentState === "off") {
    const g = el("div", "ghost-desk");
    g.innerHTML = `<h1>This desk is waiting for you.</h1>
      <ul>
        <li>drop files, images &amp; folders anywhere on the desk — a folder is linked where it lives</li>
        <li>or use the tabs — a spec, a note, your voice</li>
        <li>arrange in peace: nothing sends until <b>you</b> press the button</li>
      </ul>
      <p>when the desk looks the way work should look — <b>summon the assistant</b> <span class="down">↓</span></p>`;
    host.append(g);
    return;
  }
  host.append(deskColumn(groups));
  const papers = groups.agent || [];
  // a memo keeps its column on the desk even after every sheet it came with has been taken away — that
  // memo is the way back to them — and an assistant at the desk always has a column of their own
  if (papers.length || S.memos.length || S.agentState !== "off") host.append(agentColumn(papers));
}

/* A turn's end arrives as a burst — a sweep of papers, the memo, the marks, the state itself — and
   every event of it used to rebuild both columns from scratch, one whole desk per event: a desk
   holding a few hundred sheets locked the window for the length of the burst. The burst coalesces
   to one rebuild a frame; hooks that read the node the rebuild just built (the fresh-paper shake)
   ride inside the frame, after the paint. */
let stacksFrame = 0;
const stacksHooks = [];
function renderStacksSoon(hook) {
  if (hook) stacksHooks.push(hook);
  if (stacksFrame) return;
  stacksFrame = requestAnimationFrame(() => {
    stacksFrame = 0;
    renderStacks();
    for (const h of stacksHooks.splice(0)) h();
  });
}

/* A column's name-line: its label, how many papers lie in it, and the doors that belong to the column as
   a whole. The count says how many sheets are filed here, so `clear` has to mean every one of them. */
function stackSection(cls, label, count, { clear, clearTitle, fold, foldTitle, seg } = {}) {
  const sect = el("section", `stack ${cls}`);
  const h = el("h2", null, label);
  if (count) h.append(el("span", "n", `· ${count}`));
  if (seg) h.append(papersAxisToggle());
  if (fold) {
    const f = el("button", "fold", "fold");
    f.type = "button";
    f.title = foldTitle;
    f.setAttribute("aria-label", foldTitle);
    f.addEventListener("click", (e) => {
      e.stopPropagation();
      fold();
    });
    h.append(f);
  }
  if (clear) {
    const clr = el("button", "clear", "clear");
    clr.type = "button";
    clr.title = clearTitle;
    clr.setAttribute("aria-label", clearTitle);
    clr.addEventListener("click", (e) => {
      e.stopPropagation();
      clear();
    });
    h.append(clr);
  }
  sect.append(h);
  return sect;
}

/* LEFT — the human's side. One dossier per kind, each cover opening onto that kind's pile. */
function deskColumn(groups) {
  const own = deskGroups(groups);
  const n = own.reduce((a, g) => a + g.sheets.length, 0);
  const sect = stackSection("desk-col", "your papers", n, {
    clear: n ? () => shelfMany(own.flatMap((g) => g.sheets.map((s) => s.id))) : null,
    clearTitle: `take all ${n} of your papers off the desk — they go to the shelf, and the toast puts them back`,
    fold: own.length ? () => foldAll(own.map(foldKeyOf)) : null,
    foldTitle: `fold all ${own.length} dossier${own.length === 1 ? "" : "s"} in this column`,
  });
  if (!own.length) {
    sect.classList.add("empty-hint");
    sect.append(el("div", "pile"));
    return sect;
  }
  sect.append(
    dossierGroups(own, {
      hostClass: "dgroups",
      wrapClass: "dgroup",
      stack: "desk",
      coverFor: (g, fold, pens) =>
        groupSheet(g, fold, pens, {
          human: true,
          clear: () => clearStack(g.stack),
          clearTitle: `take these ${g.sheets.length} sheet${g.sheets.length === 1 ? "" : "s"} off the desk — they go to the shelf`,
        }),
      sheetsFor: (g) => g.sheets.map(sheetCard),
    })
  );
  return sect;
}

/* RIGHT — Waka's side, filed either by turn or by kind, whichever the human last picked. The axis
   is read once, here, so the column's own doors (fold all, clear) can name the dossiers they act on
   before the host is built. */
function agentColumn(items) {
  const count = items.length + S.memos.length;
  const axis = papersAxis();
  const groups = axis === "type" ? papersByType(items) : papersByTurn(items);
  const sect = stackSection("agent-col", KIND_META.artifact.label, count, {
    seg: !!count,
    clear: count ? () => clearStack("agent") : null,
    clearTitle: S.memos.length
      ? `take this column's ${items.length} sheet${items.length === 1 ? "" : "s"} and ${S.memos.length} turn memo${S.memos.length === 1 ? "" : "s"} off the desk — they go to the shelf`
      : "take every sheet in this stack off the desk — they go to the shelf",
    fold: groups.length ? () => foldAll(groups.map(foldKeyOf)) : null,
    foldTitle: `fold all ${groups.length} dossier${groups.length === 1 ? "" : "s"} in this column`,
  });
  if (groups.length) sect.append(agentStack(groups, axis));
  return sect;
}

/* ---------------- the hand-over: memos, and the papers under them ----------------
   A finished turn leaves a memo on the desk and stamps the sheets it produced with its turn
   number, so coming back is one more paper to read instead of an archaeology dig. A memo is a
   sheet like every other sheet — same stock, same size, same pile — and its detail shows up
   when you open it, nowhere else. A desk that has never produced a memo renders exactly the
   pile it always did. */

const MEMO_ICON = KIND_META.memo.icon;

function unreadMemos() {
  return S.memos.filter((m) => m.unread);
}

function fmtDur(ms) {
  if (!ms || ms < 0) return "";
  const min = Math.round(ms / 60000);
  return min < 1 ? "under a minute at the desk" : `${min} min at the desk`;
}

function memoStamp(m) {
  const dur = fmtDur((m.endedAt || 0) - (m.startedAt || 0));
  return `turn ${m.turn} · ${fmtTime(m.endedAt || Date.now())}${dur ? ` · ${dur}` : ""}`;
}

/* ---------------- dossiers: the one filing both sides of the desk use ----------------
   Twelve finished turns used to be twelve sheets in one landslide; a desk of twenty own sheets was the
   same landslide wearing a different hat. Both are now ONE PAPER PER DOSSIER — the turn's memo, or a case
   file naming the kind — and lifting that paper is what opens the pile behind it. Same stock, same cascade,
   same edge label every other sheet wears; a folded dossier costs one strip of desk, and nothing owed
   disappears with it: the 🖊 count rolls up onto the cover.
   The two columns differ in exactly two things: what stands as the cover (a turn's is its own memo when it
   has one; the human's is always a plain case file, cut from their paper, never the assistant's) and which
   pile the cover opens onto. The filing rules are shared on purpose: the human's own fold always wins, and
   with no fold of theirs ONE dossier lies open — groups[0], the topmost of the filing — and every other
   dossier stays shut until they ask for it. */
function dossierGroups(groups, { hostClass, wrapClass, stack, axis, coverFor, sheetsFor }) {
  const host = el("div", hostClass);
  host.dataset.stack = stack; // the column's own container: the same marker every pile carries
  if (axis) host.dataset.axis = axis;
  groups.forEach((g, i) => {
    g.idx = i;
    g.open = groupOpen(foldKeyOf(g), i === 0);
    g.freshKey = (g.sheets || []).map((s) => s.id).find(isFresh) || (g.memo && isFresh(`memo-${g.memo.turn}`) ? `memo-${g.memo.turn}` : null);
    // two folded papers lie on one another; an open one stands on its own, so its neighbour keeps its
    // whole face rather than losing its top 44px under a page of papers
    g.tuck = !g.open && (i === 0 ? false : groups[i - 1].open === false);
  });
  // groups[0] lies highest on the desk; column-reverse reads the DOM the other way up
  for (const g of groups.slice().reverse()) {
    const wrap = el("div", `${wrapClass}${g.open ? " open" : " folded"}${g.tuck ? " tuck" : ""}`);
    wrap.dataset.group = g.key; // the group and its cover answer to the same name: .pgroup[data-group] / .sheet[data-group]
    wrap.style.setProperty("--i", g.idx); // age trails right, the way every pile ages on this desk
    const fold = () => setGroupOpen(foldKeyOf(g), !g.open);
    // the 🖊 exists so folding never hides what is owed: while the pile lies open its own sheets wear
    // their own pens, and the cover saying it a second time would be the desk counting a mark twice
    const pens = g.open ? 0 : g.pens;
    const cover = coverFor(g, fold, pens);
    /* A paper that landed this second still announces itself when its dossier is shut: the cover
       shakes in its place (freshNode finds it through data-fresh-for), because a folded pile that
       arrives silently is work the human never sees land. */
    if (!g.open && g.freshKey) {
      cover.dataset.freshFor = g.freshKey;
      cover.classList.add("fresh");
    }
    wrap.append(cover);
    if (g.open) {
      // oldest first in the DOM, so the newest sheet ends up lying on top, right under the cover
      const nodes = sheetsFor(g);
      if (nodes.length) wrap.append(paperPile(nodes, g.stack || stack));
    }
    host.append(wrap);
  }
  return host;
}

/* Which paper in the browser's own memory says whether this dossier lies open. The assistant's groups
   are filed under their own name (turn:3, type:image, memos) and keep the key they have always kept; a
   dossier of the human's sheets is remembered PER DESK, because "keep the pictures shut" is a thought
   about this desk's pile and not about every desk on the machine. */
const foldKeyOf = (g) => g.foldKey || g.key;

/* The human's filing: one dossier per kind, in desk order, empty kinds not filed at all. The cover prints
   the same index of enclosures the assistant's dossiers print, read off the sheets the desk already named
   — nothing is invented here, and nothing is written to the manifest. */
function deskGroups(byStack) {
  const out = [];
  for (const stack of DESK_STACKS) {
    const sheets = byStack[stack];
    if (!sheets || !sheets.length) continue;
    const km = stackMeta(stack);
    out.push({
      key: `kind:${stack}`,
      foldKey: `${S.wsId || "desk"}|kind:${stack}`,
      stack,
      sheets,
      icon: km.icon,
      title: km.label,
      ref: `dossier · ${dsCase(sheets.length)} · ${km.label.toLowerCase()}`,
      tab: km.label,
      rows: dsRows(sheets),
      meta: groupMeta(sheets),
      pens: groupPens(sheets, null),
    });
  }
  return out;
}

/* Waka's dossiers, filed along the axis the column already read. */
function agentStack(groups, axis) {
  return dossierGroups(groups, {
    hostClass: "pgroups",
    wrapClass: "pgroup",
    stack: "agent",
    axis,
    coverFor: (g, fold, pens) =>
      g.memo
        ? memoSheet(g.memo, { key: g.key, open: g.open, pens, sheets: g.sheets, fold, ref: g.ref, tab: g.tab, rows: g.rows })
        : groupSheet(g, fold, pens),
    sheetsFor: (g) => (g.memoList || g.sheets || []).map(g.memoList ? (m) => memoSheet(m) : sheetCard),
  });
}

/* The papers inside one group, as a pile: newest last in the DOM = newest on top, cascade trailing right.
   The pile names its own stack (`notes`, `images`, `agent`) because that is what the desk measures, and
   what reorder answers to. */
function paperPile(nodes, stack = "agent") {
  const pile = el("div", "pile");
  pile.dataset.stack = stack;
  nodes.forEach((n, i) => {
    n.style.setProperty("--i", nodes.length - 1 - i);
    pile.append(n);
  });
  return pile;
}

/* A group with no memo of its own needs a cover of its own: same paper, same size, one line of
   numbers, and a chevron that says lifting it is what the click does. */
/* ---------------- the dossier: what a group cover wears ----------------
   A shut pile is not a placeholder sheet — it is a CASE FILE, and a case file has a known job: it
   tells you what is inside without anyone opening it. So a cover wears the folder's own furniture:
   a tab with the group's name, a printed case reference (which turn, or which kind), punched holes
   down the left strip, a string tie whose taut/swung state is what says the file is shut, and an
   INDEX of the enclosures — the papers filed inside, newest first, the way they lie in the pile.
   None of this is new structure: .title/.meta/.edge/.chev/.pens/.op/.rm are the same nodes in the
   same places, so folding, the tucked spine label and the 🖊 roll-up are the machinery they always
   were. The tab, the tie and the index are `aria-hidden` — a cover is role=button, and a button named
   by six lines of filenames is worse than no index at all; the ear gets one sentence instead, set
   below. The case line is real text, because it is the cover's own caption.
   Three index lines is the cap — enough to see what a file holds, few enough that a shut group stays
   the single strip of desk that made folding worth doing. Open the file and the index goes away: the
   papers themselves are lying there, and a desk that repeats itself is a desk that gets ignored. */
const DS_INDEX_MAX = 3;
const dsCase = (n) => `№ ${String(n).padStart(2, "0")}`; // "№ 03" — the number a case file is filed under
const dsName = (it) => String(it?.title || it?.path || "").split("/").pop() || "(untitled)";
/* Top sheet first. A `.pile` is oldest-first in the DOM and column-reverse on the desk, so the order
   the eye meets the papers in is the array read backwards. */
const dsRows = (sheets) => (sheets || []).slice().reverse().map(dsName);

function dossierHead(icon, ref) {
  const head = el("div", "ds-head");
  head.append(el("div", "glyph", icon));
  head.append(el("div", "ds-ref", ref || ""));
  return head;
}

function dossierTrim(card, { icon, tab, name, rows = [] }) {
  const t = el("div", "ds-tab");
  t.setAttribute("aria-hidden", "true");
  t.append(el("span", "ds-ic", icon), el("span", "ds-tab-tx", tab || ""));
  card.append(t);
  const tie = el("div", "ds-tie");
  tie.setAttribute("aria-hidden", "true");
  tie.append(el("i", "ds-washer"), el("i", "ds-washer"), el("i", "ds-str"));
  card.append(tie);
  if (!rows.length) return;
  const ix = el("div", "ds-index");
  ix.setAttribute("aria-hidden", "true");
  ix.append(el("div", "ds-index-h", "enclosures"));
  rows.slice(0, DS_INDEX_MAX).forEach((r, i) => {
    ix.append(el("div", "ds-row", el("span", "ds-no", String(i + 1).padStart(2, "0")), el("span", "ds-name", r)));
  });
  if (rows.length > DS_INDEX_MAX) ix.append(el("div", "ds-more", `+${rows.length - DS_INDEX_MAX} more in this file`));
  card.append(ix);
  /* The printed index stays aria-hidden — a cover is role=button, and a button whose name is six lines
     of filenames is worse than no index at all. What the ear gets instead is this one sentence, which is
     the same fact the eye reads off the folder. */
  card.setAttribute("aria-label", `${name || tab || "this file"} — ${rows.slice(0, DS_INDEX_MAX).join(", ")}`
    + (rows.length > DS_INDEX_MAX ? `, and ${rows.length - DS_INDEX_MAX} more` : ""));
}

function groupSheet(g, fold, pens = 0, opts = {}) {
  const card = el("article", `sheet${opts.human ? "" : " agent"} group${g.open ? " open" : " folded"}`);
  card.dataset.group = g.key;
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-expanded", g.open ? "true" : "false");
  card.style.setProperty("--r", dossierRot(g.key) + "deg");
  card.append(dossierHead(g.icon, g.ref));
  card.append(el("div", "title", g.title));
  card.append(el("div", "meta", g.meta));
  card.append(edgeLabel(g.icon, g.title, g.meta));
  if (pens) {
    const p = el("div", "pens", `🖊 ${pens}`);
    p.title = `${pens} open mark${pens === 1 ? "" : "s"} in the margin of the papers folded under this one`;
    card.append(p);
    card.classList.add("marked");
  }
  card.append(el("div", "chev", g.open ? "▾ fold" : "▸ open"));
  card.title = g.open ? "these papers are open — click to fold them back up" : `${g.meta} — click to open`;
  if (opts.clear) {
    /* The one door the human's side has and the papers' side never needed: the per-stack CLEAR the old
       stack headers carried, moved onto the file it clears. Same promise as ever — nothing is destroyed,
       the sheets go to the shelf and the toast puts them back. */
    const clr = el("button", "ds-clear", "clear");
    clr.type = "button";
    clr.title = opts.clearTitle || "take every sheet in this file off the desk — they go to the shelf";
    clr.setAttribute("aria-label", `${g.title}: take these ${g.sheets.length} sheets off the desk to the shelf`);
    clr.addEventListener("click", (e) => {
      e.stopPropagation();
      opts.clear();
    });
    card.append(clr);
  }
  dossierTrim(card, { icon: g.icon, tab: g.tab || g.title, rows: g.rows });
  const lift = (e) => { e?.stopPropagation(); fold(); };
  card.addEventListener("click", lift);
  card.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    lift();
  });
  return card;
}

/* Group by the turn that produced the paper — the desk's own order, newest turn highest on the desk,
   each turn's memo standing as the cover of its own pile (it already carries the headline, the UNREAD
   stamp and the way to read the memo). Turn 0 is paper filed before memos existed. */
function papersByTurn(items) {
  const byTurn = new Map();
  for (const it of items) {
    const k = it.turn || 0;
    if (!byTurn.has(k)) byTurn.set(k, []);
    byTurn.get(k).push(it);
  }
  const memos = new Map(S.memos.map((m) => [m.turn, m]));
  const turns = [...new Set([...byTurn.keys(), ...memos.keys()])].sort((a, b) => b - a);
  return turns.map((turn) => {
    const sheets = byTurn.get(turn) || [];
    const memo = memos.get(turn) || null;
    return {
      key: `turn:${turn}`,
      memo,
      sheets,
      // a turn WITH a memo wears the memo sheet as its cover, so this glyph is only ever seen on a
      // turn that has no memo yet — mid-turn, or paper from before memos existed — where 📋 would lie
      icon: KIND_META.artifact.icon,
      title: turn ? `turn ${turn}` : "papers with no memo",
      // the dossier's own two lines: the case reference printed over the title, and the index of what
      // the file holds. A turn that never left a memo is an unfiled case, and the desk says so plainly.
      ref: turn
        ? `dossier · ${dsCase(turn)}${memo ? ` · ${fmtTime(memo.endedAt || memo.startedAt || Date.now())}` : " · no memo"}`
        : "dossier · № — · unfiled",
      tab: turn ? `turn ${turn}` : "unfiled",
      rows: dsRows(sheets),
      meta: groupMeta(sheets),
      pens: groupPens(sheets, memo ? turn : null),
    };
  });
}

/* Group by what the paper IS. The memos are paper but not files, so they keep their own cover at the
   top of the desk rather than being filed under "Reports"; inside it they behave exactly as they
   always did — clicking a memo there means reading it. */
function papersByType(items) {
  const buckets = new Map();
  for (const it of items) {
    const t = paperTypeOf(it);
    if (!buckets.has(t.key)) buckets.set(t.key, []);
    buckets.get(t.key).push(it);
  }
  const out = [];
  if (S.memos.length) {
    out.push({
      key: "memos",
      memoList: S.memos.slice().sort((a, b) => a.turn - b.turn),
      sheets: [],
      icon: MEMO_ICON,
      title: S.memos.length === 1 ? "one turn memo" : `${S.memos.length} turn memos`,
      ref: `dossier · ${dsCase(S.memos.length)} · memos`,
      tab: "memos",
      rows: dsRows(S.memos.map((m) => ({ title: m.headline || `turn ${m.turn} memo` }))),
      meta: "what each turn ended saying",
      pens: S.memos.reduce((n, m) => n + markCountFor(`memo:${m.turn}`), 0),
    });
  }
  for (const t of PAPER_TYPES) {
    const sheets = buckets.get(t.key);
    if (!sheets || !sheets.length) continue;
    out.push({
      key: `type:${t.key}`,
      sheets,
      icon: t.icon,
      title: t.label,
      ref: `dossier · ${dsCase(sheets.length)} · ${t.label}`,
      tab: t.label,
      rows: dsRows(sheets),
      meta: groupMeta(sheets),
      pens: groupPens(sheets, null),
    });
  }
  return out;
}

/* One line for a cover: how many papers, and whether any of them is still shaking. */
function groupMeta(sheets) {
  const n = sheets.length;
  const fresh = sheets.filter((s) => isFresh(s.id)).length;
  const bytes = sheets.reduce((a, s) => a + (s.size || 0), 0);
  return [`${n} paper${n === 1 ? "" : "s"}`, fresh ? `${fresh} just left` : "", bytes ? fmtSize(bytes) : ""]
    .filter(Boolean)
    .join(" · ");
}

/* The two-door switch in the stack's own name-line: which way the papers are filed. */
function papersAxisToggle() {
  const seg = el("div", "seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", `how ${ASSISTANT_NAME}'s papers are grouped`);
  const now = papersAxis();
  for (const [mode, label, tip] of [
    ["turn", "by turn", "one paper per turn, its memo lying over the pages it produced"],
    ["type", "by type", "one paper per kind: reports, images, documents, data, code"],
  ]) {
    const b = el("button", "segb" + (now === mode ? " on" : ""), label);
    b.type = "button";
    b.title = tip;
    b.setAttribute("aria-pressed", now === mode ? "true" : "false");
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (papersAxis() !== mode) setPapersAxis(mode);
    });
    seg.append(b);
  }
  return seg;
}

/* The memo on the desk is one sheet: glyph, headline, one line of numbers, an UNREAD stamp
   while nobody has seen it. The rest of it lives behind the sheet — see openMemo(). */
/* `cover` (grouping by turn) makes the memo the face of its own pile: clicking the paper opens or
   folds the papers under it instead of reading the memo, so reading moves to a door of its own — the
   ☰ beside the ✕. With no cover (grouping by type) the memo is an ordinary sheet again: click = read. */
function memoSheet(m, cover = null) {
  const { all, live, shelved } = memoSheets(m);
  const card = el("article", "sheet agent memo" + (m.unread ? " unread" : ""));
  card.id = `memo-${m.turn}`;
  card.dataset.memo = String(m.turn);
  card.tabIndex = 0;
  if (isFresh(`memo-${m.turn}`)) card.classList.add("fresh"); // the memo is a new paper too
  card.style.setProperty("--r", (cover ? dossierRot(cover.key || `memo-${m.turn}`) : hashRot(`memo-${m.turn}`)) + "deg");
  // a memo lying in a pile is an ordinary sheet; a memo standing over its turn's papers is a dossier
  card.append(cover ? dossierHead(MEMO_ICON, cover.ref) : el("div", "glyph", MEMO_ICON));
  card.append(el("div", "title", m.headline || "the turn ended"));
  const bits = [`turn ${m.turn}`, fmtTime(m.endedAt || Date.now())];
  if (live.length) bits.push(`${live.length} sheet${live.length === 1 ? "" : "s"}`);
  else if (shelved.length) bits.push(`${shelved.length} put away`);
  else if (all.length) bits.push("nothing left here");
  card.append(el("div", "meta", bits.join(" · ")));
  card.append(edgeLabel(MEMO_ICON, m.headline || "the turn ended", bits.join(" · ")));
  if (m.unread) card.append(el("div", "stamp", "● unread"));
  const pens = cover ? cover.pens : markCountFor(`memo:${m.turn}`);
  if (pens) {
    const p = el("div", "pens", `🖊 ${pens}`);
    p.title = cover
      ? `${pens} open mark${pens === 1 ? "" : "s"} on this memo and the papers folded under it — usually a question the memo asked that nobody answered`
      : `${pens} open mark${pens === 1 ? "" : "s"} on this memo — usually a question it asked that nobody answered`;
    card.append(p);
    card.classList.add("marked");
  }
  // the same ✕ every other sheet carries: this sheet is the memo, not its papers
  const rm = el("button", "rm", "✕");
  rm.title = "take the memo off the desk — it waits on the shelf";
  rm.setAttribute("aria-label", `take the turn ${m.turn} memo off the desk`);
  rm.addEventListener("click", (e) => {
    e.stopPropagation();
    shelveAway(m.turn, false);
  });
  card.append(rm);
  if (!cover) {
    card.title = "the assistant's memo for this turn — open it for the details";
    card.addEventListener("click", () => openMemo(m.turn, trailFromNode(card))); // memos are not pickable in tidy mode — clicking one means reading it
    // the memo is the one paper on the desk the assistant expects you to read — keys work too
    card.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      openMemo(m.turn, trailFromNode(card));
    });
    return card;
  }
  // the cover of a folded turn: clicking it lifts the pile; the ☰ is what reads the memo
  card.classList.add("group", cover.open ? "open" : "folded");
  card.dataset.group = `turn:${m.turn}`;
  card.setAttribute("role", "button");
  card.setAttribute("aria-expanded", cover.open ? "true" : "false");
  const rd = el("button", "op", "☰");
  rd.title = "read the memo — what this turn left, touched, assumed, and what it still owes";
  rd.setAttribute("aria-label", `read the turn ${m.turn} memo`);
  rd.addEventListener("click", (e) => {
    e.stopPropagation();
    openMemo(m.turn, trailFromNode(card));
  });
  card.append(rd);
  card.append(el("div", "chev", cover.open ? "▾ fold" : "▸ open"));
  dossierTrim(card, { icon: MEMO_ICON, tab: cover.tab || `turn ${m.turn}`, name: `turn ${m.turn} memo`, rows: cover.rows });
  const n = (cover.sheets || []).length;
  card.title = cover.open
    ? "this turn's papers are open — click to fold them back up"
    : n
      ? `${n} paper${n === 1 ? "" : "s"} from this turn — click to open them, ☰ to read the memo`
      : "this turn left no papers on the desk — ☰ reads the memo anyway";
  const lift = (e) => {
    e?.stopPropagation();
    cover.fold();
  };
  card.addEventListener("click", lift);
  card.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    lift();
  });
  return card;
}

/* Which of a memo's sheets are actually on the desk right now. A turn's papers can leave
   one by one — the shelf, the undo toast, another tab — and a memo that goes on counting
   sheets that are already away is worse than no memo: it points at nothing, and its one
   button quietly does nothing. */
function memoSheets(m) {
  const all = m.sheets || [];
  const filed = new Set(all.map((s) => s.id));
  // top-first: the last sheet in a pile is the one lying on top, so read the desk order backwards
  const live = S.items.filter((x) => filed.has(x.id)).reverse();
  const shelved = all.filter((s) => !S.items.some((x) => x.id === s.id) && S.shelf.some((x) => x.id === s.id));
  return { all, live, shelved };
}

function memoAwayBtn(m, live) {
  const b = el("button", "maway ghost");
  b.type = "button";
  b.textContent = live.length ? "put this turn away" : "put the memo away";
  b.title = live.length
    ? `take this turn's ${live.length} sheet${live.length === 1 ? "" : "s"} and its memo off the desk — they wait on the shelf, and the toast puts them back`
    : "take this turn's memo off the desk — it waits on the shelf, and the toast puts it back";
  b.addEventListener("click", () => shelveAway(m.turn, live.length > 0));
  return b;
}

/* If this turn's sheets are all sitting on the shelf, offer the way back — the shelf is a
   waiting room, not a graveyard. */
function memoBackBtn(m, live, shelved) {
  if (!shelved.length) return null;
  const b = el("button", "mback ghost");
  b.type = "button";
  b.textContent = shelved.length === 1 ? "put it back" : `put ${shelved.length} back`;
  b.title = "bring this turn's sheets back onto the desk";
  b.addEventListener("click", () => {
    readMemo(m.turn);
    restoreMany(shelved.map((s) => s.id));
  });
  return b;
}

/* Opening the turn paper is where the detail lives: what it left, what it touched in your own
   folders, what it assumed, what it asked, what is still open — and the ways to put the whole
   turn away. Opening the memo is also what counts as having read it. */
function openMemo(turn, trail = null) {
  const m = S.memos.find((x) => x.turn === turn);
  if (!m) return;
  const wasRead = !m.unread;
  readMemo(turn); // the dot is the assistant's word for "the human has seen this"
  const { all, live, shelved } = memoSheets(m);
  /* The file this memo heads: itself, then the sheets it left on the desk. The link rows inside the
     memo open into THAT run, so stepping on from a paper the memo named keeps walking the same pile.
     No closeScrim before these opens: the same modal is being refilled, and hiding it between two
     papers is a flicker that reads "something dangerous happened" when it means "here is the next page". */
  const mTrail = trailForMemo(m, live);
  const trailFor = (id) => (viewerTrail?.entries?.some((e) => sameEntry(e, { kind: "item", id })) ? viewerTrail : mTrail);
  // a memo is paper, so it takes marks too — and the mark that matters is the one beside a question
  // the assistant asked that nobody ever answered
  fetchMarks(`memo:${turn}`).then((marks) => {
    S.memoMarks = marks;
    if ($("#viewerBody").dataset.memo === String(turn)) renderMemoMarksInto(m);
  });
  S.memoMarks = [];

  $("#viewerTitle").textContent = `${MEMO_ICON} memo — turn ${m.turn}`;
  const body = $("#viewerBody");
  body.innerHTML = "";
  body.classList.remove("has-margin"); // a memo is a plain paper — it must not inherit the marginalia two-column pane of the sheet the viewer showed last
  body.dataset.id = "";
  body.dataset.memo = String(m.turn);

  const wrap = el("div", "memo-view");
  wrap.append(el("div", "path memo-stamp", memoStamp(m).toUpperCase() + (wasRead ? " · read" : "")));
  wrap.append(el("div", "mhead", m.headline || "the turn ended"));

  const section = (label) => {
    const s = el("div", "msec");
    s.append(el("b", null, label));
    wrap.append(s);
    return s;
  };
  const linkRow = (icon, title, meta, tip, onClick) => {
    const r = el("button", "mrow");
    r.type = "button";
    r.append(el("span", "mr-t", `${icon} ${title}`));
    if (meta) r.append(el("span", "mr-m", meta));
    if (tip) r.title = tip;
    r.addEventListener("click", onClick);
    return r;
  };

  if (all.length) {
    const sec = section("left on the desk");
    if (!live.length) {
      sec.append(el("span", "mtext", shelved.length ? `all ${all.length} on the shelf — put them back if you want them again` : "none of these sheets are on the desk any more"));
    } else {
      for (const s of live) {
        sec.append(
          linkRow(KIND_META.artifact.icon, s.title, `${(s.path || "").split("/")[0]}/ · ${fmtSize(s.size) || "?"}`, s.path, () => {
            openViewer(s.id, trailFor(s.id));
          }),
        );
      }
    }
  }

  if (m.files?.length) {
    const sec = section("touched your files");
    for (const f of m.files) {
      sec.append(
        linkRow(
          "🗂",
          `${f.folder}/ (linked)`,
          `${f.git ? "git · " : ""}${f.changedCount} file${f.changedCount === 1 ? "" : "s"}${f.git ? ` +${f.added} −${f.removed}` : ""}${f.untracked ? ` · ${f.untracked} new` : ""}${f.truncated ? " · …and more" : ""}`,
          f.ref + (f.changed?.length ? `\n${f.changed.join("\n")}${f.changedCount > f.changed.length ? `\n…and ${f.changedCount - f.changed.length} more` : ""}` : ""),
          async () => {
            if (!f.id) return;
            closeScrim("#viewerScrim");
            try {
              await api(`/api/items/${f.id}/open`, "POST");
            } catch (e) {
              toast(`couldn't open “${f.folder}”: ${e.message}`, "error");
            }
          },
        ),
      );
    }
  }

  if (m.review?.rounds) {
    /* The assumption review, counted from the desk's record rather than from the reply: how many
       sentences were put in front of the human, how many they corrected, and how many they sent without
       a verdict at all. A corrected one keeps the human's note beside it — that note was an instruction,
       and the memo is where it can be read again without opening a modal that no longer exists. */
    const rev = m.review;
    const bits = [];
    if (rev.corrected) bits.push(`${rev.corrected} corrected`);
    if (rev.unchecked) bits.push(`${rev.unchecked} left unchecked`);
    const sec = section(`you checked ${plural(rev.checked, "assumption")}${bits.length ? ` — ${bits.join(", ")}` : " — all confirmed"}`);
    const list = el("div", "mlist");
    for (const a of rev.assumptions || []) {
      const row = el("div", "mtext qrow");
      const mark = a.verdict === "wrong" ? ["rbad", "✗"] : a.verdict === "right" ? ["rok", "✓"] : ["rnone", "·"];
      row.append(el("span", mark[0], mark[1]));
      row.append(el("span", null, a.note ? `${a.assumption} → ${a.note}` : a.assumption));
      list.append(row);
    }
    const rest = rev.checked - (rev.assumptions || []).length;
    if (rest > 0) list.append(el("div", "mtext rnone", `…and ${plural(rest, "assumption")} more in the review record`));
    sec.append(list);
  }

  if (m.assumptions?.length) {
    const sec = section("it assumed");
    const list = el("div", "mlist");
    for (const a of m.assumptions) list.append(el("div", "mtext", a));
    sec.append(list);
  }

  if (m.questions?.length) {
    const sec = section("it asked");
    const list = el("div", "mlist");
    m.questions.forEach((q, i) => {
      const row = el("div", "mtext qrow");
      row.append(el("span", null, `${q.asked}${q.answered ? ` → ${q.answered}` : " — still waiting"}`));
      if (!q.answered) {
        const b = el("button", "mmark", "🖊 mark it");
        b.type = "button";
        b.title = "write in the margin beside this question — an answer the assistant can pick up at the next summoning";
        b.addEventListener("click", () => popFieldMark(m, { field: "questions", index: i }, q.asked));
        row.append(b);
      }
      list.append(row);
    });
    sec.append(list);
  }

  if (m.openItems?.length) {
    const sec = section("still open");
    for (const item of m.openItems) {
      sec.append(
        linkRow("▸", item, "", "show it on the clipboard", () => {
          closeScrim("#viewerScrim");
          showPlanItem(item);
        }),
      );
    }
  }

  /* What the turn did with the margin, measured at its end: which of the human's own sentences it
     worked, which it left, whether a `keep` survived the rewrite. `left` is the column that matters —
     it is computed from the marks file, not from what the assistant said it did. */
  if (m.marks && (m.marks.worked || m.marks.left || m.marks.doubtsRequested || m.marks.moved || m.marks.answersAwaiting || m.marks.answersRead)) {
    const k = m.marks;
    const sec = section("the margin");
    const list = el("div", "mlist");
    if (k.worked) list.append(el("div", "mtext", `worked ${k.worked} mark${k.worked === 1 ? "" : "s"}${k.answered ? `, answered ${k.answered}` : ""}${k.declined ? `, declined ${k.declined} with a reason` : ""}`));
    if (k.left) {
      list.append(el("div", "mtext mkleft", `left ${k.left} mark${k.left === 1 ? "" : "s"} open`));
      for (const one of k.leftMarks || []) list.append(el("div", "mtext msub", `· ${one}`));
    }
    /* The column that used to be missing. A mark you settled is CLOSED, so it was neither "worked" (it did not
       close it) nor "left open" (it was not open): an assistant could walk past every answer in the margin and
       this memo would have said nothing about it. Both numbers are counted from the margin file, not its prose. */
    if (k.answersRead)
      list.append(el("div", "mtext mkgood", `built on ${k.answersRead} answer${k.answersRead === 1 ? "" : "s"} of yours and closed the mark${k.answersRead === 1 ? "" : "s"}`));
    if (k.answersAwaiting) {
      list.append(el("div", "mtext mkleft", `never acknowledged ${k.answersAwaiting} answer${k.answersAwaiting === 1 ? "" : "s"} you wrote in the margin`));
      for (const one of k.answersAwaitingLines || []) list.append(el("div", "mtext msub", `· ${one}`));
    }
    const kept = (k.kept || []).filter((x) => x.status !== "kept");
    for (const one of kept)
      list.append(el("div", `mtext ${one.status === "gone" ? "mkgone" : "mkleft"}`, `a clause you asked to keep was ${one.status === "gone" ? "deleted" : "rewritten"} — ${one.sheet}`));
    for (const one of (k.kept || []).filter((x) => x.status === "kept"))
      list.append(el("div", "mtext mkgood", `kept what you asked kept — ${one.sheet}`));
    if (k.doubtsRequested)
      list.append(el("div", "mtext", k.doubtsMarked
        ? `pencil marks requested — it marked ${k.doubtsMarked}`
        : "pencil marks requested — it marked none. Either it is confident, or it did not; the desk cannot tell, and neither can you from here."));
    if (k.orphanedThisTurn) list.append(el("div", "mtext mkleft", `${k.orphanedThisTurn} mark${k.orphanedThisTurn === 1 ? "" : "s"} lost its place when the paper was rewritten`));
    sec.append(list);
  }

  /* The margin on the memo itself. Marks live in the desk's ledger even for a memo, so opening the
     memo is what shows them — and the case they exist for is a question with no answer on it. */
  const marginSec = el("div", "msec");
  marginSec.dataset.marginFor = String(m.turn);
  marginSec.append(el("b", null, "written here since"));
  wrap.append(marginSec);
  renderMemoMarksInto(m);

  const foot = el("div", "mfoot");
  const top = live[0];
  const go = el("button", "mgo");
  go.type = "button";
  go.innerHTML = "<b>read the top sheet</b>";
  go.disabled = !top;
  go.addEventListener("click", () => {
    closeScrim("#viewerScrim");
    if (top) openViewer(top.id, trailFor(top.id));
  });
  foot.append(go);

  const away = memoAwayBtn(m, live);
  away.addEventListener("click", () => closeScrim("#viewerScrim"));
  foot.append(away);
  const back = memoBackBtn(m, live, shelved);
  if (back) {
    back.addEventListener("click", () => closeScrim("#viewerScrim"));
    foot.append(back);
  }
  wrap.append(foot);

  body.append(wrap);
  // a memo is not a file: no edit, no "open in default app", nothing to take off the desk
  $("#viewerEdit").classList.add("hidden");
  $("#viewerMargin").classList.add("hidden"); // and no margin column either — memos carry their marks inside the paper
  $("#viewerOpen").classList.add("hidden");
  $("#viewerTerm").classList.add("hidden");
  $("#viewerDiff").classList.add("hidden"); // a memo is not a repo, and Δ must not follow it around
  $("#viewerDel").classList.add("hidden");
  showScrim("#viewerScrim");
  installTrail(trail || mTrail, { kind: "memo", turn: m.turn });
}

/* Reading a memo means opening the sheet on top of it, or dismissing it. The dot lives until
   then: it is the assistant's word for "the human has seen this". */
function readMemo(turn) {
  const m = S.memos.find((x) => x.turn === turn);
  if (!m || !m.unread) return;
  m.unread = false;
  renderPill();
  renderStacks();
  api("/api/memo/read", "POST", { turn }).catch(() => {});
}

/* pull a memo into view — a clicked notification, or #memo-N on load */
function showMemo(turn, flash = true) {
  requestAnimationFrame(() => {
    const n = document.getElementById(`memo-${turn}`);
    if (!n) return;
    n.scrollIntoView({ behavior: "smooth", block: "center" });
    flashMemo(turn, flash ? 2600 : 0);
  });
}

/* a quiet announcement, no scrolling: the memo is new, not an emergency */
function flashMemo(turn, ms = 2600) {
  const n = document.getElementById(`memo-${turn}`);
  if (!n) return;
  n.classList.add("flash");
  if (ms) setTimeout(() => n.classList.remove("flash"), ms);
}

/* Follow a memo's "still open" line back to the clipboard. The plan may have moved on since
   that turn ended — then say so instead of silently highlighting nothing. */
function showPlanItem(label) {
  const clip = $("#clipboard");
  const want = String(label || "").trim();
  const li = Array.from($("#planList").children).find((n) => n.textContent.replace(/^[\u2713\u25b8\s]+/, "").trim() === want);
  (li || clip).scrollIntoView({ behavior: "smooth", block: "center" });
  if (!li) {
    clip.classList.add("miss");
    setTimeout(() => clip.classList.remove("miss"), 1400);
    toast(`“${want}” is no longer on the clipboard — it was still open when that turn ended`);
    return;
  }
  li.classList.add("hit");
  setTimeout(() => li.classList.remove("hit"), 2200);
}

/* what a memo is worth in one line, for a notification or a toast */
function memoNews(m) {
  if (!m) return "the assistant finished a turn";
  const bits = [m.headline || "the turn ended"];
  const sheets = m.sheets?.length || 0;
  const files = (m.files || []).reduce((a, f) => a + (f.changedCount || 0), 0);
  if (sheets) bits.push(`${sheets} sheet${sheets === 1 ? "" : "s"} left`);
  if (files) bits.push(`${files} of your files touched`);
  return bits.join(" — ");
}

function hashRot(id) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  return ((h % 41) - 20) / 10; // -2.0 .. 2.0 deg
}

/* The lean a dossier cover wears, and it is not the same question as the lean a sheet wears.
   A sheet leans by its own id and occasionally lands on zero, which is fine: a paper that happens to lie
   straight is still a paper. A COVER that lands on zero reads as printed rather than placed — and that is
   not hypothetical: a turn's cover is its own memo, which used to take its tilt from `memo-<turn>`, and on
   the desk in front of me memo-14 hashes to 0.0° and memo-13 to -0.1°. Two dossiers dead straight at the
   head of the pile while the human's lean like everyone else's.
   So every cover, on either side of the desk, leans from one place: always to the left, always by at least
   a visible degree and a half, never so far it looks tipped over. The key's own spread survives — covers of
   different files still sit differently — it just can never come out flat. */
const DS_LEAN_MIN = 1.2; // degrees: anything less is not a lean, it's a rounding error
const DS_LEAN_MAX = 4.6; // degrees: beyond this a folder looks like it is falling over
function dossierRot(key) {
  const r = hashRot(key);
  if (r <= -DS_LEAN_MIN && r >= -DS_LEAN_MAX) return r;
  return -DS_LEAN_MIN - (Math.abs(r) % (DS_LEAN_MAX - DS_LEAN_MIN));
}

function sheetCard(it) {
  const km = KIND_META[it.kind] || KIND_META.file;
  const card = el("article", "sheet" + (it.kind === "artifact" ? " agent" : ""));
  card.draggable = true;
  card.dataset.id = it.id;
  card.tabIndex = 0; // so Delete has something to point at
  if (S.picked.has(it.id)) card.classList.add("sel");
  if (isFresh(it.id)) card.classList.add("fresh"); // still shaking — see markFresh()
  card.style.setProperty("--r", hashRot(it.id) + "deg");
  card.append(el("div", "glyph", km.icon));
  card.append(el("div", "title", it.title));
  card.append(el("div", "meta", metaLine(it)));
  card.append(edgeLabel(km.icon, it.title, metaLine(it)));
  /* The pen on the card: a sheet with marks on it is a sheet with something owed on it. It is a mark
     and not a re-sort, deliberately — where a sheet sits on the desk stays the human's business. */
  const pens = markCountFor(it.id);
  if (pens) {
    const b = el("div", "pens", `🖊 ${pens}`);
    b.title = `${pens} open mark${pens === 1 ? "" : "s"} in the margin of this sheet`;
    card.append(b);
    card.classList.add("marked");
  }
  // no stamp on an artifact sheet: the stack header, the 🕶 glyph and the turn number in the
  // meta line already say where the paper came from — the watermark only cost geometry
  const op = el("button", "op", "↗");
  op.title = "open with the default app for this file type";
  op.setAttribute("aria-label", `open ${it.title} in the default app`);
  op.addEventListener("click", async (e) => {
    e.stopPropagation();
    try { await api(`/api/items/${it.id}/open`, "POST"); }
    catch (err) { toast(`couldn't open “${it.title}”: ${err.message}`, "error"); }
  });
  card.append(op);
  // folder sheets get a third door: a terminal at the real target, beside ✕ and ↗
  if (it.kind === "folder") {
    const term = el("button", "term", ">_");
    const where = it.meta?.ref || it.path;
    term.title = `open a terminal at ${where}`;
    term.setAttribute("aria-label", `open a terminal at ${where}`);
    term.addEventListener("click", async (e) => {
      e.stopPropagation();
      try { await api(`/api/items/${it.id}/terminal`, "POST"); }
      catch (err) { toast(`couldn't open a terminal — ${err.message}`, "error"); }
    });
    card.append(term);
    /* the fourth door, and it only exists when the folder is in a repo. It arrives a beat after the
       sheet does, because nothing about git is asked while the desk is being painted — and a folder
       that is not a repo never grows one, so its sheet is exactly what it always was. */
    if (S.git[it.id]?.repo) {
      const g = S.git[it.id];
      const d = el("button", "diff", "Δ");
      // no commit sha here: the card's probe never runs `log`, and a tooltip that waits on a second
      // round trip is wrong for the first second of every hover
      d.title = g.counts?.files
        ? `${gitCountLine(g)} in ${it.title} — see what changed`
        : `${it.title} is a git repo${g.branch ? ` on “${g.branch}”` : ""}, and nothing has changed since the last commit`;
      d.setAttribute("aria-label", d.title);
      d.addEventListener("click", (e) => {
        e.stopPropagation();
        openDiff(it.id);
      });
      card.append(d);
    }
  }
  const rm = el("button", "rm", "✕");
  rm.title = "take this off the desk — it waits on the shelf";
  rm.setAttribute("aria-label", `take ${it.title} off the desk`);
  rm.addEventListener("click", (e) => {
    e.stopPropagation();
    shelfMany([it.id]);
  });
  card.append(rm);
  card.addEventListener("click", (e) => (S.selecting ? pickCard(it, e) : openViewer(it.id, trailFromNode(card))));
  wireDrag(card);
  return card;
}

/* ---------------- taking sheets off the desk ----------------
   Removing a sheet is never destruction: it goes to the shelf. The toast offers
   undo, and the shelf keeps everything until it's explicitly emptied. */

const stackOfKind = (kind) => KIND_META[kind]?.stack || "files";

async function shelfMany(ids) {
  ids = ids.filter(Boolean);
  if (!ids.length) return;
  const titles = S.items.filter((x) => ids.includes(x.id)).map((x) => x.title);
  try {
    if (ids.length === 1) await api(`/api/items/${ids[0]}`, "DELETE");
    else await api("/api/items/clear", "POST", { ids });
  } catch (err) {
    toast(`could not take that off the desk: ${err.message}`, "error");
    loadState();
    return;
  }
  // optimistic — the SSE events confirm it
  S.items = S.items.filter((x) => !ids.includes(x.id));
  S.picked.clear();
  renderStacks();
  renderBulk();
  const what = titles.length === 1 ? `“${titles[0]}”` : `${titles.length} sheets`;
  toast(`took ${what} off the desk — ${titles.length === 1 ? "it's" : "they're"} on the shelf`, "info", {
    label: titles.length === 1 ? "put it back" : "put them back",
    fn: () => restoreMany(ids),
  });
}

/* "put this turn away" moves the memo with its papers — one action, one undo. The memo is paper
   too, so it goes to the shelf like every other sheet and comes back the same way. */
async function shelveAway(turn, withSheets) {
  const m = S.memos.find((x) => x.turn === turn);
  if (!m) return;
  let ids = [];
  try {
    const r = await api("/api/memo/shelve", "POST", { turn, sheets: withSheets });
    ids = r.shelved || [];
  } catch (err) {
    if (err.missingRoute && withSheets) {
      // a server that predates this route: still take the turn's papers, just not the memo yet
      const live = memoSheets(m).live.map((s) => s.id);
      toast("this server needs a restart before the memo goes too — taking its papers for now", "info");
      if (live.length) shelfMany(live);
      return;
    }
    toast(`could not put it away: ${err.message}`, "error");
    loadState();
    return;
  }
  await loadState(); // the desk and the shelf badge both come back honest
  const sheets = ids.filter((x) => !/^memo-/.test(x)).length;
  const what = sheets ? `the turn — its memo and ${sheets} sheet${sheets === 1 ? "" : "s"}` : "the memo";
  toast(`took ${what} off the desk — ${sheets ? "they're" : "it's"} on the shelf`, "info", {
    label: "put it back",
    fn: () => restoreMany(ids),
  });
}

async function restoreMany(ids) {
  try {
    // desk order comes back by itself — the store remembers where each sheet sat
    for (const id of ids) await api("/api/shelf/restore", "POST", { id });
    await loadState(); // restack from the manifest, not from optimistic state
    /* "put it back" means back where you can see it. Undo and the shelf's own restore both land here, and
       a sheet that came home only to be filed inside a dossier you shut last week is not back — so the
       arrival rule applies to the way home too, and only to the file those sheets actually came back to. */
    for (const it of S.items) if (ids.includes(it.id)) openDossierFor(it);
    renderStacks();
    toast(ids.length === 1 ? "back on the desk" : `put ${ids.length} sheets back on the desk`, "info");
  } catch (err) {
    toast(`could not put it back: ${err.message}`, "error");
    loadState();
  }
}

/* "clear" on a stack — and "clear the whole desk" — takes the turn cards with the sheets.
   Memos are paper in the assistant's stack, but they live in memos.json rather than the
   manifest, so the server has to be asked for them along with the sheets: /api/items/clear
   answers with the memo shelf ids it put away, and those ride along in the undo. */
async function clearStack(stack) {
  const ids = S.items.filter((x) => stack === null || stackOfKind(x.kind) === stack).map((x) => x.id);
  const turns = stack === null || stackOfKind("memo") === stack ? S.memos.map((m) => m.turn) : [];
  if (!ids.length && !turns.length) return;
  const titles = S.items.filter((x) => ids.includes(x.id)).map((x) => x.title);
  let memoIds = [];
  try {
    const r = await api("/api/items/clear", "POST", { stack });
    memoIds = r.memos || [];
  } catch (err) {
    toast(`could not take that off the desk: ${err.message}`, "error");
    loadState();
    return;
  }
  // a server older than this frontend shelves sheets only — send the turn cards up one by one
  if (!memoIds.length) {
    for (const turn of turns) {
      try {
        const r = await api("/api/memo/shelve", "POST", { turn, sheets: false });
        memoIds.push(...(r.shelved || []).filter((x) => /^memo-/.test(x)));
      } catch { break; } // whatever is left stays on the desk; loadState() will show it honestly
    }
  }
  await loadState(); // the desk and the shelf badge both come back honest
  const memos = memoIds.length;
  const parts = [titles.length ? `${titles.length} sheet${titles.length === 1 ? "" : "s"}` : "", memos ? `${memos} turn memo${memos === 1 ? "" : "s"}` : ""].filter(Boolean);
  const many = titles.length + memos > 1;
  const what = !memos && titles.length === 1 ? `“${titles[0]}”` : parts.join(" and ");
  toast(`took ${what} off the desk — ${many ? "they're" : "it's"} on the shelf`, "info", {
    label: many ? "put them back" : "put it back",
    fn: () => restoreMany([...ids, ...memoIds]),
  });
}

async function clearSurface() {
  if (!S.items.length && !S.memos.length) return;
  const n = S.memos.length;
  const midTurn = S.agentState === "working"
    ? "The assistant is mid-turn: they will be sent away and this turn's memo will not be written. "
    : "";
  const yes = await askModal(
    `${midTurn}Clear the whole desk? The papers${n ? ` and ${n} turn memo${n === 1 ? "" : "s"}` : ""} go to the shelf — the toast puts them back. `
    + "The assistant forgets this desk entirely: the activity trace and the clipboard come off, and the "
    + "conversation is set aside under server/pi-home/sessions-cleared (recoverable by hand, not by undo). "
    + "Sheets, findings and memos as files stay on disk.",
    { ok: "clear the desk", danger: true },
  );
  if (!yes) return;
  // 1 · every sheet and memo off the desk — undoable, and the undo covers exactly this half
  await clearStack(null);
  // 2 · the assistant forgets: the process is dismissed, the session set aside, trace + plan emptied
  try {
    await api("/api/agent/clear-traces", "POST");
  } catch (err) {
    toast(`the papers are on the shelf, but the assistant still remembers this desk: ${err.message}`, "error");
    return;
  }
  // 3 · every view fed by the forgotten memory comes off in this tab — clipboard, questions, reply bubble
  emptyMemoryViews();
  await loadState(); // nothing stays optimistic: repaint from the server's own picture
}

/* tidy mode: pick sheets (shift-click for a run inside a stack), clear in one go */
function setTidy(on) {
  S.selecting = on;
  if (!on) {
    S.picked.clear();
    S.anchor = null;
  }
  document.body.classList.toggle("selecting", on);
  $("#btnTidy").classList.toggle("on", on);
  renderStacks();
  renderBulk();
}

function pickCard(it, e) {
  const run = S.items.filter((x) => stackOfKind(x.kind) === stackOfKind(it.kind)).map((x) => x.id);
  if (e.shiftKey && S.anchor && run.includes(S.anchor)) {
    const a = run.indexOf(S.anchor);
    const b = run.indexOf(it.id);
    for (const id of run.slice(Math.min(a, b), Math.max(a, b) + 1)) S.picked.add(id);
  } else {
    if (S.picked.has(it.id)) S.picked.delete(it.id);
    else S.picked.add(it.id);
    S.anchor = it.id;
  }
  renderStacks();
  renderBulk();
}

function renderBulk() {
  const bar = $("#bulkbar");
  bar.classList.toggle("hidden", !S.selecting);
  if (!S.selecting) return;
  const n = S.picked.size;
  $("#bulkN").textContent = n ? `${n} picked` : "click sheets to pick them — shift-click for a run";
  $("#bulkTake").disabled = !n;
  $("#bulkTake").querySelector("b").textContent = n ? `take ${n} off the desk` : "take off the desk";
  $("#bulkAll").disabled = !S.items.length;
  $("#bulkDesk").disabled = !S.items.length && !S.memos.length; // turn cards alone are still a desk to clear
}

/* ---------------- the shelf ---------------- */
function shelfWhen(ts) {
  const d = new Date(ts);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? fmtTime(ts) : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${fmtTime(ts)}`;
}

/* the toolbar icon: an empty bin when the shelf is empty; a bin with a crumpled
   paper ball once sheets are waiting on it */
const SHELF_ICON_EMPTY = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6.5h17"/><path d="M9 6.5V5a1.3 1.3 0 0 1 1.3-1.3h3.4A1.3 1.3 0 0 1 15 5v1.5"/><path d="M18.5 6.5l-.8 12.3a2 2 0 0 1-2 1.9H8.3a2 2 0 0 1-2-1.9l-.8-12.3"/></svg>`;
const SHELF_ICON_FULL = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h16"/><path d="M18.5 9.5l-.8 9.3a2 2 0 0 1-2 1.9H8.3a2 2 0 0 1-2-1.9l-.8-9.3"/><path d="m8.8 10 -.6-2.8 2.1-1.9 2.7.7.5-2.2 2.5 1.1-.5 2.3 1.5 1.6-1.8.9" fill="currentColor" fill-opacity=".18"/></svg>`;

function renderShelfBadge() {
  $("#shelfIcon").innerHTML = S.shelf.length ? SHELF_ICON_FULL : SHELF_ICON_EMPTY;
  $("#shelfN").textContent = S.shelf.length ? String(S.shelf.length) : "";
  $("#btnShelf").title = S.shelf.length
    ? `${S.shelf.length} sheet${S.shelf.length === 1 ? "" : "s"} on the shelf — put them back, or empty for good`
    : "the shelf is empty — sheets you take off the desk wait here";
}

function syncShelfUI() {
  renderShelfBadge();
  if (!$("#shelfScrim").classList.contains("hidden")) renderShelf();
}

function renderShelf() {
  const host = $("#shelfBody");
  host.innerHTML = "";
  if (!S.shelf.length) {
    host.append(el("div", "shelfempty", "The shelf is empty. Nothing has been taken off the desk."));
  }
  // listed by the slot each sheet came off, so clicking "put back" top to bottom
  // rebuilds the desk in the order it had
  const rows = S.shelf.slice().sort((a, b) => (a.at ?? 1e9) - (b.at ?? 1e9));
  for (const it of rows) {
    const km = KIND_META[it.kind] || KIND_META.file;
    const row = el("div", "shrow" + (it.file ? "" : " gone"));
    const tx = el("div", "tx");
    tx.append(
      el("span", "t", `${km.icon} ${it.title}`),
      el(
        "span",
        "p",
        it.kind === "memo"
          ? `${ASSISTANT_NAME}'s memo · ${shelfWhen(it.shelvedAt)}`
          : it.file
            ? `${it.path} · ${shelfWhen(it.shelvedAt)}`
            : "the file was already gone when it left the desk",
      ),
    );
    const back = el("button", "back", "put back");
    back.addEventListener("click", async () => {
      try {
        await api("/api/shelf/restore", "POST", { id: it.id });
        await loadState(); // the desk must reflect it even if the live stream is down
      } catch (err) { toast(`could not put it back: ${err.message}`, "error"); }
    });
    const away = el("button", "away", "throw away");
    away.title = "destroy this sheet for good — the rest of the shelf stays";
    away.addEventListener("click", async () => {
      const yes = await askModal(
        `Throw “${it.title}” away for good? The shelf is the only place it still exists.`,
        { ok: "throw away", danger: true },
      );
      if (!yes) return;
      try {
        await api("/api/shelf/throw", "POST", { id: it.id });
        await loadState();
      } catch (err) { toast(`could not throw it away: ${err.message}`, "error"); }
    });
    row.append(tx, back, away);
    host.append(row);
  }
  $("#shelfBack").disabled = !S.shelf.length;
  $("#shelfEmpty").disabled = !S.shelf.length;
}

/* ---------------- the archive: work packed away, returnable ----------------
   Each desk keeps its own archive folder (workspaces/<id>/archive/). Archiving packs the
   desk's whole session — sheets, papers, memos, marks, trace, the assistant's memory — into
   one gzipped tar there, then clears the desk for a fresh session; folder references stay.
   Returning swaps the desk back to a packed session, after asking what happens to the work
   that is live now: archive it first, or discard it. */
function syncArchiveUI() {
  $("#archN").textContent = S.archives.length ? String(S.archives.length) : "";
  if (!$("#archiveScrim").classList.contains("hidden")) renderArchive();
}

// the desk name + now, fresh at click time — the same shape the server's default takes
function archiveDefaultName() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`;
  return `${S.ws?.name || "desk"} ${stamp}`;
}

function renderArchive() {
  const host = $("#archiveBody");
  host.innerHTML = "";
  if (!S.archives.length)
    host.append(el("div", "shelfempty", "Nothing archived yet — the desk's work is all live."));
  for (const a of S.archives) {
    const row = el("div", "shrow" + (a.missing ? " gone" : ""));
    const tx = el("div", "tx");
    const when = new Date(a.createdAt);
    tx.append(
      el("span", "t", `📦 ${a.name}`),
      el("span", "p",
        `${when.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" })} ${when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` +
        (a.missing ? " · the file is gone from the desk folder" : ` · ${fmtSize(a.size)}`) +
        (a.sheets != null ? ` · ${a.sheets} sheet${a.sheets === 1 ? "" : "s"} when packed` : "")),
    );
    const back = el("button", "back", "return to this work");
    back.disabled = !!a.missing;
    back.addEventListener("click", () => returnToArchive(a));
    const away = el("button", "away", "delete");
    away.title = "delete this archive and its file for good";
    away.addEventListener("click", async () => {
      const yes = await askModal(`Delete the archive “${a.name}” for good? Its file in the desk's archive folder goes with it, and a packed session cannot be restored without it.`, { ok: "delete", danger: true });
      if (!yes) return;
      try {
        await api(`/api/archives/${a.id}`, "DELETE");
        S.archives = S.archives.filter((x) => x.id !== a.id);
        syncArchiveUI();
      } catch (err) { toast(`could not delete it: ${err.message}`, "error"); }
    });
    row.append(tx, back, away);
    host.append(row);
  }
  const now = $("#btnArchiveNow");
  now.disabled = !S.archiveHasWork;
  now.title = S.archiveHasWork
    ? "pack everything on this desk into the archive folder, then start a fresh session — folder references stay"
    : "there is nothing to archive — the desk holds only folder references";
}

async function openArchive() {
  try {
    // a fresh read, not the state's cached list: archives change from Finder hands too
    const r = await api("/api/archives");
    S.archives = r.archives || [];
    S.archiveHasWork = r.deskHasWork === true;
  } catch { /* the cached list still shows */ }
  renderArchive();
  showScrim("#archiveScrim");
}

async function archiveCurrentWork() {
  const name = await askModal("Name this archive", { value: archiveDefaultName(), ok: "archive" });
  if (!name) return;
  try {
    const r = await api("/api/archives", "POST", { name });
    toast(`archived “${r.archive.name}” (${fmtSize(r.archive.size)}) — the desk starts fresh`, "info");
    closeScrim("#archiveScrim");
  } catch (err) { toast(`could not archive: ${err.message}`, "error"); }
  await loadState(); // the desk just changed under this tab, whatever the stream says
}

async function returnToArchive(a) {
  let archiveName = null;
  if (S.archiveHasWork) {
    // the ask the desk always makes first: what happens to the work that is live now?
    const yes = await askModal(`Return to “${a.name}”? Archive the current work first — it will be packed into the archive folder before the desk is swapped.`, { ok: "archive it first" });
    if (yes) {
      archiveName = await askModal("Name this archive", { value: archiveDefaultName(), ok: "archive & switch" });
      if (!archiveName) return;
    } else {
      const sure = await askModal(`Discard the current work without archiving it? Everything on this desk — sheets, papers, memos, the assistant's memory of it — is cleared and cannot be recovered. Folder references stay.`, { ok: "discard & switch", danger: true });
      if (!sure) return;
    }
  } else {
    const sure = await askModal(`Return to “${a.name}”? The desk holds nothing that needs archiving — it will be swapped to the packed session.`, { ok: "switch" });
    if (!sure) return;
  }
  try {
    const r = await api(`/api/archives/${a.id}/restore`, "POST", archiveName ? { archive: { name: archiveName } } : { discard: true });
    toast(r.archived ? `archived “${r.archived.name}”, then returned to “${a.name}”` : `returned to “${a.name}”`, "info");
    closeScrim("#archiveScrim");
  } catch (err) {
    toast(`could not return to it: ${err.message}${err.status === 409 ? " — archive the current work first" : ""}`, "error");
    return;
  }
  await loadState();
}

$("#btnArchive").addEventListener("click", openArchive);
$("#archiveClose").addEventListener("click", () => closeScrim("#archiveScrim"));
$("#btnArchiveNow").addEventListener("click", archiveCurrentWork);

$("#btnTidy").addEventListener("click", () => setTidy(!S.selecting));
$("#bulkDone").addEventListener("click", () => setTidy(false));
$("#bulkAll").addEventListener("click", () => {
  for (const it of S.items) S.picked.add(it.id);
  renderStacks();
  renderBulk();
});
$("#bulkTake").addEventListener("click", () => shelfMany([...S.picked]));
$("#bulkDesk").addEventListener("click", clearSurface);
$("#btnShelf").addEventListener("click", () => {
  renderShelf();
  showScrim("#shelfScrim");
});
$("#btnTray").addEventListener("click", openTray);
$("#trayClose").addEventListener("click", () => closeScrim("#trayScrim"));

/* Select, then M, is the same pen as releasing the mouse over a selection — the key exists for the
   hand that is already on the keyboard, and for marks made in a paper too long to reach with a drag. */
document.addEventListener("keydown", (e) => {
  if (e.key !== "m" && e.key !== "M") return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = document.activeElement?.tagName;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
  const body = $("#viewerBody");
  if (!body || body._markPick === undefined) return;
  if ($("#viewerScrim").classList.contains("hidden")) return;
  e.preventDefault();
  body._markPick();
});
/* Escape with the pen popover open is answered once, by the window-level stepper below, which counts the
   pop as the level it steps back from. Two listeners answering one keypress is how one press used to
   close the note *and* the paper it was written on. */
$("#shelfClose").addEventListener("click", () => closeScrim("#shelfScrim"));
$("#shelfBack").addEventListener("click", async () => {
  try {
    await api("/api/shelf/restore", "POST", { all: true });
    await loadState();
    toast("everything is back on the desk", "info");
  } catch (err) { toast(`could not put it back: ${err.message}`, "error"); }
});
$("#shelfEmpty").addEventListener("click", async () => {
  const n = S.shelf.length;
  // name the leftovers before anything is destroyed — the desk's paper folders may hold
  // files that never became sheets (bash redirects, screenshots, whole probe folders)
  let leftovers = { files: [] };
  try { leftovers = await api("/api/shelf/leftovers"); } catch { /* an older server: sweep simply has nothing to name */ }
  const lf = leftovers.files || [];
  const CAP = 3;
  const NAMED = 3;
  const names = lf.slice(0, CAP).map((f) => f.rel).join(", ");
  const yes = await askModal(
    lf.length
      ? `Destroy ${n} sheet${n === 1 ? "" : "s"} for good? The desk's paper folders also hold ${lf.length} file${lf.length === 1 ? "" : "s"} that never became sheets — ${names}${lf.length > NAMED ? ` (${lf.length - NAMED} more)` : ""}. Nothing on the desk changes.`
      : `Destroy ${n} sheet${n === 1 ? "" : "s"} for good? This cannot be undone.`,
    { ok: "empty the shelf", danger: true },
  );
  if (!yes) return;
  try {
    const r = await api("/api/shelf/empty", "POST", { sweep: true });
    await loadState();
    const swept = (r.swept || []).length;
    toast(
      swept
        ? `emptied the shelf — ${r.cleared} sheet${r.cleared === 1 ? "" : "s"} destroyed, ${swept} leftover file${swept === 1 ? "" : "s"} swept from the desk's paper folders`
        : `emptied the shelf — ${r.cleared} sheet${r.cleared === 1 ? "" : "s"} destroyed`,
      "info",
    );
  } catch (err) { toast(`could not empty the shelf: ${err.message}`, "error"); }
});

/* drag to reorder within a stack */
let dragId = null;
function wireDrag(card) {
  card.addEventListener("dragstart", (e) => {
    dragId = card.dataset.id;
    card.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", dragId);
  });
  card.addEventListener("dragend", () => {
    card.classList.remove("dragging");
    document.querySelectorAll(".dropbefore").forEach((n) => n.classList.remove("dropbefore"));
    dragId = null;
  });
}
$("#desk").addEventListener("dragover", (e) => {
  if (!dragId) return;
  const card = e.target.closest?.(".sheet");
  if (card && card.dataset.id !== dragId) {
    const pile = card.closest(".pile");
    const moved = S.items.find((x) => x.id === dragId);
    const target = S.items.find((x) => x.id === card.dataset.id);
    if (!moved || !target || KIND_META[moved.kind].stack !== KIND_META[target.kind].stack) return;
    document.querySelectorAll(".dropbefore").forEach((n) => n.classList.remove("dropbefore"));
    card.classList.add("dropbefore");
    e.preventDefault();
  }
});
$("#desk").addEventListener("drop", async (e) => {
  if (!dragId) return;
  const card = e.target.closest?.(".sheet");
  document.querySelectorAll(".dropbefore").forEach((n) => n.classList.remove("dropbefore"));
  if (!card || card.dataset.id === dragId) return;
  const moved = S.items.find((x) => x.id === dragId);
  const target = S.items.find((x) => x.id === card.dataset.id);
  if (!moved || !target || KIND_META[moved.kind].stack !== KIND_META[target.kind].stack) return;
  e.preventDefault();
  e.stopPropagation();
  const stack = KIND_META[moved.kind].stack;
  const ids = S.items.filter((x) => KIND_META[x.kind].stack === stack).map((x) => x.id).filter((x) => x !== dragId);
  const at = ids.indexOf(card.dataset.id);
  ids.splice(at, 0, dragId);
  S.items = mergeOrder(S.items, stack, ids);
  renderStacks();
  try { await api("/api/items/reorder", "POST", { stack, ids }); } catch (err) { toast(`reorder failed: ${err.message}`, "error"); loadState(); }
});
function mergeOrder(items, stack, ids) {
  const rest = items.filter((x) => KIND_META[x.kind].stack !== stack);
  const byId = new Map(items.map((x) => [x.id, x]));
  const picked = ids.map((x) => byId.get(x));
  const first = items.findIndex((x) => KIND_META[x.kind].stack === stack);
  const out = [...rest];
  out.splice(Math.max(0, Math.min(first, out.length)), 0, ...picked);
  return out;
}

/* ---------------- render: clipboard ----------------
   The clipboard is the assistant's own sheet of paper: it pins its plan there with
   update_plan, and a new turn starts by wiping the previous one off. The erase itself — server
   empties plan.json, the board gets wiped under an eraser — is wipeClipboard() below. */
let clipWiping = false;
let clipWipeTimer = null;

function renderPlan() {
  if (clipWiping) return; // mid-wipe: the lines still on the board are mid-animation, don't cut them off
  $("#planStatus").textContent = S.plan.status || (S.plan.items.length ? "" : planEmptyLine());
  const ol = $("#planList");
  ol.innerHTML = "";
  for (const it of S.plan.items || []) {
    const li = el("li", it.status === "done" ? "done" : it.status === "active" ? "active" : "");
    li.append(el("span", "bx", it.status === "done" ? "✓" : it.status === "active" ? "▸" : ""));
    li.append(el("span", "tx", it.label));
    ol.append(li);
  }
}

function planEmptyLine() {
  return S.agentState === "working"
    ? "Clean clipboard for this turn — nothing pinned to it yet."
    : "Nothing pinned yet. When the assistant starts it posts its plan here.";
}

/* Wipe the board. The server clears the plan at the same moment (AgentSession.startTurn), so
   this is the same fact, drawn: each line smudges out in turn under an eraser that crosses the
   board, the board itself jolts, and only when the stroke is over does the clean clipboard
   render — with whatever plan has arrived in the meantime. */
function wipeClipboard() {
  endClipboardWipe(false);
  const clip = $("#clipboard");
  const lis = [...$("#planList").children];
  const status = $("#planStatus");
  S.plan = { status: "", items: [] }; // no reason to wait for the event that says the same
  clipWiping = true;
  lis.forEach((li, i) => {
    li.style.animationDelay = `${i * 45}ms`;
    li.classList.add("wiping");
  });
  if (status.textContent.trim()) {
    status.style.animationDelay = `${Math.min(lis.length, 6) * 45}ms`;
    status.classList.add("wiping");
  }
  void clip.offsetWidth; // restart the board's own animation
  clip.classList.add("wiping");
  clipWipeTimer = setTimeout(() => endClipboardWipe(true), 560 + Math.min(lis.length, 8) * 45);
}

function endClipboardWipe(paint = true) {
  if (clipWipeTimer) { clearTimeout(clipWipeTimer); clipWipeTimer = null; }
  clipWiping = false;
  $("#clipboard").classList.remove("wiping");
  for (const n of [...$("#planList").children, $("#planStatus")]) {
    n.classList.remove("wiping");
    n.style.animationDelay = "";
  }
  if (paint) renderPlan();
}

/* ---------------- render: pad ----------------
   The bar carries its own one-line state while the pad is folded, the listening line while
   the mic is open, and the usual hint otherwise. The fold follows the pointer (hover opens,
   leaving shuts) and the keyboard (focus holds it open, Escape on a focused pad folds it);
   it is never remembered. */
function renderPad() {
  const working = S.agentState === "working";
  const btn = $("#btnSummon");
  btn.querySelector("b").textContent = working ? "Pass a note to the assistant" : S.agentState === "idle" ? "Summon again" : "Summon the assistant";
  /* Both opt-ins belong to a summoning, not to a note passed mid-task — the ask was already sent with
     its terms — so the group stands down while the assistant is at work. The review box would have one
     more reason: a review belongs to the start of a turn, and there is no start left once they write. */
  const opts = working ? "add" : "remove";
  document.querySelector("#pad .padopts")?.classList[opts]("hidden");
  /* Default disabled: only a definite "the desk asked for it" ticks the box. An absent/unknown
     answer, or a server too old to carry the field, leaves the pencil off — never on. */
  if (!working && !padDoubtsTouched) $("#padMarkDoubts").checked = S.markDoubtsDefault === true;
  if (!working && !padReviewTouched) $("#padReviewAssumptions").checked = S.reviewAssumptionsDefault === true;
  $("#padHint").textContent = padDictating
    ? (/^listening/i.test(padVoiceMsg) || !padVoiceMsg
        ? `listening… ${padVoiceClock} · ⌘↵ to summon · 🎙 again to stop`
        : `${padVoiceMsg} · ${padVoiceClock}`)
    : isPadFolded()
      ? (working ? "the assistant is at work — pass a note" : "say something…")
      : working
        ? "the assistant is mid-task — a note steers them"
        : "⌘↵ / Ctrl↵ to summon";
  $("#btnAbort").classList.toggle("hidden", !working);
  $("#padText").placeholder = working
    ? "Whisper a correction… (they'll fold it into the current task)"
    : "Anything the assistant should know before it starts… (optional). Enter makes a new line — nothing is sent until you press the button.";
  padUnsent();
}

/* ---------------- SSE event routing ---------------- */
let es = null;
let esGap = false; // events were missed — resync on the next open, whichever socket opens
function connectEvents() {
  if (es) { es.onmessage = es.onopen = es.onerror = null; es.close(); }
  es = dwEventSource("/api/events");
  es.onmessage = (m) => {
    let ev;
    try { ev = JSON.parse(m.data); } catch { return; }
    handleEvent(ev);
  };
  es.onopen = () => { if (esGap) { esGap = false; loadState(); } };
  es.onerror = () => {
    esGap = true;
    if (es.readyState !== EventSource.CLOSED) return; // the browser retries this one itself
    // a refused connection (the server restarted) is fatal for this EventSource —
    // without a re-seat the desk silently stops reflecting reality
    es.onmessage = es.onopen = es.onerror = null;
    // the server may have restarted with a new token; take it before re-seating the stream
    setTimeout(() => window.dwRefreshToken().finally(connectEvents), 1500);
  };
}

function handleEvent(ev) {
  // the stream carries every desk; this tab paints only its own
  if (ev.t === "workspaces") {
    refreshWorkspaces(); // coalesced: a delete fires this event twice, the tab moves once
    return;
  }
  /* The attention ledger speaks for every desk, including the ones this tab is not looking at —
     which is exactly the point: it is what reaches the human who is somewhere else. */
  if (ev.t === "attention" || ev.t === "attention-clear") {
    S.ledgerSeen = true;
    if (!S.attention) S.attention = {};
    if (ev.t === "attention") {
      S.attention[ev.w] = { ws: ev.w, need: ev.need, seq: ev.seq, turn: ev.turn ?? null, questionId: ev.questionId ?? null, headline: ev.headline || "", at: ev.at ?? null };
      S.deskStates[ev.w] = ev.need === "question" ? "asking" : ev.need === "error" ? "unread" : S.deskStates[ev.w] || "idle";
      updateBadge();
      notifyNeed(S.attention[ev.w]);
    } else {
      delete S.attention[ev.w];
      swTell({ type: "attention-clear", ws: ev.w, need: ev.need });
      updateBadge();
    }
    backgroundDeskEvent(ev);
    return;
  }
  if (ev.t === "resync") {
    // the gap was bigger than the server's ring: repaint from scratch, then let the ledger catch up
    esGap = false;
    loadState();
    loadBoot().then(catchupNotify).catch(() => {});
    return;
  }
  if ("w" in ev && ev.w !== S.wsId) {
    backgroundDeskEvent(ev);
    return;
  }
  if (ev.t.startsWith("chat-")) {
    handleChatEvent(ev); // its own vocabulary, and it stops here — a chat frame never becomes a trace row
    return;
  }
  switch (ev.t) {
    /* The margin moved — a mark from another tab, one the assistant placed or closed through the desk
       API, or a turn ending and re-anchoring every mark on a rewritten paper. Repaint from the desk
       either way: the frame says where to look, never what is true. */
    case "marks": {
      refreshMarkCountsOnly();
      if (!$("#viewerScrim").classList.contains("hidden")) {
        const v = $("#viewerBody");
        if (v.dataset.id && (!ev.sheetId || ev.sheetId === v.dataset.id)) reloadViewerMarks();
        else if (v.dataset.memo && String(ev.sheetId || "").startsWith("memo:")) openMemo(Number(v.dataset.memo));
      }
      if (!$("#trayScrim").classList.contains("hidden")) openTray();
      break;
    }

    case "git":
      /* A turn ended, so the human's repo probably looks different than the desk last said. Forget
         what this tab believes and ask again — the only invalidation the count has, and the reason no
         timer ever needs to poll a repository. */
      S.git = {};
      scheduleGitProbe(true);
      break;
    case "item":
      if (ev.phase === "add") {
        placeSheet(ev.item);
        // a folder that just joined the desk has never been asked anything: it is the one sheet
        // whose git answer cannot come from a previous turn
        if (ev.item.kind === "folder") scheduleGitProbe(true);
      }
      else if (ev.phase === "remove") {
        S.items = S.items.filter((x) => x.id !== ev.item.id);
        S.picked.delete(ev.item.id);
        renderStacksSoon();
      } else if (ev.phase === "update") {
        const i = S.items.findIndex((x) => x.id === ev.item.id);
        if (i > -1) { S.items[i] = { ...S.items[i], ...ev.item }; renderStacksSoon(); }
      } else { loadState(); }
      break;
    case "artifact":
      if (ev.phase === "add") placeSheet(ev.item); // it landed while you were watching — say so
      else if (ev.phase === "update") {
        const i = S.items.findIndex((x) => x.id === ev.item.id);
        if (i > -1) { S.items[i] = { ...S.items[i], ...ev.item }; renderStacksSoon(); }
      }
      break;
    case "shelf":
      S.shelf = ev.items || [];
      syncShelfUI();
      break;
    case "archive":
      // this desk's work was packed away or a session returned to — the desk changed wholly,
      // so it repaints wholly; the archive dialog re-reads its list with the state
      loadState();
      break;
    case "plan":
      S.plan = ev.plan;
      renderPlan();
      break;
    case "memo": {
      if (ev.phase === "remove") {
        S.memos = S.memos.filter((x) => x.turn !== ev.memo.turn); // put away — it waits on the shelf
        renderStacksSoon();
        renderPill();
        break;
      }
      const at = S.memos.findIndex((x) => x.turn === ev.memo.turn);
      if (at > -1) S.memos[at] = ev.memo;
      else S.memos.push(ev.memo);
      renderStacksSoon();
      renderPill();
      if (ev.phase !== "add") break;
      markFresh(`memo-${ev.memo.turn}`); // the memo is the newest paper on the desk: it shakes like one
      // the ledger raises the "a note waits to be read" need a heartbeat later and the worker
      // decides whether that is worth a banner from where the human happens to be sitting
      break;
    }
    /* The tray's "mark all read" moved several rows at once. The per-memo and per-mark frames before this
       one carried each row — a swept mark arrives as the desk's own `status` frame, because being seen and
       leaving the tray are one event, not two files agreeing — and this frame says what is no longer waiting
       on that desk, which is the one thing this tab cannot infer. Repaint the pile, the pill and the pens. */
    case "tray-read": {
      const turns = (ev.memos || []).map(Number);
      for (const m of S.memos) if (turns.includes(m.turn)) m.unread = ev.phase !== "unread";
      renderPill();
      loadBoot().then(refreshMarkCountsOnly).catch(() => {});
      if (!$("#trayScrim").classList.contains("hidden")) openTray();
      break;
    }
    case "agent": {
      if ("w" in ev && ev.w !== S.wsId) { backgroundDeskEvent(ev); break; } // guard: an event for a desk I left must never mark this desk busy
      const wasWorking = S.agentState === "working";
      S.agentState = ev.state;
      S.deskStates[S.wsId] = ev.state;
      if (ev.state === "off") { S.questions.clear(); renderQuestions(); closeBubbleLive(); }
      if (ev.state === "working") { S.bubbleText = ""; S.streaming = false; S.bubbleCollapsed = false; $("#bubble").classList.add("hidden"); }
      // whatever block it was mid-way through writing, this state has no ink coming for it now
      if (ev.state !== "working") { S.streamPhase = ""; closeAllLive(); turnSettledAt = Date.now(); }
      if (ev.state === "working" && !wasWorking) wipeClipboard(); // a new turn: last turn's plan comes off the board
      renderPill();
      renderPad();
      renderStacksSoon();
      // a turn that ended with nothing to read is news only against a server with no ledger —
      // with one, the memo's own need carries the headline and the worker decides whether to speak
      if (ev.state === "idle" && wasWorking && !S.ledgerSeen) legacyKnock(S.wsId, S.bubbleText);
      break;
    }

    case "activity":
      S.activity = ev.text;
      S.streamPhase = ""; // a tool call, a question, a step back: the newest fact outranks the block being written
      renderPill();
      break;
    case "trace-cleared":
      emptyMemoryViews(); // another tab (or this one) wiped the desk — empty the drawer to match
      break;
    case "fired": {
      /* The desk's own work is gone — papers, memos, shelf, clipboard, memory. Whatever this tab
         believed about this desk is now the one thing it must not keep, so it repaints from the
         server rather than subtracting what the events happened to name. */
      emptyMemoryViews();
      const done = [plural(ev.counts.papers, "paper"), plural(ev.counts.memos, "turn memo"), plural(ev.counts.shelf, "shelf sheet")].filter((s) => !s.startsWith("0 "));
      toast(
        done.length
          ? `fired — ${andList(done)} destroyed`
          : "fired — the assistant forgot this desk, and there was nothing of theirs left to destroy",
        "info",
      );
      loadState();
      break;
    }
    case "delta":
      traceStream(ev); // the drawer is inked while the assistant is still writing it
      // only the ink itself feeds the bubble: an open/end event has no characters in it
      if (ev.k === "text" && ev.d) streamDelta(ev.d);
      break;
    case "sayEnd":
      S.bubbleText = ev.text;
      S.streaming = false;
      turnSettledAt = Date.now(); // a reply finished: newer than any state fetch already in flight
      showBubble(ev.text, false);
      addTrace({ t: "say", ts: Date.now(), text: ev.text });
      break;
    case "you":
      toast(`sent: ${ev.text.slice(0, 60)}${ev.text.length > 60 ? "…" : ""}`, "info");
      break;
    case "question":
      S.questions.set(ev.id, { title: ev.title, options: ev.options });
      S.deskStates[S.wsId] = "asking";
      renderQuestions();
      renderPill();
      break;
    case "question-answered":
      if (S.deskStates[S.wsId] === "asking") S.deskStates[S.wsId] = "idle";
      break;
    case "toast":
      toast(ev.text, ev.kind === "error" ? "error" : ev.kind === "warning" ? "" : "info");
      break;
    case "settings":
      // another tab saved settings, possibly for another desk: keep the labels telling the truth
      if (settingsData) {
        settingsData = { ...settingsData, settings: ev.settings ?? settingsData.settings, global: ev.global ?? settingsData.global, effective: ev.effective ?? settingsData.effective };
        if (!$("#settingsScrim").classList.contains("hidden")) paintSettings();
      }
      break;
    /* The prompt library is the human's, not a desk's, so another tab's save is news here too. */
    case "prompts":
      loadPrompts();
      break;
    /* A review opened, was answered, or ended — here or in another tab. One door in, so the modal and
       the ledger cannot disagree about what is still waiting. */
    case "assumptions":
      mergeReview(ev.review);
      break;
    /* A subagent moved on this desk: the strip repaints from the runs endpoint, coalesced — a single
       tool call fires several team frames, and none of them is worth a fetch each. */
    case "team":
      scheduleTeamRuns();
      /* A run reached a terminal state: its papers were swept onto the desk on the way out, and the
         touched view may have moved with them — re-read the desk wholesale, the way a switch does,
         so the outputs show without a manual refresh. */
      if (ev.run && ev.run.status && ev.run.status !== "running") loadState();
      break;
    /* The desk's team assignment changed (here or in another tab): repaint the toggle and the strip.
       The library is reloaded too — the assistant may have just defined a team by interview, and the
       picker and the Teams panel should show it without a reopen. */
    case "team-assignment":
      teamAssignment = ev.team || teamAssignment;
      paintTeamToggle();
      loadTeamLibrary();
      loadTeamRuns();
      break;
  }
  if (["you", "steer", "say", "think", "tool", "status", "ask", "answer", "plan", "artifact", "question", "question-answered"].includes(ev.t)) addTrace(ev);
}

/* an event from a desk this tab isn't looking at: keep the menu dots fresh
   and let the owner hear about it, but never touch this desk's surface */
function backgroundDeskEvent(ev) {
  const st = S.deskStates;
  const prev = st[ev.w];
  if (ev.t === "agent") st[ev.w] = ev.state;
  else if (ev.t === "question") st[ev.w] = "asking";
  else if (ev.t === "question-answered" && st[ev.w] === "asking") st[ev.w] = "idle";
  if (ev.t === "settings") {
    // the global default moved under this tab (saved at another desk): an open dialog must re-label "same as global"
    if (settingsData) {
      settingsData = { ...settingsData, global: ev.global ?? settingsData.global };
      if (!$("#settingsScrim").classList.contains("hidden")) paintSettings();
    }
    return;
  }
  const name = S.boot.workspaces.find((w) => w.id === ev.w)?.name || "another desk";
  if (ev.t === "toast") {
    toast(`[${name}] ${ev.text}`, ev.kind === "error" ? "error" : ev.kind === "warning" ? "" : "info");
  } else if (ev.t === "fired") {
    // a desk emptied of its assistant's work, somewhere else in the browser: say it, and let that desk's own tab repaint it
    toast(`[${name}] the assistant was fired — their papers, memos and shelf were destroyed`, "info");
  } else if (ev.t === "memo") {
    if (ev.phase === "add") {
      st[ev.w] = "unread"; // the switcher dot: papers there that nobody has read
      toast(`[${name}] ${memoNews(ev.memo)}`, "info");
      loadBoot().then(syncTrayBadge).catch(() => {}); // and the out-tray gained a row
    }
  } else if (ev.t === "tray-read") {
    /* the tray's sweep took that desk's rows at once: its dot cannot keep standing if the sweep read every
       memo, and an undo puts the dot back on the desk this tab is only watching from the corner */
    if (ev.phase === "unread") { if ((ev.memos || []).length) st[ev.w] = "unread"; }
    else if (st[ev.w] === "unread") delete st[ev.w];
    loadBoot().then(syncTrayBadge).catch(() => {});
  } else if (ev.t === "marks") {
    // a pen went onto a desk this tab is not looking at: the tray's number is the only thing to update
    loadBoot().then(syncTrayBadge).catch(() => {});
  } else if (ev.t === "question") {
    toast(`the assistant at “${name}” is waiting for an answer`, "info");
    loadBoot().then(syncTrayBadge).catch(() => {}); // a question is a row in the tray the moment it exists
  } else if (ev.t === "attention") {
    // the desk that needs the human may be one this tab has never opened: keep its dot honest
    loadBoot().then(syncTrayBadge).catch(() => {});
    st[ev.w] = ev.need === "question" ? "asking" : ev.need === "error" ? "error" : st[ev.w] || "unread";
    if (ev.w !== S.wsId) toast(`[${name}] ${ev.headline || "it needs you"}`, ev.need === "error" ? "error" : "info");
  } else if (ev.t === "attention-clear") {
    if (st[ev.w] === "asking" || st[ev.w] === "error") delete st[ev.w];
  } else if (ev.t === "agent" && ev.state === "idle" && prev === "working" && !S.ledgerSeen) {
    legacyKnock(ev.w, "");
  }
}

/* ---------------- fresh paper: the five-second shake ----------------
   Every paper the assistant leaves on the desk announces itself for five seconds. The mark
   cannot live on the DOM node: renderStacks() rebuilds every sheet from scratch on the next SSE
   event, which would cut a 5s animation off a second in. So the mark lives in S.fresh as a
   deadline, sheetCard()/memoSheet() read it while building, and one timer takes the class off
   the live nodes when the time is up. */
const FRESH_MS = 5000;
let freshTimer = null;

/* key = a sheet's data-id, or a memo sheet's element id (memo-<turn>) */
const freshNode = (key) =>
  String(key).startsWith("memo-")
    ? document.getElementById(String(key)) || document.querySelector(`.sheet.group[data-fresh-for="${CSS.escape(String(key))}"]`)
    : document.querySelector(`.sheet[data-id="${CSS.escape(String(key))}"], .sheet.group[data-fresh-for="${CSS.escape(String(key))}"]`);
const isFresh = (key) => (S.fresh.get(key) || 0) > Date.now();

/* One door for a sheet arriving on the desk: put it on the pile, and if the assistant wrote it
   (source "agent"; a human drop is "user") start the shake while the node renderStacks() just
   built is still the node on the desk. */
function placeSheet(item) {
  if (!S.items.some((x) => x.id === item.id)) S.items.push(item);
  // The freshness is stamped BEFORE the paint, so a folded group's cover can wear the shake in its
  // papers' place — the announcement must survive the pile being shut.
  if (item.source === "agent") S.fresh.set(item.id, Date.now() + FRESH_MS);
  else openDossierFor(item); // the human's own hand always lands on an open file
  // the shake reads the node the rebuild just built, so it rides inside the coalesced frame —
  // a sweep can land dozens of papers in one burst, and they announce themselves after one paint
  renderStacksSoon(item.source === "agent" ? () => { shakeFresh(item.id); clearFresh(); } : null);
}

/* A folded dossier keeps no sheets on the desk — which is exactly why an arrival has to lift its own
   cover. The human put this sheet there a second ago; a desk that filed it out of sight the moment they
   turned around would be hiding the one thing they just did. So a placement by the human's own hand opens
   its dossier and overrules the remembered fold for that one file; every other dossier keeps the shape the
   human left it in. (The assistant's papers do the opposite on purpose: fresh paper there shakes its cover
   rather than unfolding a pile the human shut — that work is announced, not sprung open.) */
function openDossierFor(item) {
  const stack = stackOfKind(item.kind);
  if (stack === "agent") return;
  try {
    localStorage.setItem(PAPERS_FOLD_KEY, JSON.stringify({ ...paperFoldMap(), [`${S.wsId || "desk"}|kind:${stack}`]: true }));
  } catch {}
}

/* Shake whichever node the desk just built for this key: the sheet itself, or — folded group — the
   cover that stands for it. */
function shakeFresh(key) {
  const n = freshNode(key);
  if (!n) return false;
  n.classList.remove("fresh");
  void n.offsetWidth; // restart the animation from the top if it was already running
  n.classList.add("fresh");
  return true;
}

function markFresh(key) {
  S.fresh.set(key, Date.now() + FRESH_MS);
  shakeFresh(key);
  clearFresh();
}

function clearFresh() {
  const now = Date.now();
  let next = Infinity;
  for (const [key, until] of S.fresh) {
    if (until > now) { next = Math.min(next, until); continue; }
    S.fresh.delete(key);
    freshNode(key)?.classList.remove("fresh");
  }
  clearTimeout(freshTimer);
  if (next !== Infinity) freshTimer = setTimeout(clearFresh, next - now + 120);
}

/* live streaming bubble */
const BUBBLE_LIVE_CAP = 20000; // characters painted in the bubble while live — the trace's own trim
function streamDelta(d) {
  if (!d) return; // a block's edge is not a character
  if (!S.streaming) { S.streaming = true; S.bubbleText = ""; }
  S.bubbleText += d;
  inkBubbleSoon();
}
/* One repaint a frame — the deal the side chat (inkChatSoon) and the trace's scroll already have.
   mdToHtml plus a full innerHTML rebuild over a growing answer is not something to redo for every
   delta: on a long final reply that is thousands of whole-bubble re-renders on the main thread and
   the window stops answering exactly while the answer is being written. Every character still
   lands in S.bubbleText the moment it arrives; only the paint is batched, and the settled sayEnd
   paints once, outside this. */
let bubbleFrame = 0;
function inkBubbleSoon() {
  if (bubbleFrame) return;
  bubbleFrame = requestAnimationFrame(() => {
    bubbleFrame = 0;
    if (!S.streaming) return; // the turn settled while the frame waited — the settled paint already happened
    showBubble(S.bubbleText, true);
  });
}
function showBubble(text, live) {
  const b = $("#bubble");
  if (!text) { b.classList.add("hidden"); return; }
  if (S.bubbleCollapsed) return; // folded away by an avatar click — keep collecting, don't force it open
  b.classList.remove("hidden");
  // a streamed answer past the cap paints its opening and stops growing mid-bubble; the settled
  // copy that replaces it at sayEnd is whole, whatever its length
  const shown = live && text.length > BUBBLE_LIVE_CAP ? text.slice(0, BUBBLE_LIVE_CAP) + "\n\n…" : text;
  b.innerHTML = mdToHtml(shown) + (live ? '<span class="caret"></span>' : "");
  if (live) b.scrollTop = b.scrollHeight;
}
function closeBubbleLive() { S.streaming = false; }

/* ---------------- the avatar folds the reply away ----------------
   Clicking the assistant's avatar hides their current answer; a click on the
   avatar again brings it back. A new turn always re-opens it. */
$("#avatar").addEventListener("click", () => {
  S.bubbleCollapsed = !S.bubbleCollapsed;
  $("#avatar").classList.toggle("folded", S.bubbleCollapsed);
  if (S.bubbleCollapsed) $("#bubble").classList.add("hidden");
  else if (S.bubbleText) showBubble(S.bubbleText, S.streaming);
});

    /* ---------------- native notifications ----------------
   A desk that needs the human writes that need down (the server's attention ledger) and the ledger
   is what this talks to — never the moment an event happened to fly past. The page's whole part in
   it is: keep the worker told which desk the human is looking at, forward what the stream says,
   and tell the truth in Settings about whether a knock can arrive.
   Posting is the service worker's job alone (public/sw.js + public/notify-core.js): one claim per
   (desk, need, seq) there is what keeps three open tabs from raising three banners, and the page's
   old `new Notification(...)` fallback is gone — it was the path that failed with no sound and no
   message. Clicking a banner focuses (or opens) a DeskWork tab and lands it on the desk, at the
   memo or the question that asked. */
let notifReg = null;
let NC = null; // notify-core: shared with the worker. The page stays a plain script, so it is a dynamic import
let swHeard = false; // the worker is registered AND answered the handshake
let swNote = localStorage.getItem("deskwork.notify.sw") ? (JSON.parse(localStorage.getItem("deskwork.notify.sw")).why || "") : "";
const swPending = new Map(); // reply type -> [resolve]: the few asks that need an answer

const deskName = (id) => S.boot?.workspaces?.find((w) => w.id === id)?.name || "a desk";
const notifyPrefOn = () => localStorage.getItem("deskwork.notify") !== "off";
const notifyPrivate = () => localStorage.getItem("deskwork.notifyPrivate") === "on";
const notifyPrefs = () => ({ priv: notifyPrivate(), muted: !notifyPrefOn() });
const notifyCan = () => "Notification" in window;

async function loadNotifyCore() {
  if (!NC) { try { NC = await import("./notify-core.js"); } catch { NC = null; } }
  return NC;
}

/* What this browser decided last, so "did it fail?" has an answer on the page. */
function notifyLast(why) {
  try { localStorage.setItem("deskwork.notify.last", JSON.stringify({ at: Date.now(), why: String(why || "") })); } catch {}
}
/* The worker's state outlives the last knock that happened to mention it, so it is kept apart:
   "the worker is not running" is the fact a human needs even after ten other reasons have scrolled
   past it in the log. */
function notifySw(why) {
  swNote = String(why || "");
  try { localStorage.setItem("deskwork.notify.sw", JSON.stringify({ at: Date.now(), why: swNote })); } catch {}
}
function notifyLastRead() {
  try { return JSON.parse(localStorage.getItem("deskwork.notify.last") || "null"); } catch { return null; }
}

/* The page is the only one who knows where the human is looking, and the worker is the only one who
   decides whether that means silence. So every desk switch, focus, blur and tab-hide says so. */
function swTell(msg) {
  const w = notifReg?.active;
  if (!w) return false;
  try { w.postMessage({ ...msg, prefs: notifyPrefs() }); } catch { return false; }
  return true;
}
function reportPresence() { swTell({ type: "presence", desk: S.wsId, visible: !document.hidden, focused: document.hasFocus() }); }
function pushNotifyPrefs() { swTell({ type: "prefs", prefs: notifyPrefs() }); }
function swAsk(msg, replyType, ms = 2500) {
  if (!swTell(msg)) return Promise.resolve(null);
  return new Promise((res) => {
    const to = setTimeout(() => { swPending.delete(replyType); res(null); }, ms);
    swPending.set(replyType, (v) => { clearTimeout(to); swPending.delete(replyType); res(v); });
  });
}

/* Ask for permission the way a browser forgives: one sentence, a click behind it, a hard cap of
   two asks per browser. Chrome's prompt does not require the gesture, but asking without one is how
   a site earns Chrome's quiet auto-block — and this profile already carries that bookkeeping. */
const ASK_CAP = 2;
const askCount = () => Number(localStorage.getItem("deskwork.notifyAsk") || 0) || 0;
async function ensureNotifyPermission(reason) {
  if (!notifyCan()) return "unsupported";
  if (Notification.permission === "granted") return "granted";
  if (Notification.permission === "denied") { notifyLast(`the browser is blocking knocks (${reason})`); return "denied"; }
  if (askCount() >= ASK_CAP) return "asked-out";
  localStorage.setItem("deskwork.notifyAsk", String(askCount() + 1));
  let p = null;
  try { p = await Notification.requestPermission(); } catch { notifyLast(`the browser refused to even ask (${reason})`); return "failed"; }
  notifyLast(`permission is now ${p} (${reason})`);
  refreshNotifyHint();
  renderNotifyPrimer();
  return p;
}

/* A knock is the worker's to post. The page only forwards the need, and asks for permission first
   if the browser has never been asked. */
async function notifyNeed(rec) {
  if (!rec || !rec.need) return null;
  await loadNotifyCore();
  if (!notifyCan()) { notifyLast("this browser cannot show system notifications"); return null; }
  if (!notifyPrefOn()) return null; // muted here: the ledger still stands, no sound is asked for
  if (!swHeard) { notifyLast("the DeskWork worker is not running — nothing can knock"); return null; }
  /* A need is not a licence to ask. A desk wanting the human is exactly what the sentence under the
     top bar is for — the ask stays a question with a button behind it, and the ledger holds the need
     open until the browser has agreed to hear about it. */
  if (Notification.permission === "default") { notifyLast("nothing asked yet — the sentence under the bar is the ask"); refreshNotifyHint(); return null; }
  return swAsk({ type: "attention", rec }, "attention-ack", 4000);
}

/* The worker's claim mirror, kept where a human (and a probe) can read it: what this browser has
   already announced about what desk, and when. */
function mirrorClaim(key) {
  if (!key) return;
  let list = [];
  try { list = JSON.parse(localStorage.getItem("deskwork.claims") || "[]"); } catch {}
  if (!Array.isArray(list)) list = [];
  if (list.some((c) => c && c.key === key)) return; // the worker also broadcasts this claim; say it once
  list.push({ key, at: Date.now() });
  try { localStorage.setItem("deskwork.claims", JSON.stringify(list.slice(-200))); } catch {}
}

/* Catch-up: the listener was asleep and the desks went on needing things. One banner per desk,
   oldest need first, three at most — then one honest line about the rest, never a storm. */
async function catchupNotify() {
  if (!notifyCan() || !notifyPrefOn() || !swHeard) return;
  await loadNotifyCore();
  const recs = [];
  for (const w of S.boot?.workspaces || []) {
    const a = w.attention;
    if (a && a.need) recs.push({ ws: w.id, need: a.need, seq: a.seq, turn: a.turn ?? null, questionId: a.questionId ?? null, headline: a.headline || "", at: a.at ?? null });
  }
  if (!recs.length) return;
  if (Notification.permission === "default") { refreshNotifyHint(); return; } // the sentence, not a prompt — see notifyNeed
  swTell({ type: "catchup", recs });
}

/* A banner is a count on the icon where the platform allows one, and a number in the tab title
   where it does not. Both come from the same count: how many desks are waiting right now. */
const BASE_TITLE = document.title;
function waitingCount() {
  return Object.values(S.attention || {}).filter((a) => a && a.need).length;
}
function updateBadge() {
  const n = waitingCount();
  document.title = n > 0 ? `(${n}) DeskWork — ${n} desk${n === 1 ? "" : "s"} waiting` : BASE_TITLE;
  swTell({ type: "badge", count: n });
}

/* Settings' "Knock now": the same road a real need travels, and the outcome it came back with —
   never an intention. macOS can swallow a banner for reasons no page can see, so the words say
   what was proven and what was not. */
async function knockNow() {
  const out = $("#notifyKnock");
  out.textContent = "knocking…";
  if (!notifyCan()) {
    out.textContent = "not attempted — this browser cannot show system notifications (use Chrome, or install DeskWork as an app)";
    return;
  }
  if (Notification.permission === "default") await ensureNotifyPermission("the test knock");
  if (Notification.permission !== "granted") {
    out.textContent = `not attempted (permission: ${Notification.permission})`;
    reportNotify({ outcome: "not attempted", why: `permission: ${Notification.permission}`, need: "test" });
    return;
  }
  if (!notifyPrefOn()) {
    out.textContent = "not attempted — knocks are unticked in this browser";
    return;
  }
  if (!swHeard) {
    out.textContent = "the worker was not running — starting it again…";
    await initNotify();
  }
  if (!swHeard) {
    const why = notifyLastRead()?.why || "no DeskWork worker is running in this browser";
    out.textContent = `not attempted — ${why}`;
    return;
  }
  const ack = await swAsk({ type: "knock" }, "knock-ack", 5000);
  if (!ack) { out.textContent = "no answer from the worker — it is there but not replying"; return; }
  if (!ack.posted) { out.textContent = `not posted — ${ack.why || "unknown reason"}`; return; }
  /* Chrome keeps the notification in its own list whether or not macOS ever puts it on screen, so
     this line may report what Chrome believes and what the human should go check — never what the
     screen is doing. */
  out.textContent = ack.verified
    ? "posted, and Chrome is still holding it — if it did not appear, macOS is filtering Google Chrome's notifications (System Settings › Notifications › Google Chrome, and any Focus)"
    : "posted, not confirmed visible — check System Settings › Notifications › Google Chrome, and Focus";
  renderNotifyLog(); // the evidence line under the buttons is the point of the exercise
}

function reportNotify(payload) {
  dwFetch("/api/notify/ping", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ from: "page", ...payload, perm: notifyCan() ? Notification.permission : "unsupported", swActive: swHeard, ua: navigator.userAgent }),
  }).catch(() => {});
}

/* ---------------- the worker: getting it up, and saying so when it is not ----------------
   Only the worker posts a banner (public/app-sw.js), and it has to be a *module* worker to share
   notify-core.js with this file — otherwise the two would drift on tag and claim key, which is how
   three tabs end up raising three banners. Two facts make this worth doing carefully:

   • a registration keeps the `type` it was born with, so re-registering the same URL as a module is
     a no-op; and
   • DeskWork used to register a plain-script worker at `/sw.js`, so on every browser that has run
     the older app that address is taken — and the browser's install-button / "app installed" state
     makes the situation look fine while nothing can knock.

   So this file lives at its own address, the retired one is unregistered on the way past, and the
   worker is *asked* whether it answers before anything on this page claims to be able to make a
   sound. A silent swHeard=false is the bug this whole function exists to kill. */
const SW_URL = "/app-sw.js";
const retiredWorker = (url) => /\/(sw|notify-worker)\.js(\?|$)/.test(String(url || ""));

async function retireRetiredWorkers() {
  if (!("serviceWorker" in navigator)) return 0;
  let gone = 0;
  let list = [];
  try { list = await navigator.serviceWorker.getRegistrations(); } catch { return 0; }
  for (const r of list) {
    const src = r.active?.scriptURL || r.waiting?.scriptURL || r.installing?.scriptURL || r.scope;
    if (!retiredWorker(src)) continue;
    try { if (await r.unregister()) gone++; } catch { /* it will die on its own next update */ }
  }
  return gone;
}

/* Ask, do not assume: the worker replies `module:true` only if notify-core imported cleanly. */
function askWorkerIsModule(reg, { tries = 24, gap = 250 } = {}) {
  return new Promise((res) => {
    let n = 0;
    const on = (e) => {
      if (e.data?.type !== "sw-pong") return;
      finish(!!e.data.module);
    };
    const finish = (v) => {
      clearTimeout(tick);
      navigator.serviceWorker.removeEventListener("message", on);
      res(v);
    };
    const tick = setInterval(() => {
      const w = reg?.active || reg?.waiting || reg?.installing;
      if (reg?.active) { try { reg.active.postMessage({ type: "hello", token: window.dwToken }); } catch { /* mid-replacement */ } }
      if (++n >= tries) finish(false);
    }, gap);
    navigator.serviceWorker.addEventListener("message", on);
  });
}

const withTimeout = (p, ms, tag) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${tag} timed out`)), ms))]);

async function initNotify() {
  if (!("serviceWorker" in navigator)) {
    swHeard = false;
    notifySw("this browser has no service worker, so nothing can post a notification");
    refreshNotifyHint();
    renderNotifyPrimer();
    return;
  }
  await loadNotifyCore();
  const retired = await retireRetiredWorkers();
  let why = "";
  let reg = null;
  try {
    reg = await withTimeout(navigator.serviceWorker.register(SW_URL, { type: "module" }), 8000, "registering the DeskWork worker");
  } catch (e) {
    why = `registering ${SW_URL} failed: ${e.message || e}`;
  }
  if (reg) {
    try { await withTimeout(navigator.serviceWorker.ready, 4000, "waiting for the worker").catch(() => {}); } catch { /* polled below anyway */ }
    if (!(await askWorkerIsModule(reg))) {
      // something at that address is alive but not the module worker — start it over once
      await retireRetiredWorkers();
      try { await reg.unregister(); } catch { /* ignore */ }
      reg = null;
      why = "the worker registered but never answered as a module worker";
      try {
        const again = await withTimeout(navigator.serviceWorker.register(SW_URL, { type: "module" }), 8000, "re-registering the DeskWork worker");
        if (await askWorkerIsModule(again)) { reg = again; why = ""; }
      } catch (e) { why = `re-registering ${SW_URL} failed: ${e.message || e}`; }
    }
  }
  notifReg = reg;
  swHeard = !!reg && !why;
  notifySw(swHeard
    ? `the worker is listening${retired ? `, retired ${retired} old registration${retired === 1 ? "" : "s"} on the way past` : ""}`
    : why);
  if (!swHeard) reportNotify({ outcome: "worker down", why, need: "worker" });
  pushNotifyPrefs();
  reportPresence();
  refreshNotifyHint();
  renderNotifyPrimer();
}

document.addEventListener("visibilitychange", () => {
  reportPresence();
  if (document.hidden) return;
  catchupNotify();
  if (!swHeard) initNotify().then(() => catchupNotify()); // a worker that failed once gets another chance in peace
});
window.addEventListener("focus", reportPresence);
window.addEventListener("blur", reportPresence);

/* Where a click on a banner sends a human: the desk, and the paper on it. */
function showAsk(id) {
  /* A review is a different card, so its banner carries a prefixed id and lands on the modal rather
     than on a question rail that will never hold it. */
  if (String(id || "").startsWith("review:")) {
    const rid = String(id).slice(7);
    const open = S.assumptions?.open;
    if (open && open.id === rid && !reviewShown()) openReview(open);
    else if (!open || open.id !== rid) fetchAssumptions().then((a) => { if (a.open?.id === rid) openReview(a.open); }).catch(() => {});
    return;
  }
  requestAnimationFrame(() => {
    const card = document.querySelector(`.qcard[data-qid="${CSS.escape(String(id))}"]`) || document.querySelector(".qcard");
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.classList.add("fresh");
    setTimeout(() => card.classList.remove("fresh"), FRESH_MS);
    const opt = card.querySelector(".opts .opt") || card.querySelector("input");
    opt?.focus();
  });
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", async (e) => {
    const d = e.data || {};
    /* The worker runs with nobody looking, so it cannot read the page's meta tag; when it needs the
       token it asks the first window it can find, and this is the answer. */
    if (d.type === "token?") { try { e.ports?.[0]?.postMessage({ token: window.dwToken }); } catch { /* the tab is gone */ } return; }
    /* The claim mirror first, whatever else this reply also is: it is the browser's memory of what
       it already announced, and a banner answered to one tab must not be raised again by another. */
    if (d.type === "claims" && Array.isArray(d.claims)) { try { localStorage.setItem("deskwork.claims", JSON.stringify(d.claims.slice(-200))); } catch {} }
    if (d.type === "attention-ack") { mirrorClaim(d.key); if (d.why) notifyLast(d.why); }
    const pending = swPending.get(d.type);
    if (pending) { pending(d); return; }
    if (d.type !== "open-desk" || !d.desk) return;
    if (!S.boot.workspaces.some((w) => w.id === d.desk)) return;
    if (d.desk !== S.wsId) await useDesk(d.desk);
    if (d.memo) showMemo(d.memo); // land on the memo that woke the human up
    if (d.ask) showAsk(d.ask); // …or on the question that is holding a turn
  });
}

/* ---------------- the one sentence that asks ----------------
   Chrome's prompt is the browser's, and it remembers: a site that nags gets auto-blocked and, on a
   profile like this one, quietly reset. So the ask is a sentence with a click behind it, shown only
   while the permission is still `default`, and capped at two per browser. */
function renderNotifyPrimer() {
  const bar = $("#notifyPrimer");
  if (!bar) return;
  const want = notifyCan() && Notification.permission === "default" && askCount() < ASK_CAP && notifyPrefOn();
  bar.classList.toggle("hidden", !want);
}

/* A server with no ledger (an older app on the same machine) cannot tell us what a desk is waiting
   on; the bare "a turn ended" is all it has, deduped by the coarse bucket this used before the
   ledger existed. The moment the server says `attention`, none of this runs. */
$("#primerYes")?.addEventListener("click", async () => {
  const p = await ensureNotifyPermission("the primer");
  if (p === "granted") {
    localStorage.setItem("deskwork.notify", "on");
    pushNotifyPrefs();
    toast("the browser will knock when a desk needs you and you are somewhere else", "info");
    catchupNotify(); // whatever waited while nobody was listening, said out loud now
  } else if (p === "denied") toast("the browser says these stay blocked — the Settings row names where to unblock it", "error");
});
$("#primerNo")?.addEventListener("click", () => {
  localStorage.setItem("deskwork.notifyAsk", String(ASK_CAP)); // declined: the sentence does not come back
  renderNotifyPrimer();
});

function legacyKnock(wsId, headline) {
  if (S.ledgerSeen) return;
  notifyNeed({
    ws: wsId, need: "turn", seq: `legacy-${Math.floor(Date.now() / 3000)}`, turn: null, questionId: null,
    headline: String(headline || "the assistant finished a turn"), at: Date.now(),
  });
}

/* Settings' knock log: the last things this browser and the worker tried, from the server's own
   memory. The answer to "did it fail, or did macOS swallow it?" — for the half macOS lets us see. */
async function renderNotifyLog() {
  const box = $("#notifyLog");
  if (!box) return;
  let data = null;
  try {
    data = await api("/api/notify/log");
  } catch (e) {
    box.textContent = e.missingRoute
      ? "this server is older than the page — restart DeskWork to see the knock log"
      : `the server would not answer: ${e.message}`;
    return;
  }
  const log = (data.log || []).slice().reverse().slice(0, 8);
  box.textContent = "";
  if (!log.length) { box.textContent = "nothing has tried to knock since the server started"; return; }
  for (const r of log) {
    box.append(el("div", "nl",
      `${fmtTime(r.at)} · ${r.outcome}${r.ws ? ` · ${deskName(r.ws)}` : ""}${r.need ? ` · ${r.need}` : ""}${r.why ? ` — ${r.why}` : ""}`));
  }
}

/* ---------------- questions ---------------- */
function renderQuestions() {
  const host = $("#questions");
  host.innerHTML = "";
  for (const [id, q] of S.questions) {
    const card = el("div", "qcard");
    card.dataset.qid = id; // a clicked banner names the question it was answering
    card.append(el("div", "tape", "THE ASSISTANT ASKS"));
    const x = el("button", "x", "✕");
    x.title = "dismiss — the assistant will use its best judgment";
    x.addEventListener("click", () => answer(id, null, true));
    card.append(x);
    card.append(el("div", "q", q.title));
    if (q.options?.length) {
      const row = el("div", "opts");
      for (const opt of q.options) {
        const b = el("button", "opt", opt);
        b.addEventListener("click", () => answer(id, opt, false));
        row.append(b);
      }
      card.append(row);
    }
    const free = el("div", "free");
    const inp = el("input");
    inp.placeholder = q.options?.length ? "…or type your own answer" : "type your answer";
    const send = el("button", null, "send");
    const submit = () => { const v = inp.value.trim(); if (v) answer(id, v, false); };
    send.addEventListener("click", submit);
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
    free.append(inp, send);
    card.append(free);
    host.append(card);
  }
}
async function answer(id, value, cancelled) {
  S.questions.delete(id);
  renderQuestions();
  renderPill();
  try { await api("/api/agent/answer", "POST", { id, value, cancelled }); } catch (e) { toast(`answer failed: ${e.message}`, "error"); }
}

/* ---------------- trace drawer ---------------- */
const TRACE_WHO = {
  you: "you", steer: "you*", say: "waka", think: "thinking", tool: "tool", status: "note",
  ask: "ask", answer: "answer", question: "ask", "question-answered": "answer", plan: "plan", artifact: "paper", raw: "raw",
};
function filterHas(t) {
  const f = S.traceFilter;
  if (f === "all") return true;
  if (f === "text") return ["you", "steer", "say", "ask", "answer", "question", "question-answered"].includes(t);
  if (f === "tool") return ["tool", "plan", "artifact", "status"].includes(t);
  if (f === "think") return t === "think";
  return true;
}
/* One row's skeleton — the same shape for a written-down entry and for a live one. */
function traceRow(t, ts, cls = "") {
  const row = el("div", `te ${t}${cls}`);
  row.append(el("span", "ts", fmtTime(ts || Date.now())));
  row.append(el("span", "who", TRACE_WHO[t] || t));
  const body = el("div", "body");
  row.append(body);
  return { row, body };
}

/* ---------------- following the ink: one measurement, one way back ----------------
   "Is the human at the bottom?" used to be measured by hand at four call sites with two different
   slacks, and none of them had an answer for the one who was not — the log just grew underneath,
   with no word about how much and no way down but dragging. One slack and one follower now, and the
   drawer admits what it is missing. The side chat got the same follower: a pane that scrolls away
   from under you deserves the same three behaviours wherever it appears. */
const SCROLL_SLACK = 120; // px of room still counted as "at the bottom"
const atBottom = (host) => host.scrollHeight - host.scrollTop - host.clientHeight <= SCROLL_SLACK;
const elOf = (x) => (typeof x === "string" ? $(x) : x); // a follower takes a selector or a live element

function makeFollower(hostSel, btnSel) {
  const f = {
    host: () => elOf(hostSel),
    btn: () => elOf(btnSel),
    follow: true,
    missed: 0,
    paint() {
      const b = f.btn();
      if (!b) return;
      const show = !f.follow && f.missed > 0;
      b.classList.toggle("hidden", !show);
      if (show) b.textContent = f.missed > 99 ? "↓ 99+ new" : `↓ ${f.missed} new`;
    },
    /* The way back down. A long jump is instant on purpose: gliding 4000px is a delay pretending to
       be a courtesy, and a human who asked for the newest line wants to be stood on it already. */
    jump() {
      const host = f.host();
      f.follow = true;
      f.missed = 0;
      const far = host.scrollHeight - host.scrollTop > host.clientHeight * 2;
      host.scrollTo({ top: host.scrollHeight, behavior: far ? "auto" : "smooth" });
      f.paint();
    },
    /* What an arriving row costs the view: follow it and the newest line is on screen; don't, and
       the row is paid for in the count instead. */
    landed() {
      const host = f.host();
      if (f.follow) host.scrollTop = host.scrollHeight;
      else {
        f.missed++;
        f.paint();
      }
    },
    keep() { // ink still landing inside the newest row
      const host = f.host();
      if (f.follow) host.scrollTop = host.scrollHeight;
    },
    /* Position is the whole story: a wheel, a drag, a keyboard or a jump all arrive here, so there
       is nothing per-input to special-case — and a scroll that ends at the bottom re-arms the follow
       by being at the bottom, which is also why the button vanishes when the human scrolls down. */
    onScroll() {
      const at = atBottom(f.host());
      if (at === f.follow && (at || f.missed === 0)) return;
      f.follow = at;
      if (at) f.missed = 0;
      f.paint();
    },
    reset() {
      f.follow = true;
      f.missed = 0;
      f.paint();
    },
  };
  return f;
}

/* Wire it: the button, the scroll position, and the keyboard. `tabindex` is on both panes in the
   markup, which is what makes End and ⌘↓ mean anything to them at all. */
function wireFollower(f, hostSel, btnSel) {
  const host = elOf(hostSel);
  elOf(btnSel).addEventListener("click", () => f.jump());
  host.addEventListener("scroll", () => f.onScroll());
  host.addEventListener("keydown", (e) => {
    if (e.key === "End" || (e.key === "ArrowDown" && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      f.jump();
    }
  });
}

/* ---------------- the live rows: the assistant's writing, inked as it is written ----------------
   A row used to appear only once its step was over, so a two-minute think looked like a hung
   tab. The bridge streams every block of the reply and of the reasoning; each block opens its
   row the moment it starts and the characters arrive in it. The settled copy from message_end
   is authoritative (rpc.md), so it replaces the streamed ink instead of adding a second row.
   None of this touches disk: a token is not an event worth a line in trace.jsonl, a finished
   block is, and that is what the server already traces. */
const liveRows = new Map(); // "say:<turn>:<block>" | "think:<turn>:<block>" -> {row, body, node, caret, text}
const LIVE_CAP = 20000; // characters inked into one row; the stored entry keeps the whole block
let liveScroll = 0; // however many deltas arrive in a second, the drawer is scrolled once a frame
const traceGoes = makeFollower("#trace", "#btnTraceBottom");
wireFollower(traceGoes, "#trace", "#btnTraceBottom");

// pi restarts contentIndex with every message of a turn, so a block is only unique with its message
const liveKey = (kind, i, g) => `${kind}:${g ?? 0}:${i ?? 0}`;

function openLive(kind, i, g) {
  const key = liveKey(kind, i, g);
  if (liveRows.has(key)) return liveRows.get(key);
  const rec = traceRow(kind, Date.now(), " live");
  const node = document.createTextNode("");
  const caret = el("span", "caret");
  rec.body.append(node, caret);
  rec.node = node;
  rec.caret = caret;
  rec.text = "";
  rec.kind = kind;
  if (filterHas(kind)) { // a filtered-out row still collects its ink, unseen, so nothing is lost by a chip
    const host = $("#trace");
    host.append(rec.row);
    trimTrace(host);
    traceGoes.landed();
  }
  liveRows.set(key, rec);
  return rec;
}

function inkLive(rec, delta) {
  if (!delta || rec.text.length >= LIVE_CAP) return;
  const room = LIVE_CAP - rec.text.length;
  rec.text += delta;
  rec.node.appendData(delta.length > room ? delta.slice(0, room) + " …" : delta);
  if (filterHas(rec.kind)) wantTraceScroll();
}

function wantTraceScroll() {
  if (liveScroll) return;
  liveScroll = requestAnimationFrame(() => {
    liveScroll = 0;
    // only the ink inside a row: whether the drawer follows at all is the follower's business
    traceGoes.keep();
  });
}

/* A block writing itself is over: the caret goes and the row stops looking live — but the row
   stays claimable, because message_end hands over the authoritative copy of that block (rpc.md)
   and it belongs in this row, not in a fresh one. */
function endBlock(key, finalText) {
  const rec = liveRows.get(key);
  if (!rec) return;
  if (typeof finalText === "string" && finalText.trim() && finalText !== rec.text) {
    rec.text = finalText.length > LIVE_CAP ? finalText.slice(0, LIVE_CAP) : finalText;
    rec.node.nodeValue = rec.text;
  }
  rec.caret.remove();
  rec.row.classList.remove("live");
}

function finishLive(key) {
  const rec = liveRows.get(key);
  if (!rec) return;
  liveRows.delete(key);
  rec.caret.remove(); // a row can be finished without ever having been ended (a message that
  rec.row.classList.remove("live"); // streamed no end event) — either way the caret comes off
  if (!rec.text) rec.row.remove(); // a block opened and never inked is not a row worth keeping
}

/* The settled block that message_end hands over belongs to the row already on the screen, not
   to a new one. Returns true when it was placed, so addTrace does not append a twin. Several
   blocks of one kind in one message keep their own ink — the copy is the two joined together. */
function settleLive(kind, text) {
  const keys = [...liveRows.keys()].filter((k) => k.startsWith(`${kind}:`));
  if (!keys.length) return false;
  const inked = keys.map((k) => liveRows.get(k)).filter((r) => r.text.trim());
  if (inked.length === 1 && typeof text === "string" && text.trim()) {
    const rec = inked[0];
    rec.text = text.length > LIVE_CAP ? text.slice(0, LIVE_CAP) : text;
    rec.node.nodeValue = rec.text;
  }
  for (const k of keys) finishLive(k);
  return true;
}

/* A turn that ended, a tab that joined mid-block, a desk that was cleared: no row is left with
   its caret blinking and nothing more ever arriving for it. */
function closeAllLive() {
  for (const key of [...liveRows.keys()]) { endBlock(key, null); finishLive(key); }
}

function resetTrace() {
  closeAllLive();
  toolRows.clear();
  cancelAnimationFrame(liveScroll);
  liveScroll = 0;
  $("#trace").innerHTML = "";
  // a repainted log is a fresh read: it follows, and it has nothing to confess about the last one
  traceGoes.reset();
}

/* One streamed block: k says reasoning or answer, ph marks the block's edges, i is pi's
   contentIndex (one message can hold several blocks), d is the ink. */
function traceStream(ev) {
  const kind = ev.k === "think" ? "think" : "say";
  const key = liveKey(kind, ev.i, ev.g);
  if (ev.ph === "open") openLive(kind, ev.i, ev.g);
  else if (ev.ph === "end") endBlock(key, ev.e);
  if (ev.d) inkLive(liveRows.get(key) || openLive(kind, ev.i, ev.g), ev.d);
  // and the line beside the gears follows the pen: reasoning is not a tool call
  const phase = kind === "think" ? "think" : "say";
  if (S.streamPhase !== phase) {
    S.streamPhase = phase;
    renderPill();
  }
}

/* One row per tool call, not two: the row its "…" opens is the row its "✓" lands on, with how
   long the call took. A call answering itself as a fresh line was the same piecemeal problem. */
const toolRows = new Map(); // tool call id -> {row, body, startedAt}

function trimTrace(host) {
  while (host.childElementCount > 700) host.firstElementChild.remove();
  for (const [k, rec] of liveRows) if (!rec.row.isConnected) liveRows.delete(k); // trimmed away mid-block
}
function toolLine(rec, e) {
  const b = rec.body;
  b.textContent = "";
  b.append(el("span", "args", `${e.name} ${e.args || ""}`));
  if (e.phase === "end") {
    b.append(document.createTextNode(e.isError ? " ✗" : " ✓"));
    const ms = e.ts && rec.startedAt ? e.ts - rec.startedAt : 0;
    if (ms > 40) b.append(el("span", "dur", ` ${ms < 10000 ? (ms / 1000).toFixed(1) + "s" : `${Math.round(ms / 1000)}s`}`));
    if (e.preview) b.append(el("div", "", "→ " + e.preview.slice(0, 300)));
    if (e.raw && Object.keys(e.raw).length) {
      const det = el("details");
      det.append(el("summary", "", "args"));
      const pre = document.createElement("pre");
      pre.textContent = JSON.stringify(e.raw, null, 1);
      det.append(pre);
      b.append(det);
    }
  } else {
    b.append(document.createTextNode(" …"));
    rec.startedAt = e.ts || Date.now();
  }
  rec.row.classList.toggle("err", !!e.isError);
  return rec;
}

function traceTool(e, host) {
  let rec = e.id ? toolRows.get(e.id) : null;
  const fresh = !rec || !rec.row.isConnected;
  if (fresh) {
    rec = traceRow("tool", e.ts, e.isError ? " err" : "");
    host.append(rec.row);
    if (e.id) toolRows.set(e.id, rec);
    trimTrace(host);
  } else if (e.phase !== "end" && rec.startedAt) {
    return; // an open seen twice (this tab and a state replay) must not re-open the line
  }
  toolLine(rec, e);
  if (fresh) traceGoes.landed();
  else traceGoes.keep(); // an answer landing in an open row can grow it
}

function addTrace(e) {
  if (!filterHas(e.t)) return;
  if ((e.t === "say" || e.t === "think") && settleLive(e.t, e.text)) return; // the row already carries it
  const host = $("#trace");
  if (e.t === "tool") return traceTool(e, host);
  const { row, body } = traceRow(e.t, e.ts, e.isError ? " err" : "");
  if (e.t === "plan") {
    const p = e.plan || e;
    body.textContent = (p.status ? p.status + " — " : "") + (p.items || []).map((i) => ({ pending: "☐", active: "▸", done: "☑" }[i.status] || "☐") + " " + i.label).join("   ");
  } else if (e.t === "ask" || e.t === "question") {
    body.textContent = (e.title || "") + (e.options?.length ? `  [${e.options.join(" / ")}]` : "");
  } else if (e.t === "question-answered") {
    body.textContent = "→ " + (e.value || "");
  } else if (e.t === "artifact") {
    body.textContent = `${e.item?.path || e.path || ""} — ${e.phase === "add" ? "new sheet placed" : "updated"}`;
  } else body.textContent = e.text ?? "";
  host.append(row);
  trimTrace(host);
  traceGoes.landed();
}
$("#btnTrace").addEventListener("click", () => {
  const opening = $("#drawer").classList.contains("hidden");
  $("#drawer").classList.toggle("hidden");
  // opened after the ink moved on without it: a log that follows the pen opens on the newest line
  if (opening) traceGoes.jump();
});
$("#btnDrawerClose").addEventListener("click", () => $("#drawer").classList.add("hidden"));
$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  S.traceFilter = b.dataset.f;
  document.querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", c === b));
  loadState();
});

/* Clearing traces is the desk's amnesia button: the assistant's own conversation with this desk
   is set aside and its session id rotated, so the next summoning starts with fresh context. This
   is the local mirror of that wipe — every view fed by the forgotten memory goes empty: the log,
   the clipboard the assistant pinned for itself, any question it had open. What the assistant
   *produced* is none of its business — sheets, findings, papers and memos all stay on the desk. */
function emptyMemoryViews() {
  resetTrace();
  S.plan = { status: "", items: [] };
  renderPlan();
  S.questions.clear();
  renderQuestions(); // an unanswered question died with the process — it can never be answered
  // the reply bubble is the forgotten conversation's last words — it goes with the memory
  S.bubbleText = "";
  S.streaming = false;
  S.bubbleCollapsed = false;
  $("#bubble").classList.add("hidden");
}
$("#btnTraceClear").addEventListener("click", async () => {
  const ok = await askModal(
    S.agentState === "working"
      ? "Clear this desk's traces? The assistant is mid-turn: it will be sent away and this turn's memo will not be written. Afterwards it remembers nothing of this desk, this log empties and the clipboard comes off. Sheets, findings and memos stay exactly where they are."
      : "Clear this desk's traces? The assistant will remember nothing of it when you summon them next, this log empties and the clipboard comes off. Sheets, findings and memos stay exactly where they are.",
    { ok: "clear them", danger: true },
  );
  if (!ok) return;
  try {
    const r = await api("/api/agent/clear-traces", "POST");
    emptyMemoryViews();
    toast(
      r.forgotten
        ? `the assistant forgot this desk — ${r.forgotten} conversation file${r.forgotten > 1 ? "s" : ""} set aside under server/pi-home/sessions-cleared`
        : "the assistant forgot this desk — the next summoning starts with fresh context",
      "info",
    );
  } catch (err) { toast(`could not clear the traces: ${err.message}`, "error"); }
});

/* Pruning is the gentler cousin of clearing: the conversation survives, but every tool call result
   older than the seven most recent is cut from what the assistant sees. The server answers before
   the assistant has finished tidying — the count arrives as its own toast from the extension, so
   this one only says the button was heard. A mid-turn assistant refuses: pruning under a running
   turn would pull results out from under it. */
$("#btnTracePrune").addEventListener("click", async () => {
  const ok = await askModal(
    "Prune tool call results? The assistant keeps the conversation, but every tool result older than the 7 most recent is cut from its context — it will no longer see what those tools returned.",
    { ok: "prune them" },
  );
  if (!ok) return;
  try {
    const r = await api("/api/agent/prune-tool-calls", "POST");
    if (!r.ok) return; // the refusal already arrived as its own toast
    toast("pruning tool call results — the assistant keeps the 7 most recent", "info");
  } catch (err) { toast(`could not prune tool calls: ${err.message}`, "error"); }
});

/* ---------------- firing the assistant ----------------
   Clearing traces makes the assistant forget; firing it also takes back what it made. It is the one
   action in this app that destroys paper instead of shelving it, which is why it is a separate
   button with its own confirm instead of a checkbox on the gentle one — and why the dialog does its
   counting on the server: the human is about to read numbers about work this tab may never have
   seen, so they come from the desk itself, the way a sweep names every file before it deletes any. */
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
// "a", "a and b", "a, b and c" — the dialog and the toast both read this list out loud
const andList = (a) => (a.length < 3 ? a.join(" and ") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);

/* One implementation, two hands on it: the drawer's header and the note box's own row. Both read the
   same inventory and put up the same counting dialog before anything burns, which is the whole reason
   the second button is allowed to exist next to Summon. */
async function fireAssistant() {
  let inv;
  try {
    inv = await api("/api/fire/inventory");
  } catch (err) {
    toast(`couldn't count what firing would destroy: ${err.message}`, "error");
    return;
  }
  const doomed = [
    inv.papers ? plural(inv.papers, "paper") : "",
    inv.leftovers ? `${plural(inv.leftovers, "unregistered file")} in the paper folders` : "",
    inv.memos ? plural(inv.memos, "turn memo") : "",
    inv.shelf ? plural(inv.shelf, "shelf sheet") : "",
  ].filter(Boolean);
  const midTurn = S.agentState === "working"
    ? "The assistant is mid-turn: they will be sent away and this turn's memo will not be written. "
    : "";
  const what = doomed.length
    ? `Fire ${ASSISTANT_NAME}? ${andList(doomed)} will be destroyed for good — not put on the shelf, and not recoverable from the app.`
    : `Fire ${ASSISTANT_NAME}? It has left no papers, memos or shelf sheets on this desk, so there is nothing here to destroy.`;
  const kept = inv.kept
    ? `Your own ${plural(inv.kept, "sheet")} ${inv.kept === 1 ? "stays" : "stay"} on the desk, and nothing in your folders is undone — files it changed there stay changed. `
    : "Nothing of yours is on this desk, and nothing in your folders is undone. ";
  const rest = kept
    + "The side chat is a different session and keeps its history.";
  if (!(await askModal(midTurn + what + " " + rest, { ok: "Burn!", danger: true }))) return;
  try {
    // the reply carries the same counts the events do; the events are what actually empty the views,
    // so that the tab which pressed the button and the tab that only watched get identical news
    await api("/api/agent/fire", "POST");
  } catch (err) {
    toast(`could not fire them: ${err.message}`, "error");
  }
}
$("#btnTraceFire").addEventListener("click", fireAssistant);
$("#btnPadFire").addEventListener("click", fireAssistant);

/* ---------------- the side chat ----------------
   A conversation with its own pi session and no part in the desk. Everything about this block is
   arranged so the chat cannot leak: its frames arrive under their own names and are handled here and
   nowhere else, its rows live in this panel, and its view state is cleared with the rest of the
   desk's views on a switch — it is never added to the trace, the papers, the pill, or the badges. */
const CHAT_WHO = { you: "you", waka: ASSISTANT_NAME, ask: "asked", answer: "your answer", error: "error", raw: "chat" };
const chatLive = new Map(); // say:<gen>:<block> -> {row, box, text, live} — the answer, being written
const chatGoes = makeFollower("#chatLog", "#btnChatBottom");
wireFollower(chatGoes, "#chatLog", "#btnChatBottom");

const chatVisible = () => !$("#chatpanel").classList.contains("hidden");

/* ---------------- the panel's width ----------------
   The desk is the point; this panel is a visitor beside it, so how much of the window it takes is the
   human's to decide. The number lives in localStorage — one measure per browser, the same way the lamp
   and the note box's fold are remembered — and is applied as one custom property on <html>, because two
   rules read it: the panel's own width, and the note box's need to stay out from under the panel while
   it stands (`body.chat-open #pad` in app.css). Clamped at both ends: never narrower than a readable
   column, never wider than the window minus a strip of desk. On a phone the panel is the whole window and
   the grip is not shown at all. */
const CHAT_W_KEY = "deskwork.chat.w"; // px as a plain number; absent = the default width
const CHAT_W_DEFAULT = 430; // whatever app.css gives the panel when no one has dragged it
const CHAT_W_MIN = 300; // narrower than this and an answer is a column of one-word lines
const CHAT_DESK_LEFT = 400; // what the note box needs to stay whole — the panel may not take the last of it
const chatWBounds = () => {
  const room = Math.max(220, window.innerWidth - CHAT_DESK_LEFT);
  const min = Math.min(CHAT_W_MIN, room);
  return { min, max: Math.max(min, room) };
};
const chatWStored = () => {
  const n = Number(localStorage.getItem(CHAT_W_KEY));
  return Number.isFinite(n) && n > 0 ? n : Math.min(CHAT_W_DEFAULT, window.innerWidth);
};
let chatW = 0; // the width actually on screen right now
function applyChatWidth(px, persist) {
  const b = chatWBounds();
  chatW = Math.round(Math.min(b.max, Math.max(b.min, px)));
  document.documentElement.style.setProperty("--chat-w", chatW + "px");
  const grip = $("#chatGrip");
  grip.setAttribute("aria-valuenow", String(chatW));
  grip.setAttribute("aria-valuemin", String(b.min));
  grip.setAttribute("aria-valuemax", String(b.max));
  grip.title = `Drag to change this panel's width (${chatW}px) · double-click puts it back at its default`;
  if (persist) { try { localStorage.setItem(CHAT_W_KEY, String(chatW)); } catch {} }
}
function resetChatWidth() {
  try { localStorage.removeItem(CHAT_W_KEY); } catch {}
  applyChatWidth(Math.min(CHAT_W_DEFAULT, window.innerWidth), false);
}
applyChatWidth(chatWStored(), false); // before the panel is ever opened, so it opens at the remembered size
window.addEventListener("resize", () => applyChatWidth(chatWStored(), false)); // re-clamp to the window, keep the human's number

/* the grip is the panel's left border, made grabbable. One pointer drag covers mouse, pen and touch; the
   width is derived from where the drag *started* rather than the pointer position, so grabbing the edge
   never makes the panel jump, and it is only written to localStorage when the drag lets go. */
const chatGrip = $("#chatGrip");
let chatDrag = null;
chatGrip.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  chatDrag = { id: e.pointerId, x: e.clientX, w: chatW };
  chatGrip.setPointerCapture(e.pointerId);
  document.body.classList.add("chat-resizing");
  e.preventDefault(); // no caret selection, no image-style drag of the edge
});
chatGrip.addEventListener("pointermove", (e) => {
  if (!chatDrag || e.pointerId !== chatDrag.id) return;
  applyChatWidth(chatDrag.w + (chatDrag.x - e.clientX), false); // anchored right: pulling left widens it
  if (libOpen()) placeLib(); // the panel moved under the popover: the library moves with it
});
function chatDragEnd(e) {
  if (!chatDrag || (e && e.pointerId !== chatDrag.id)) return;
  chatDrag = null;
  document.body.classList.remove("chat-resizing");
  applyChatWidth(chatW, true); // the width you stopped at is the width the next desk opens at
}
chatGrip.addEventListener("pointerup", chatDragEnd);
chatGrip.addEventListener("pointercancel", chatDragEnd);
chatGrip.addEventListener("lostpointercapture", chatDragEnd);
chatGrip.addEventListener("dblclick", () => { resetChatWidth(); toast("the side chat is back to its usual width", "info"); });
// a separator you can tab to must move with the keys too — ← widens it, the way dragging left does
chatGrip.addEventListener("keydown", (e) => {
  const step = e.shiftKey ? 96 : 24;
  if (e.key === "ArrowLeft") applyChatWidth(chatW + step, true);
  else if (e.key === "ArrowRight") applyChatWidth(chatW - step, true);
  else if (e.key === "Home") { resetChatWidth(); return; }
  else return;
  e.preventDefault();
});

function chatEmptyHint() {
  return el("div", "chatempty", "Nothing said yet. Ask it something, or send it to look something up — nothing here lands on the desk, and nothing here is remembered by the assistant sitting at it.");
}

function chatRow(role, text, ts) {
  const row = el("div", `chatrow ${role}`);
  row.append(el("span", "by", CHAT_WHO[role] || role));
  const said = el("div", "said");
  if (role === "waka") {
    const box = el("div", "md");
    box.innerHTML = mdToHtml(text || ""); // md.js escapes everything first; only patterns it generates survive
    said.append(box);
  } else said.textContent = text || "";
  row.append(said);
  if (ts) row.append(el("span", "when", fmtTime(ts)));
  return row;
}

function chatPaint(messages) {
  closeAllChatLive();
  const host = $("#chatLog");
  host.innerHTML = "";
  const list = messages || [];
  if (!list.length) host.append(chatEmptyHint());
  else for (const m of list) host.append(chatRow(CHAT_WHO[m.role] ? m.role : "raw", m.text, m.ts));
  chatGoes.reset();
  host.scrollTop = host.scrollHeight;
}

function chatAppendRow(role, text, ts) {
  const host = $("#chatLog");
  const hint = host.querySelector(".chatempty");
  if (hint) hint.remove();
  host.append(chatRow(role, text, ts));
  chatGoes.landed();
}

function renderChatState() {
  const working = S.chatState === "working";
  const pill = $("#chatState");
  pill.classList.toggle("working", working);
  pill.classList.toggle("idle", S.chatState === "idle");
  pill.classList.toggle("off", S.chatState === "off");
  $("#chatStateText").textContent = working
    ? chatStepText(S.chatActivity)
    : S.chatState === "idle" ? "ready" : "not seated";
  $("#btnChat").classList.toggle("working", working);
  $("#btnChat").classList.toggle("idle", S.chatState === "idle");
  $("#btnChatStop").classList.toggle("hidden", !working);
}

async function chatLoad() {
  try {
    const r = await api("/api/chat");
    S.chatState = r.state || "off";
    renderChatState();
    /* While ink is landing, the rows on screen ARE the conversation — the server's frames put them
       there — so a reload must not wipe them for a copy of the log that cannot know about the answer
       still being written. That used to be a rare race; folding the panel away mid-answer invites it,
       so the repaint waits for the block to close. */
    if (chatVisible() && !chatLive.size) chatPaint(r.messages);
    S.chatAsks.clear();
    for (const q of r.questions || []) S.chatAsks.set(q.id, q);
    renderChatAsks();
  } catch (e) {
    toast(`couldn't load the side chat: ${e.message}`, "error");
  }
}

/* The panel and the topbar's 💬 button are one control with two ends: the button takes the same lit
   face the other topbar toggles use while the panel stands, so "press me again to fold it away" is
   something you can see rather than something you have to be told. */
function setChatToggle(open) {
  const b = $("#btnChat");
  b.classList.toggle("on", open);
  b.setAttribute("aria-expanded", open ? "true" : "false");
  // while the panel stands, the note box centres itself in the desk that is left of it (see app.css)
  document.body.classList.toggle("chat-open", open);
}

function openChat() {
  $("#chatpanel").classList.remove("hidden");
  setChatToggle(true);
  chatLoad().then(() => chatGoes.jump());
  $("#chatText").focus?.();
}
function closeChat() {
  closeLib(); // a library anchored over the panel goes with it, rather than floating over the desk
  $("#chatpanel").classList.add("hidden");
  setChatToggle(false);
}

/* Folding the panel away is not leaving the conversation: the session, its log and any question it had
   open all stay exactly where they are. Say that out loud and hand the focus back to the button that
   reopens it — a control labelled like a door shutting is otherwise indistinguishable from one that
   throws the exchange away, which is what the destructive 🗑 next to it actually does. */
function collapseChat() {
  closeChat();
  $("#btnChat").focus?.();
  toast("side chat folded away, not forgotten — 💬 chat brings it back exactly as it was", "info");
}

/* a cleared panel is a cleared conversation: the rows, the ink still landing, and any question it
   had open all belong to the log that just went away */
function resetChatViews() {
  closeAllChatLive();
  chatClearAsks();
  S.chatState = "off";
  S.chatActivity = "";
  S.chatAsks.clear();
  chatPaint([]);
  renderChatState();
}

/* ---------------- the answer, written in front of you ----------------
   The same trick the trace drawer uses — the ink arrives in its own row and the settled copy from
   message_end takes it over — with two differences worth stating: a chat shows no reasoning and no
   tool log (the human asked for a conversation, not a second activity trace), and the ink is rendered
   as markdown the whole way down. A row you watched arrive must look like the row you re-read after a
   reload, not like the source it was typed in.

   While the assistant works there is one more row: the step line. It says what is happening — thinking,
   reading a file, running a command — in the bubble the answer will occupy, and the first characters of
   the answer replace it in place. Without it the human watches an empty bubble blink where an answer has
   not arrived yet, and a slow think reads as a hung window. */
const CHAT_STEP_WORD = {
  read: "reading a file",
  grep: "searching the files",
  find: "looking for files",
  ls: "glancing around",
  bash: "running a command",
  ask_user: "asking you a question",
};
function chatStepText(name) {
  if (!name) return "thinking…"; // the plain state, before a tool is reached for
  return `${CHAT_STEP_WORD[name] || `using ${name}`}…`;
}

let chatStepRec = null; // the one step bubble standing before the answer's own row exists

function chatStepRow() {
  if (chatStepRec) return chatStepRec;
  const row = el("div", "chatrow waka live");
  row.append(el("span", "by", ASSISTANT_NAME));
  const said = el("div", "said");
  const box = el("div", "md step");
  said.append(box);
  row.append(said);
  const host = $("#chatLog");
  host.querySelector(".chatempty")?.remove();
  host.append(row);
  chatStepRec = { row, box, text: "", live: true, step: "" };
  chatGoes.landed();
  return chatStepRec;
}

function chatSetStep(text) {
  if (!text || chatLive.size) return; // an answer is already on the page — the step is over
  const rec = chatStepRow();
  if (rec.step === text) return; // the same step twice must not restart the caret or the scroll
  rec.step = text;
  rec.box.textContent = text;
  rec.box.append(el("span", "caret"));
  chatGoes.landed();
}

function chatDropStep() {
  if (!chatStepRec) return;
  chatStepRec.row.remove();
  chatStepRec = null;
}

function chatMakeLiveRow() {
  const row = el("div", "chatrow waka live");
  row.append(el("span", "by", ASSISTANT_NAME));
  const said = el("div", "said");
  const box = el("div", "md"); // the very box chatRow gives a settled answer
  said.append(box);
  row.append(said);
  const host = $("#chatLog");
  host.querySelector(".chatempty")?.remove();
  host.append(row);
  return { row, box, text: "", live: true };
}

function chatOpenLive(i, g) {
  const key = `say:${g ?? 0}:${i ?? 0}`;
  if (chatLive.has(key)) return chatLive.get(key);
  let rec;
  if (chatStepRec) {
    // the step bubble *is* the reply's row: the first characters replace the step where it stands.
    // Nothing is painted here — the ink lands on the next frame, so the step's words hold the bubble
    // instead of blinking empty for one frame on the way to the answer.
    rec = chatStepRec;
    chatStepRec = null;
    rec.box.classList.remove("step");
    rec.step = "";
  } else {
    rec = chatMakeLiveRow();
    chatGoes.landed();
  }
  rec.text = "";
  chatLive.set(key, rec);
  return rec;
}

/* mdToHtml over a long answer is not something to redo for every delta, so the painting coalesces to
   one pass a frame the way the trace's scrolling does. Every character still lands in rec.text; only
   the repaint is batched. The caret travels inside the html because the paragraph it blinks after
   changes shape as the markdown settles. */
const chatInky = new Set();
let chatInkFrame = 0;

function paintChatLive(rec) {
  rec.box.innerHTML = mdToHtml(rec.text) + (rec.live ? '<span class="caret"></span>' : "");
}

function inkChatSoon(rec) {
  chatInky.add(rec);
  if (chatInkFrame) return;
  chatInkFrame = requestAnimationFrame(() => {
    chatInkFrame = 0;
    const pending = [...chatInky];
    chatInky.clear();
    for (const r of pending) paintChatLive(r);
    chatGoes.keep(); // the row grew this frame — whether the log follows is the follower's business
  });
}

function dropChatInk(rec) {
  chatInky.delete(rec);
  if (chatInkFrame && !chatInky.size) { cancelAnimationFrame(chatInkFrame); chatInkFrame = 0; }
}

function chatInk(rec, delta) {
  if (!delta || rec.text.length >= LIVE_CAP) return;
  rec.text += delta;
  inkChatSoon(rec);
}

function chatEndLive(key, finalText) {
  const rec = chatLive.get(key);
  if (!rec) return;
  if (typeof finalText === "string" && finalText.trim() && finalText !== rec.text) {
    rec.text = finalText.length > LIVE_CAP ? finalText.slice(0, LIVE_CAP) : finalText;
  }
  rec.live = false;
  dropChatInk(rec);
  paintChatLive(rec); // the caret comes off with the block: repaint, settled markdown, no caret
  rec.row.classList.remove("live");
}

function chatFinishLive(key) {
  const rec = chatLive.get(key);
  if (!rec) return;
  chatLive.delete(key);
  dropChatInk(rec);
  rec.live = false;
  if (!rec.text) { rec.row.remove(); return; } // a block that opened and never got inked is not a row
  paintChatLive(rec);
  rec.row.classList.remove("live");
}

function closeAllChatLive() {
  chatDropStep(); // the step line is part of the live surface: a settled turn takes it with the rest
  for (const key of [...chatLive.keys()]) { chatEndLive(key, null); chatFinishLive(key); }
  chatInky.clear();
  if (chatInkFrame) { cancelAnimationFrame(chatInkFrame); chatInkFrame = 0; }
}

function chatClearAsks() { $("#chatAsks").innerHTML = ""; }

function renderChatAsks() {
  const host = $("#chatAsks");
  host.innerHTML = "";
  for (const [id, q] of S.chatAsks) {
    const card = el("div", "chatrow ask");
    card.append(el("span", "by", "asked"));
    const said = el("div", "said", q.title || "");
    card.append(said);
    if (q.options?.length) {
      const opts = el("div", "chatopts");
      for (const o of q.options) {
        const b = el("button", null, o);
        b.addEventListener("click", () => answerChat(id, o, false));
        opts.append(b);
      }
      card.append(opts);
    }
    const free = el("div", "free");
    const inp = el("input");
    inp.placeholder = q.options?.length ? "…or type your own answer" : "type your answer";
    const send = el("button", null, "send");
    const submit = () => { const v = inp.value.trim(); if (v) answerChat(id, v, false); };
    send.addEventListener("click", submit);
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
    free.append(inp, send);
    card.append(free);
    host.append(card);
  }
}

async function answerChat(id, value, cancelled) {
  S.chatAsks.delete(id);
  renderChatAsks();
  try {
    await api("/api/chat/answer", "POST", { id, value, cancelled });
  } catch (e) { toast(`could not answer: ${e.message}`, "error"); }
}

/* One handler for every chat frame, called before the trace's catch-all and returning out of
   handleEvent, so a chat frame can never become a line in the activity trace by falling through. */
function handleChatEvent(ev) {
  switch (ev.t) {
    case "chat-state":
      S.chatState = ev.state || "off";
      S.chatActivity = ev.activity || "";
      if (ev.state === "working") {
        // the step bubble stands until there are words; a tool name outranks the plain "thinking"
        if (S.chatActivity) chatSetStep(chatStepText(S.chatActivity));
        else if (!chatLive.size) chatSetStep("thinking…");
      } else {
        closeAllChatLive(); // no ink is coming for anything left open
      }
      renderChatState();
      break;
    case "chat-you":
      chatAppendRow("you", ev.text, Date.now());
      break;
    case "chat-delta": {
      const key = `say:${ev.g ?? 0}:${ev.i ?? 0}`;
      if (ev.k === "think") {
        // reasoning is not shown, but it is a step: the bubble says so until the answer begins
        chatSetStep("thinking…");
        break;
      }
      if (ev.k !== "text") break;
      // a text block's open carries no characters — the step bubble holds the place until ink lands,
      // so an empty answer bubble never blinks into being before the first word
      if (ev.ph === "end") chatEndLive(key, ev.e);
      if (ev.d) chatInk(chatLive.get(key) || chatOpenLive(ev.i, ev.g), ev.d);
      break;
    }
    case "chat-say": {
      // the authoritative copy of the whole message (rpc.md) lands in the row that streamed it
      chatDropStep(); // a step that never became an answer is not a row of its own
      const keys = [...chatLive.keys()];
      if (keys.length === 1) chatEndLive(keys[0], ev.text);
      for (const k of keys) chatFinishLive(k);
      if (!keys.length) chatAppendRow("waka", ev.text, Date.now());
      break;
    }
    case "chat-ask":
      S.chatAsks.set(ev.id, { title: ev.title, options: ev.options });
      renderChatAsks();
      break;
    case "chat-answer":
      S.chatAsks.delete(ev.id);
      renderChatAsks();
      chatAppendRow("answer", ev.value, Date.now());
      break;
    case "chat-error":
      closeAllChatLive();
      chatAppendRow("error", ev.text, Date.now());
      toast(`the side chat: ${ev.text}`, "error");
      break;
    case "chat-cleared":
      resetChatViews();
      toast("the side chat is empty, and it has forgotten the conversation too", "info");
      break;
    default:
      break;
  }
}

$("#btnChat").addEventListener("click", () => (chatVisible() ? closeChat() : openChat()));
$("#btnChatCollapse").addEventListener("click", collapseChat);
$("#btnChatStop").addEventListener("click", () => api("/api/chat/stop", "POST").catch((e) => toast(e.message, "error")));
$("#btnChatClear").addEventListener("click", async () => {
  if (!(await askModal("Empty this desk's side chat? The messages go away and cannot be brought back, and the assistant forgets the conversation itself — this is that window's own memory, not the desk's.", { ok: "empty it", danger: true }))) return;
  try { await api("/api/chat/clear", "POST"); }
  catch (e) { toast(`could not empty the side chat: ${e.message}`, "error"); }
});
$("#chatForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("#chatText").value.trim();
  if (!text) { toast("nothing typed to ask", "info"); return; }
  $("#chatText").value = "";
  autoGrowChat();
  libGate();
  try { await api("/api/chat", "POST", { text }); }
  catch (err) {
    $("#chatText").value = text; // the question was not sent — it stays where it was typed
    autoGrowChat();
    libGate();
    toast(`could not reach the side chat: ${err.message}`, "error");
  }
});
$("#chatText").addEventListener("keydown", (e) => {
  // Enter sends here and Shift+Enter makes a line — the opposite of the pad, which never sends itself
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("#chatForm").requestSubmit();
  }
});
function autoGrowChat() {
  const t = $("#chatText");
  t.style.height = "auto";
  t.style.height = `${Math.min(160, Math.max(44, t.scrollHeight + 2))}px`;
}

/* ---------------- check the assumptions ----------------
   The one gate between "I have read the desk" and "I have started building". The assistant lists what
   it is about to take for granted; this modal puts those sentences in front of the human, one row each,
   with a confirm/correct pair and room for a note; the turn is held until the human sends or sets the
   review aside. This is opt-in (`S.reviewAssumptionsDefault`, or the pad's box for one summoning) — the
   server refuses to open a review nobody asked for, so this modal is never the assistant's idea alone.

   Three promises the paint keeps: nothing is decided for the human (every row starts undecided, and
   "all right" is their click, not a default); a correction is a sentence they typed, carried to the
   assistant verbatim (never reworded into a checkbox); and leaving (✕, Escape, a desk switch) is
   deliberate — a review left open is a turn left hanging, so setting it aside asks first when there is
   anything typed, and says where the answer went either way. */
let reviewDraft = null; // { id, items:[{assumption, why, verdict, note}], dismissed } — the card being edited
let reviewBusy = false;

const reviewScrim = () => $("#reviewScrim");
const reviewShown = () => !!reviewScrim() && !reviewScrim().classList.contains("hidden");
const openReviewOf = () => S.assumptions?.open || null;
const tally = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/* Fold a review from the server into a draft the modal can edit. Deep-copied on purpose: the paint
   reads `reviewDraft`, and a socket event landing mid-answer must not rewrite the rows under the
   human's cursor. */
function draftOf(review) {
  return {
    id: review.id,
    round: review.round,
    kind: review.kind,
    at: review.at,
    items: (review.items || []).map((it) => ({
      assumption: it.assumption || "",
      why: it.why || "",
      verdict: it.verdict === "right" || it.verdict === "wrong" ? it.verdict : null,
      note: it.note || "",
      was: it.verdict === "right" || it.verdict === "wrong" ? it.verdict : null,
    })),
  };
}

function reviewUndecided() {
  return (reviewDraft?.items || []).filter((it) => !it.verdict).length;
}

async function fetchAssumptions() {
  try {
    const r = await api("/api/assumptions");
    S.assumptions = { open: r?.open || null, reviews: r?.reviews || [] };
  } catch {
    /* an older server: the feature simply is not there, and the pad's box will not be shown */
    S.assumptions = S.assumptions || { open: null, reviews: [] };
  }
  return S.assumptions;
}

/* Paint the modal from `reviewDraft` (first time) or leave the rows alone (a repaint must not throw
   away a half-typed note). `force` re-reads every row, and is what "all right" and a fresh round use. */
function renderReview(force) {
  const d = reviewDraft;
  if (!d) return;
  const body = $("#reviewBody");
  const rounds = (S.assumptions?.reviews || []).filter((r) => r.turn === d.turn).length;
  $("#reviewTitle").textContent = d.kind === "new" ? "new assumptions, before it goes further" : "check the assistant's assumptions";
  $("#reviewSub").textContent =
    d.kind === "new"
      ? `it found ${tally(d.items.length, "assumption")} it did not have at the start — these are new, so answer them on their own`
      : `${tally(d.items.length, "assumption")} it is about to build on. Confirmed is permission; a correction is an instruction it has to follow.`;
  if (force) {
    body.innerHTML = "";
    d.items.forEach((it, i) => {
      const row = el("div", "revrow");
      const top = el("div", "revtop");
      top.append(el("span", "revnum", String(i + 1)));
      const say = el("div", "revsay");
      say.append(el("div", "revtext", it.assumption));
      if (it.why) say.append(el("div", "revwhy", it.why));
      top.append(say);
      row.append(top);
      const pick = el("div", "revpick");
      const mk = (verdict, glyph, word, title) => {
        const b = el("button", `revbtn ${verdict}`, `${glyph} ${word}`);
        b.type = "button";
        b.title = title;
        b.addEventListener("click", () => {
          /* Toggle in place. A full repaint here would rebuild every row and drop the caret (and any
             half-typed note) out of whatever field the human was writing in — a verdict is one row's
             business, and the row's own classes are what show it. */
          it.verdict = it.verdict === verdict ? null : verdict;
          renderReview(false);
        });
        return b;
      };
      pick.append(mk("right", "✓", "right", "this is what I meant — go ahead"));
      pick.append(mk("wrong", "✗", "not right", "no — the note replaces it, and the assistant must follow the note"));
      const note = el("input", "revnote");
      note.type = "text";
      note.value = it.note;
      note.placeholder = it.verdict === "wrong" ? "what it should assume instead…" : "a note for this one (optional)…";
      note.addEventListener("input", () => {
        it.note = note.value;
        paintReviewFoot();
      });
      pick.append(note);
      row.append(pick);
      if (it.verdict) row.classList.add(it.verdict);
      body.append(row);
    });
    if (d.kind !== "new" && rounds) body.append(el("div", "revnote-line", `${tally(rounds, "earlier review")} already answered this turn — this one is new material, so nothing was re-asked.`));
  } else {
    /* A repaint after a verdict or a keystroke: swap the row classes and the two notes' placeholders,
       nothing that would move a cursor. */
    [...body.querySelectorAll(".revrow")].forEach((row, i) => {
      const it = d.items[i];
      if (!it) return;
      row.classList.toggle("right", it.verdict === "right");
      row.classList.toggle("wrong", it.verdict === "wrong");
      const input = row.querySelector(".revnote");
      if (input && document.activeElement !== input) input.value = it.note;
      if (input) input.placeholder = it.verdict === "wrong" ? "what it should assume instead…" : "a note for this one (optional)…";
    });
  }
  paintReviewFoot();
}

function paintReviewFoot() {
  const d = reviewDraft;
  if (!d) return;
  const left = reviewUndecided();
  const corrected = d.items.filter((it) => it.verdict === "wrong").length;
  $("#reviewTally").textContent = left
    ? `${left} of ${d.items.length} still undecided`
    : corrected
      ? `all ${d.items.length} answered — ${corrected} corrected`
      : `all ${d.items.length} confirmed`;
  $("#reviewSend").disabled = reviewBusy;
  $("#reviewSend").querySelector("b").textContent = left ? `send anyway (${left} undecided)` : "send the review";
  $("#reviewAllRight").disabled = reviewBusy || !left;
  $("#reviewTally").classList.toggle("warn", !!left);
}

/* Open the modal on a review the server says is waiting. Called from the snapshot, from the socket
   event and from the out-tray, so the same review never opens twice: a draft already on screen for this
   id is left alone, and an id already answered in this tab does not come back to life from a stale
   event. */
function openReview(review, { fresh = true } = {}) {
  if (!review) return;
  if (review.status && review.status !== "open") return;
  if (reviewShown() && reviewDraft?.id === review.id) return;
  reviewDraft = draftOf(review);
  reviewDraft.turn = review.turn;
  reviewBusy = false;
  reviewScrim().classList.remove("hidden");
  document.body.classList.add("modal-open");
  renderReview(fresh);
  if (fresh) requestAnimationFrame(() => $("#reviewBody .revrow .revpick input")?.focus());
}

/* Close the card without answering. `quiet` is the desk-switch path, where there is nothing to tell the
   human: the review belongs to the desk they just left, and its turn is still held on the server, so it
   will be offered again the moment they look at that desk. */
function closeReview(quiet) {
  reviewScrim().classList.add("hidden");
  reviewDraft = null;
  reviewBusy = false;
  document.body.classList.remove("modal-open");
  if (!quiet) paintReviewFoot();
}

/* Setting the review aside is a real answer — the assistant is released to go ahead on its assumptions
   as written — so it asks first when the human has already typed something, and tells them what was
   decided afterwards. */
async function dismissReview() {
  const d = reviewDraft;
  if (!d || reviewBusy) return;
  const touched = d.items.some((it) => it.verdict || it.note.trim());
  if (touched) {
    const ok = await askModal("Set the review aside? The assistant stops waiting and goes ahead on its assumptions exactly as written — anything you typed here is dropped.", { ok: "set it aside", danger: true });
    if (!ok) return;
  }
  reviewBusy = true;
  paintReviewFoot();
  try {
    await api("/api/assumptions/answer", "POST", { id: d.id, dismissed: true });
    toast("the review was set aside — the assistant is going ahead on its own assumptions", "info");
    closeReview();
    await fetchAssumptions();
  } catch (e) {
    toast(`couldn't set the review aside: ${e.message}`, "error");
    reviewBusy = false;
    paintReviewFoot();
  }
}

async function sendReview() {
  const d = reviewDraft;
  if (!d || reviewBusy) return;
  reviewBusy = true;
  paintReviewFoot();
  /* An undecided row travels as exactly that — no verdict — rather than being quietly turned into a
     "confirmed". The assistant is told which sentences nobody judged, and the memo counts them apart. */
  const items = d.items.map((it, i) => ({ i, verdict: it.verdict || null, note: it.note.trim() }));
  try {
    const r = await api("/api/assumptions/answer", "POST", { id: d.id, items });
    const corrected = items.filter((it) => it.verdict === "wrong").length;
    const undecided = items.filter((it) => !it.verdict).length;
    toast(
      corrected
        ? `review sent — ${tally(corrected, "correction")} for the assistant to follow`
        : undecided
          ? `review sent — ${tally(undecided, "assumption")} went through unchecked`
          : "review sent — all confirmed, the assistant carries on",
      "info",
    );
    closeReview();
    if (r?.review) mergeReview(r.review);
    await fetchAssumptions();
  } catch (e) {
    toast(`couldn't send the review: ${e.message}`, "error");
    reviewBusy = false;
    paintReviewFoot();
  }
}

/* One place where a review from the server becomes local state: the open slot, the answered list, and
   the modal itself. Every door in — snapshot, socket event, a send of our own — goes through here. */
function mergeReview(review) {
  if (!review?.id) return;
  const list = (S.assumptions.reviews || []).filter((r) => r.id !== review.id);
  if (review.status === "open") S.assumptions.open = review;
  else {
    if (S.assumptions.open?.id === review.id) S.assumptions.open = null;
    if (review.status === "answered" || review.status === "dismissed") list.unshift(review);
  }
  S.assumptions.reviews = list;
  if (review.status === "open") {
    if (!reviewShown()) openReview(review);
  } else if (reviewDraft?.id === review.id) {
    /* Settled somewhere else — another tab, or the turn it was holding ended under it. Close quietly:
       whoever answered could not have been waiting for this card, but a review that expired is worth
       one line, because the human may have been reading it and the assistant has moved on. */
    const wasExpired = review.status === "expired";
    closeReview(true);
    if (wasExpired) toast(`the assumption review closed — ${review.endedWhy || "that turn ended"}`, "info");
  }
}

function wireReview() {
  $("#reviewSend")?.addEventListener("click", sendReview);
  $("#reviewClose")?.addEventListener("click", dismissReview);
  $("#reviewAllRight")?.addEventListener("click", () => {
    if (!reviewDraft) return;
    reviewDraft.items.forEach((it) => { if (!it.verdict) it.verdict = "right"; });
    renderReview(false);
  });
  reviewScrim()?.addEventListener("mousedown", (e) => {
    /* Clicking the paper outside the card is a "not now" too — but never a silent one, and never by
       accident while a note is being typed. */
    if (e.target === reviewScrim()) dismissReview();
  });
}
wireReview();

/* Escape on a review is a level of its own: it sets the review aside (asking first if there is
   anything typed) rather than closing a scrim behind it. */
function reviewEscape() {
  if (!reviewShown()) return false;
  dismissReview();
  return true;
}

/* ---------------- the prompt library ----------------
   A prompt worth typing twice is worth keeping. Both boxes on the desk — the note box that summons the
   assistant and the side chat's — carry a ☆ that keeps what is in them, and, once something is kept, a
   📚 that lists it. One popover serves both and always inserts into whichever box opened it.
   The library is the human's, not the desk's: a prompt kept while chasing Monday's bug has to be
   waiting on Tuesday's desk, so it lives beside the desks (server-side workspaces/prompt-library.json)
   and is read by both.
   Two promises this code keeps: inserting never overwrites what was typed (it lands at the caret), and
   the only destructive act — ✕ — asks first. */
let libTarget = "pad"; // which box the popover will insert into
let libShown = false; // the popover is standing
let libAway = null; // the click-away listener, while it is attached
let promptsLoaded = false;

const libPop = () => $("#libPop");
const libOpen = () => !!libPop() && !libPop().classList.contains("hidden");
const libBox = (t = libTarget) => (t === "chat" ? $("#chatText") : $("#padText"));
const libBook = (t = libTarget) => (t === "chat" ? $("#chatLib") : $("#padLib"));
const libStar = (t = libTarget) => (t === "chat" ? $("#chatSave") : $("#padSave"));

/* The name a prompt gets when nobody typed one: its first line that says anything, with the markup
   that made it a heading or a bullet taken off. The server makes the same call for a save that arrives
   without a title, so the list reads the same whichever door it came in by. */
function promptNameOf(text) {
  const line = String(text || "")
    .split("\n")
    .map((l) => l.replace(/^\s*(#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)/, "").trim())
    .find((l) => l.length);
  return (line || "Untitled prompt").slice(0, 60).trim();
}

async function loadPrompts() {
  try {
    const r = await api("/api/prompts");
    S.prompts = Array.isArray(r?.prompts) ? r.prompts : [];
    promptsLoaded = true;
  } catch {
    /* a server too old to carry the library, or a moment with no server: the buttons simply stay quiet
       rather than offering a door that opens onto nothing */
    S.prompts = S.prompts || [];
  }
  paintLibBadges();
  if (libOpen()) renderLib();
  return S.prompts;
}

/* The book only exists once the library does, and the star only takes a pointer when there is something
   in the box to keep — a lit button that does nothing is worse than an absent one. The star keeps its
   space while hidden so the row does not shift under the first character typed. */
function libGate() {
  for (const t of ["pad", "chat"]) {
    const star = libStar(t);
    if (!star) continue;
    const has = !!libBox(t).value.trim();
    star.classList.toggle("libgate", !has);
    star.disabled = !has;
    star.tabIndex = has ? 0 : -1;
  }
}

function paintLibBadges() {
  const n = (S.prompts || []).length;
  for (const t of ["pad", "chat"]) {
    const book = libBook(t);
    if (!book) continue;
    book.classList.toggle("hidden", n === 0);
    const nb = t === "chat" ? $("#chatLibN") : $("#padLibN");
    if (nb) nb.textContent = n ? String(n) : "";
    book.title = n === 1
      ? "The prompt library — 1 kept prompt, one click from this box"
      : `The prompt library — ${n} kept prompts, one click from this box`;
  }
  libGate();
}

function libWhen(p) {
  const used = p.uses ? `used ${p.uses}×` : "not used yet";
  const at = p.usedAt || p.createdAt;
  return at ? `${used} · ${shelfWhen(at)}` : used;
}

/* Anchored above the box that opened it, as wide as that box and never taller than the room above it —
   the popover must not become a dialog in disguise on a laptop screen. */
function placeLib() {
  const pop = libPop();
  if (!pop || pop.classList.contains("hidden")) return;
  const anchor = libTarget === "chat" ? $("#chatForm") : $("#pad");
  if (!anchor) return;
  const r = anchor.getBoundingClientRect();
  const w = Math.round(Math.min(Math.max(r.width, 320), 560));
  const left = Math.min(Math.max(8, r.left + (r.width - w) / 2), Math.max(8, window.innerWidth - w - 8));
  pop.style.width = `${w}px`;
  pop.style.left = `${Math.round(left)}px`;
  pop.style.bottom = `${Math.round(window.innerHeight - r.top + 10)}px`;
  pop.style.maxHeight = `${Math.round(Math.max(180, Math.min(window.innerHeight * 0.62, r.top - 24)))}px`;
}

function renderLib() {
  const host = $("#libBody");
  if (!host) return;
  host.innerHTML = "";
  const all = S.prompts || [];
  const q = ($("#libSearch").value || "").trim().toLowerCase();
  const list = q ? all.filter((p) => `${p.title}\n${p.text}`.toLowerCase().includes(q)) : all;
  $("#libCount").textContent = all.length ? (q ? `${list.length} of ${all.length}` : `${all.length} kept`) : "";
  $("#libSaveBox").disabled = !libBox().value.trim();
  if (!list.length) {
    host.append(el("div", "libempty", all.length
      ? `No kept prompt says “${q}”.`
      : "Nothing kept yet. Type a prompt in the box, press ☆, and it waits here for the next task — on any desk."));
    return;
  }
  for (const p of list) {
    const row = el("div", "librow");
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.title = "put this prompt in the box";
    const top = el("div", "libtop");
    top.append(el("b", "libtitle", p.title), el("span", "libmeta", libWhen(p)));
    const body = el("div", "libtext", p.text.length > 260 ? `${p.text.slice(0, 260).trimEnd()}…` : p.text);
    const del = el("button", "libdel", "✕");
    del.type = "button";
    del.title = `Delete “${p.title}” from the library for good`;
    del.setAttribute("aria-label", `delete ${p.title} from the library`);
    del.addEventListener("click", (e) => { e.stopPropagation(); deletePromptFromLib(p); });
    row.append(del, top, body);
    row.addEventListener("click", () => usePromptFromLib(p));
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); usePromptFromLib(p); }
    });
    host.append(row);
  }
}

async function openLib(target, opt = {}) {
  libTarget = target === "chat" ? "chat" : "pad";
  if (libTarget === "pad") expandPad();
  /* The guard comes before the popover is shown: a ☆ pressed on an empty box has nothing to keep, so
     nothing should open — not a panel that would then have no way to be dismissed but its own button. */
  if (opt.save && !libBox().value.trim()) {
    toast("nothing to keep yet — type the prompt first", "info");
    libBox().focus();
    return;
  }
  if (!promptsLoaded && !(S.prompts || []).length) await loadPrompts();
  const pop = libPop();
  pop.classList.remove("hidden");
  libShown = true;
  libBook(libTarget).setAttribute("aria-expanded", "true");
  if (opt.save) openLibSave();
  else {
    closeLibSave();
    $("#libSearch").value = "";
  }
  renderLib();
  placeLib();
  /* The pad lays itself out from folded to open in .14s, and it is anchored at its top edge: measuring
     once, mid-fold, would park the popover where the box is about to be. One more measure once it has
     settled costs nothing and is right on both a pointer and a keyboard. */
  setTimeout(() => { if (libOpen()) placeLib(); }, 170);
  watchLibAway();
  (opt.save ? $("#libSaveTitle") : $("#libSearch")).focus();
}

function closeLib() {
  const pop = libPop();
  if (!pop) return;
  pop.classList.add("hidden");
  libShown = false;
  closeLibSave();
  $("#padLib").setAttribute("aria-expanded", "false");
  $("#chatLib").setAttribute("aria-expanded", "false");
  if (libAway) { document.removeEventListener("pointerdown", libAway, true); libAway = null; }
}

/* Clicking anywhere else puts the library away — but never the click that opened it (hence the tick),
   and never a click inside a dialog it opened itself (the delete confirmation) or on its own buttons. */
function watchLibAway() {
  if (libAway) return;
  const away = (e) => {
    const pop = libPop();
    if (!pop || pop.contains(e.target)) return;
    if (e.target.closest?.(".scrim")) return;
    if (e.target.closest?.("#padLib, #padSave, #chatLib, #chatSave")) return;
    closeLib();
  };
  setTimeout(() => {
    if (!libShown || libAway) return;
    libAway = away;
    document.addEventListener("pointerdown", away, true);
  }, 0);
}

function openLibSave() {
  const text = libBox().value.trim();
  if (!text) {
    toast("nothing to keep yet — type the prompt first", "info");
    libBox().focus();
    return false;
  }
  closeLibSave();
  $("#libSaveRow").classList.remove("hidden");
  $("#libSaveTitle").value = promptNameOf(text);
  $("#libSaveWho").textContent = `${text.split("\n").length > 1 ? "all of it" : "the prompt"} from ${libTarget === "chat" ? "the chat box" : "the note box"} · ${text.length} chars`;
  return true;
}

function closeLibSave() {
  $("#libSaveRow").classList.add("hidden");
  $("#libSaveTitle").value = "";
}

/* The star's one job. An empty box is not an error — it is simply a prompt that has not been written yet. */
async function keepFromBox(target) {
  libTarget = target === "chat" ? "chat" : "pad";
  if (!libBox().value.trim()) { toast("nothing to keep yet — type the prompt first", "info"); libBox().focus(); return; }
  await openLib(libTarget, { save: true });
}

async function saveLibPrompt() {
  const text = libBox().value.trim();
  if (!text) { toast("the box is empty — nothing to keep", "info"); closeLib(); return; }
  const title = ($("#libSaveTitle").value || "").trim() || promptNameOf(text);
  const go = $("#libSaveGo");
  go.disabled = true;
  try {
    const r = await api("/api/prompts", "POST", { title, text });
    if (Array.isArray(r?.prompts)) S.prompts = r.prompts;
    paintLibBadges();
    closeLib();
    if (r?.created === false) {
      toast("that prompt was already kept — once is enough", "info");
      return;
    }
    const kept = r?.prompt;
    /* Undo is not decoration: a star pressed by accident should not leave a row nobody wanted, and the
       library is meant to stay short enough to read. */
    toast(`“${kept?.title || title}” is in the prompt library`, "info", kept?.id
      ? {
        label: "undo",
        fn: async () => {
          try {
            const d = await api("/api/prompts/delete", "POST", { id: kept.id });
            if (Array.isArray(d?.prompts)) S.prompts = d.prompts;
            paintLibBadges();
            if (libOpen()) renderLib();
          } catch (e) { toast(`could not take it back: ${e.message}`, "error"); }
        },
      }
      : null);
  } catch (e) {
    toast(`could not keep that prompt: ${e.message}`, "error");
  } finally {
    go.disabled = false;
  }
}

/* Putting a prompt in the box. It lands at the caret and never replaces a word already typed — the
   human's half-written note outranks anything the library holds. */
async function usePromptFromLib(p) {
  const box = libBox();
  if (!box || !p) return;
  const text = p.text;
  if (box.value.trim() === text.trim()) {
    closeLib();
    box.focus();
    toast("that prompt is already in the box", "info");
    return;
  }
  if (libTarget === "pad") expandPad();
  const at = typeof box.selectionEnd === "number" ? box.selectionEnd : box.value.length;
  const before = box.value.slice(0, at);
  const after = box.value.slice(at);
  /* A newline on whichever side would otherwise glue the prompt to a sentence already being written.
     Nothing is replaced: the prompt is added to the note, never instead of it. */
  const pre = before && !/\s$/.test(before) ? "\n" : "";
  const post = after && !/^\s/.test(after) ? "\n" : "";
  box.focus();
  box.setRangeText(pre + text + post, at, at, "end");
  const caret = at + pre.length + text.length;
  box.setSelectionRange(caret, caret);
  if (libTarget === "pad") afterPadText(); else autoGrowChat();
  libGate();
  closeLib();
  box.focus();
  toast(`“${p.title}” is in the box`, "info");
  // reaching for a prompt is what makes it useful: the server moves it to the top of the list
  api("/api/prompts/use", "POST", { id: p.id })
    .then((r) => { if (Array.isArray(r?.prompts)) { S.prompts = r.prompts; paintLibBadges(); } })
    .catch(() => { /* the words are in the box — a lost usage count is not worth a warning */ });
}

async function deletePromptFromLib(p) {
  const yes = await askModal(
    `Delete “${p.title}” from the prompt library? Only the kept copy goes — anything already typed in the box stays.`,
    { ok: "delete", danger: true },
  );
  if (!yes) return;
  try {
    const r = await api("/api/prompts/delete", "POST", { id: p.id });
    if (Array.isArray(r?.prompts)) S.prompts = r.prompts;
    paintLibBadges();
    if (!(S.prompts || []).length) closeLib(); else renderLib();
    toast(`“${p.title}” is out of the library`, "info");
  } catch (e) {
    toast(`could not delete it: ${e.message}`, "error");
  }
}

$("#padSave").addEventListener("click", () => keepFromBox("pad"));
$("#chatSave").addEventListener("click", () => keepFromBox("chat"));
for (const t of ["pad", "chat"]) {
  libBook(t).addEventListener("click", () => {
    if (libOpen() && libTarget === t) closeLib();
    else openLib(t);
  });
}
$("#libClose").addEventListener("click", () => closeLib());
$("#libSaveGo").addEventListener("click", () => saveLibPrompt());
$("#libSaveCancel").addEventListener("click", () => { closeLibSave(); $("#libSearch").focus(); });
$("#libSaveTitle").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); saveLibPrompt(); }
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeLibSave(); $("#libSearch").focus(); }
});
$("#libSearch").addEventListener("input", () => renderLib());
$("#libSearch").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const first = $("#libBody").querySelector(".librow");
    if (first) { e.preventDefault(); first.click(); }
  }
});
$("#libSaveBox").addEventListener("click", () => { if (openLibSave()) $("#libSaveTitle").focus(); });
$("#chatText").addEventListener("input", libGate);
window.addEventListener("resize", () => { if (libOpen()) placeLib(); });

/* ---------------- pad: summon / steer ---------------- */
$("#pad").addEventListener("submit", async (e) => {
  e.preventDefault();
  /* No model, no seat. Say it and open the one screen that fixes it rather than letting the server
     answer with a trace the human cannot act on. */
  if (S.agentState !== "working" && !S.setup?.model?.connected) {
    openSetup(1);
    toast("connect a model first — the assistant has nothing to think with", "info");
    return;
  }
  // dictation into the pad never sends itself — but this press is the human's own, so the
  // mic stops first and its final words are in the box that gets sent
  if (localActive && sink.scope === "pad") stopLocal();
  else if (recActive && sink.scope === "pad") stopRec("the press sends what the mic heard");
  const text = $("#padText").value.trim();
  try {
    if (S.agentState === "working") {
      if (!text) { toast("nothing typed to pass along", "info"); return; }
      await api("/api/agent/message", "POST", { text });
    } else {
      // null means "whatever this desk's Settings say" — the box is a default the human may overrule,
      // not a decision the app makes on their behalf every time
      await api("/api/agent/summon", "POST", {
        instructions: text,
        markDoubts: padDoubtsTouched ? $("#padMarkDoubts").checked : null,
        reviewAssumptions: padReviewTouched ? $("#padReviewAssumptions").checked : null,
      });
    }
    $("#padText").value = "";
    padDictBase = "";
    autoGrow();
    padUnsent();
    rememberPadDraft(true); // the note was sent — this desk's draft is spent
  } catch (err) { toast(`could not reach the assistant: ${err.message}`, "error"); }
});
$("#padText").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); expandPad(); $("#pad").requestSubmit(); }
});
function autoGrow() {
  const t = $("#padText");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight + 4, window.innerHeight * 0.28) + "px";
}
function afterPadText() { autoGrow(); padUnsent(); rememberPadDraft(); }
$("#padText").addEventListener("input", () => { autoGrow(); padUnsent(); rememberPadDraft(); typedOverEngine("pad"); });
$("#btnAbort").addEventListener("click", () => api("/api/agent/abort", "POST").then(() => toast("asked them to step back", "info")));

/* ---------------- the pad's fold, its dot, its microphone ----------------
   The fold is the pointer's now: the mouse over the pad lays the note box out, and the box
   folds away again when it leaves — unless the keyboard is still inside it, because hiding a
   half-written note from the hand still typing it is not a fold, it is a disappearance. A
   device that cannot hover (a finger, mostly) never auto-folds: there would be no way back.
   Nothing here is a preference, so nothing here is persisted. The bar keeps mic, step back
   and summon in both heights — summoning never costs an extra click, and "step back" never
   hides while the assistant works. The dot says unsent text is in the box, so folding never
   looks like discarding. */
let padNoteTimer = null;
const PAD_PREF_KEY = "deskwork.pad"; // the home of this desk's unsent draft, nothing else
const padPref = () => { try { return JSON.parse(localStorage.getItem(PAD_PREF_KEY) || "{}"); } catch { return {}; } };
const isPadFolded = () => document.body.classList.contains("pad-folded");
/* Hovering is the whole gesture, so it is only offered where a hover exists. Read live rather
   than cached: a tablet that grows a mouse should start behaving like a desk. */
const padCanHover = () => !window.matchMedia || window.matchMedia("(hover: hover) and (pointer: fine)").matches;
function padUnsent() {
  const d = $("#padDot");
  if (d) d.classList.toggle("hidden", !$("#padText").value.trim());
  libGate(); // the ☆ beside it lights the moment there is something worth keeping
}
/* A half-written note belongs to its desk. It is kept per desk in the same pref, so
   folding, switching desks, or reloading mid-sentence never discards the words. */
let padDraftT = null;
function rememberPadDraft(now = false) {
  clearTimeout(padDraftT);
  const write = () => {
    const cur = padPref();
    const drafts = { ...(cur.drafts || {}) };
    const v = $("#padText").value;
    if (S.wsId && v) drafts[S.wsId] = v.slice(0, 4000); else if (S.wsId) delete drafts[S.wsId];
    const keys = Object.keys(drafts);
    for (const k of keys.slice(0, Math.max(0, keys.length - 30))) delete drafts[k]; // keep the recent ones
    try { localStorage.setItem(PAD_PREF_KEY, JSON.stringify({ ...cur, drafts })); } catch {}
  };
  if (now) write(); else padDraftT = setTimeout(write, 250);
}
function restorePadDraft() {
  const box = $("#padText");
  if (!box || box.value !== "" || document.activeElement === box || !S.wsId) return;
  const d = padPref().drafts;
  if (d && d[S.wsId]) box.value = d[S.wsId];
}
function setPadFold(folded) {
  if (!!folded === isPadFolded()) return;
  document.body.classList.toggle("pad-folded", !!folded);
  renderPad();
}
function expandPad() { setPadFold(false); }
/* One source of truth: the pad lies open while the pointer is on it or the keyboard is inside
   it, and shut otherwise. Every event that can move either calls this — nothing is remembered. */
let padHovered = false;
function syncPadFold() {
  if (!padCanHover()) { expandPad(); return; } // a finger cannot leave, so it must not collapse
  /* The library is anchored above the pad while it is open, and its pointer path leaves the pad to
     reach it: folding the box under an open library would hide the prompt being kept. */
  if (libOpen()) { expandPad(); return; }
  const pad = $("#pad");
  setPadFold(!(padHovered || (pad && pad.contains(document.activeElement))));
}
$("#pad").addEventListener("mouseenter", () => { padHovered = true; syncPadFold(); });
$("#pad").addEventListener("mouseleave", () => { padHovered = false; syncPadFold(); });
$("#pad").addEventListener("focusin", syncPadFold);
// a tick, because at focusout Chrome has not moved activeElement yet — syncPadFold must read the
// element the keyboard actually landed on, not the one it is leaving
$("#pad").addEventListener("focusout", () => requestAnimationFrame(syncPadFold));
$("#padText").addEventListener("focus", expandPad); // typing into the box always means open
// ⌘↵ anywhere on a bare folded desk opens the box and seats the caret — summon still needs no extra click
window.addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter") return;
  if (!isPadFolded()) return;
  if (document.querySelector(".scrim:not(.hidden)") || document.activeElement === $("#padText")) return;
  const t = document.activeElement;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
  expandPad();
  $("#padText").focus();
});

/* the pad mic: three states — 🎙 idle, 🔴 listening, 🎙 again. It fills #padText and never
   sends; the engine ladder is the voice panel's own (browser first, whisper local when the
   browser has none, or has a build with no speech service), and with neither engine the
   button says so instead of going mute. */
function padEngine() {
  const browserSpeech = (SR || ASR) && !buildHasNoSpeechService() && !localPreferred;
  if (browserSpeech) return engineLabel || SR_LABEL || "this browser's engine";
  if (localReady()) return `whisper ${localStatus?.version || ""} (${localStatus?.model?.name || "base"}) on this machine — nothing leaves it`.replace(/\s+/g, " ");
  if (SR || ASR) return engineLabel || SR_LABEL; // nothing local either: the browser engine is still what a press will try
  return null;
}
function paintPadMic(rec) {
  const b = $("#padMic");
  if (!b) return;
  const on = !!rec;
  b.textContent = on ? "🔴" : "🎙";
  b.classList.toggle("rec", on);
  b.setAttribute("aria-pressed", on ? "true" : "false");
  const eng = padEngine();
  b.disabled = !on && !eng;
  b.title = on
    ? "stop dictating — the words stay in the box"
    : eng
      ? `dictate a correction — ${eng}`
      : "this browser has no dictation engine — 🎙️ in the rail files a voice note instead";
}
$("#padMic").addEventListener("click", async () => {
  if (!padEngine()) return; // disabled, and honest about it in the tooltip
  if ((recActive || localActive) && sink !== PAD_SINK) {
    // one microphone at a time: the voice panel's recording moves here, and says so
    if (localActive) stopLocal();
    else stopRec("moved to the note box — the voice panel keeps what it heard");
    toast("moved the microphone from the voice panel to the note box", "info");
  }
  if (localActive && sink === PAD_SINK) { stopLocal(); return; } // press again: end the take, transcribe
  if (recActive && sink === PAD_SINK) { stopRec(); return; }
  startDictation(PAD_SINK);
});

/* ---------------- rail buttons + file plumbing ---------------- */
document.querySelectorAll("[data-add]").forEach((b) =>
  b.addEventListener("click", () => {
    const kind = b.dataset.add;
    closeAddMenu(); // a pick from the '+' menu closes it, whatever it picked
    if (kind === "file") $("#pickFiles").click();
    else if (kind === "image") $("#pickImages").click();
    else if (kind === "folder") addFolder();
    else if (kind === "spec") openEditorNew("spec");
    else if (kind === "note") openEditorNew("note");
    else if (kind === "voice") openVoice();
  }),
);
/* the '+' add-menu: opens to pick File / Folder / Image; closes on pick, on an outside
   click, and on Escape (the addMenu joins the wsMenu's Escape sweep below) */
function closeAddMenu() {
  $("#addMenu").classList.add("hidden");
}
/* every closer — the toggle, the outside click, the Escape sweep — only flips the hidden class;
   the observer keeps aria-expanded honest whatever closed it */
new MutationObserver(() => {
  const open = !$("#addMenu").classList.contains("hidden");
  $("#btnAdd").setAttribute("aria-expanded", open ? "true" : "false");
}).observe($("#addMenu"), { attributes: true, attributeFilter: ["class"] });
$("#btnAdd").addEventListener("click", (e) => {
  e.stopPropagation(); // not an outside click — the toggle owns this press
  $("#addMenu").classList.toggle("hidden");
});
document.addEventListener("click", () => closeAddMenu());
$("#pickFiles").addEventListener("change", (e) => uploadFiles([...e.target.files], "pick"));
$("#pickImages").addEventListener("change", (e) => uploadFiles([...e.target.files], "pick", "image"));

/* Folders join the desk as path references, never copies. The server opens the
   native picker (the browser can't hand us an absolute path); when there is no
   picker to open, fall back to typing the path. */
async function addFolder(typedPath) {
  try {
    const item = await api("/api/items/folder", "POST", typedPath ? { path: typedPath } : {});
    if (item?.id) toast(`🗂 ${item.title} — linked onto the desk`, "info");
  } catch (e) {
    if (!e.message.includes("couldn't open the folder picker")) { toast(`couldn't link the folder: ${e.message}`, "error"); return; }
    const p = window.prompt("Type the folder's full path to link:");
    if (!p?.trim()) return;
    try {
      const item = await api("/api/items/folder", "POST", { path: p.trim() });
      if (item?.id) toast(`🗂 ${item.title} — linked onto the desk`, "info");
    } catch (e2) { toast(`couldn't link the folder: ${e2.message}`, "error"); }
  }
}

async function toB64(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < buf.length; i += CH) s += String.fromCharCode.apply(null, buf.subarray(i, i + CH));
  return btoa(s);
}

async function uploadFiles(files, source, forceKind) {
  files = files.filter((f) => f && f.size <= 22 * 1024 * 1024);
  if (!files.length) { toast("nothing to place (empty or too large)", "warning"); return; }
  // chunk so no request carries a giant base64 payload
  const parts = [[]];
  let size = 0;
  for (const f of files) {
    if (size > 6 * 1024 * 1024) { parts.push([]); size = 0; }
    parts[parts.length - 1].push(f);
    size += f.size;
  }
  for (const part of parts) {
    const payload = { kind: forceKind || "file", files: [] };
    for (const f of part) payload.files.push({ rel: f.name, data: await toB64(f), mime: f.type || null });
    await api("/api/items/upload", "POST", payload);
  }
  const n = files.length;
  toast(`${n} sheet${n > 1 ? "s" : ""} placed on the desk`, "info");
}

/* desk drag & drop — files, images and folders. A file is copied in, as it always was. A folder
   is NOT: it joins the desk as a PATH REFERENCE to where it already lives. The page cannot read a
   dropped folder's absolute path by itself (Chromium keeps it to itself), so the desktop shell's
   preload answers with webUtils.getPathForFile() — see electron/preload.cjs. In a plain browser
   there is no path to be had, and the 🗂 Folder button stays the way in. */
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (e.dataTransfer?.types?.includes("Files")) { dragDepth++; document.body.classList.add("dragging"); }
});
window.addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); });
window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dragging"); } });

/* where a dropped item really lives, when the desk is the desktop app */
function droppedPath(file) {
  try { return window.deskwork?.getPathForFile?.(file) || ""; } catch { return ""; }
}

/* Link dropped folders where they live — the same route the 🗂 button ends at. One gesture says one
   thing afterwards; a folder that could not be linked is named with the reason. */
async function linkFolders(paths) {
  const linked = [];
  const failed = [];
  for (const p of paths) {
    try {
      const item = await api("/api/items/folder", "POST", { path: p });
      if (item?.id) linked.push(item.title);
    } catch (err) {
      failed.push(`${p.split("/").pop() || p} — ${err.message}`);
    }
  }
  if (linked.length === 1) toast(`🗂 ${linked[0]} — linked onto the desk`, "info");
  else if (linked.length) toast(`🗂 ${linked.length} folders linked onto the desk`, "info");
  if (failed.length) toast(`couldn't link ${failed.join("; ")}`, "error");
}

window.addEventListener("drop", async (e) => {
  if (!e.dataTransfer?.items?.length) return;
  e.preventDefault(); // a dropped link or word must never navigate the window away from the desk
  dragDepth = 0;
  document.body.classList.remove("dragging");
  // an internal drag (a sheet being reordered) or a dragged word is not paper for the desk
  const items = [...e.dataTransfer.items].filter((it) => it.kind === "file");
  if (!items.length) return;
  const dropped = [...(e.dataTransfer?.files || [])];
  const loose = [];
  const folderPaths = [];
  const unlinkable = []; // folders the page can see but not name
  const seen = new Set();
  for (const it of items) {
    const ent = it.webkitGetAsEntry?.();
    if (!ent) { const f = it.getAsFile?.(); if (f) loose.push(f); continue; }
    if (ent.isDirectory) {
      // the File behind a directory item carries the real path in Electron; the same-name entry in
      // `files` is the fallback for a build where getAsFile() declines a directory
      const f = it.getAsFile?.() || dropped.find((x) => x.name === ent.name);
      const p = f ? droppedPath(f) : "";
      if (p && !seen.has(p)) { seen.add(p); folderPaths.push(p); } else unlinkable.push(ent.name);
      continue;
    }
    const f = await new Promise((res) => ent.file(res, () => res(null)));
    if (f) loose.push(f);
  }
  if (!loose.length && !folderPaths.length && !unlinkable.length) { uploadFiles(dropped, "drop"); return; }
  if (loose.length) await uploadFiles(loose, "drop");
  if (folderPaths.length) await linkFolders(folderPaths);
  if (unlinkable.length) toast(`folder${unlinkable.length > 1 ? "s" : ""} not copied — this page can't read a folder's path on disk; use the 🗂 Folder button to link ${unlinkable.map((n) => `“${n}”`).join(", ")}`, "warning");
});

/* paste images */
window.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) uploadFiles(files, "paste");
});

/* ---------------- Marginalia: the margin ----------------
   A mark is one sentence written about one span of one sheet. It is not a comment thread and not a
   second note pad: it is the red pen, and the paper stays the unit of work. The margin itself lives
   in the desk's own ledger (`.desk/marks.json`), never in the file, so the assistant may rewrite the
   paper wholesale and a mark on a sheet inside your repo never reaches your git diff.

   Two pens share it. The red pen is yours — object, ask, keep, look here. The pencil is the
   assistant's, and only ever for a doubt it was asked to record. */

const MARK_PEN = {
  objection: { icon: "✗", name: "object", pen: "red", blurb: "this is wrong — change it, or tell me why not" },
  query: { icon: "?", name: "ask", pen: "red", blurb: "why this? what is this?" },
  keep: { icon: "★", name: "keep", pen: "red", blurb: "do not lose this clause when you rewrite" },
  attention: { icon: "☞", name: "look here", pen: "red", blurb: "read this closely; you owe me no answer yet" },
  doubt: { icon: "⌗", name: "doubt", pen: "pencil", blurb: "the assistant assumed, guessed or could not check this" },
};
const RED_PENS = ["objection", "query", "keep", "attention"];
/* The pad's pencil box is three-state, not two: untouched means "ask the desk", and a tick or a click
   means this summoning. Nothing is remembered across summonings, because a clause that quietly sticks
   around is how an opt-in becomes a tax. */
let padDoubtsTouched = false;
/* The second box, same three states: untouched means "ask the desk" (Settings), a tick or an untick
   means this summoning. It is deliberately not sticky across summonings for the same reason: an opt-in
   the human forgot about is worse than no opt-in. */
let padReviewTouched = false;

const markCountFor = (sheetId) => S.markCounts?.bySheet?.[sheetId] || 0;
const marksWaiting = () => S.markCounts?.open || 0;

async function fetchMarks(sheetId) {
  try {
    const r = await api(`/api/marks?sheet=${encodeURIComponent(sheetId)}`);
    S.markCounts = r.counts || S.markCounts;
    syncTrayBadge();
    return r.marks || [];
  } catch (e) {
    toast(`could not read the margin: ${e.message}`, "error");
    return [];
  }
}

async function refreshMarks() {
  if (!S.wsId) return;
  try {
    const r = await api("/api/marks");
    S.markCounts = r.counts || { open: 0, orphaned: 0, bySheet: {} };
  } catch { S.markCounts = { open: 0, orphaned: 0, bySheet: {} }; }
  syncTrayBadge();
  renderStacks();
  if (!$("#viewerScrim").classList.contains("hidden")) reloadViewerMarks();
}

/* --- from a DOM selection back to the paper ---
   md.js stamps every top-level block with the source lines it came from, so a selection is only ever
   ambiguous inside one block. The quote and its context go to the server, which re-derives the exact
   span itself — a client that guessed wrong can record a mark, but not point it at words nobody read. */
function selectionAnchor() {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const quote = String(sel.toString() || "").replace(/\s+/g, " ").trim();
  if (quote.length < 2) return null;
  const host = document.querySelector("#viewerBody");
  if (!host || !host.contains(range.commonAncestorContainer)) return null;
  const blockEl = (range.startElement || range.commonAncestorContainer.parentElement)?.closest?.("[data-s]")
    || (range.endElement || range.commonAncestorContainer.parentElement)?.closest?.("[data-s]");
  const block = blockEl ? String(blockEl.dataset.s).split("-").map(Number) : null;
  // context, taken from the rendered block rather than the file: it only has to be near enough
  const ctx = (atStart) => {
    try {
      const r = range.cloneRange();
      r.selectNodeContents(blockEl || host);
      if (atStart) r.setEnd(range.startContainer, range.startOffset);
      else r.setStart(range.endContainer, range.endOffset);
      return String(r.toString()).replace(/\s+/g, " ").trim();
    } catch {
      return "";
    }
  };
  const before = ctx(true).slice(-80);
  const after = ctx(false).slice(0, 80);
  return { quote, before, after, block };
}

/* The popover that turns a selection into a mark. Five pens, one sentence, and no way to fire it
   empty — a mark with no words in it is a blank page, and the server says so too. */
let markPop = null;
let markPopAway = null; // the click-away listener, removed with the popover that owns it
let markPopRange = null; // the words it was called from, so a scroll keeps the pop glued to them
let markPopScroll = null; // and its handler, detached the same way

function closeMarkPop() {
  if (markPopAway) { document.removeEventListener("pointerdown", markPopAway, true); markPopAway = null; }
  if (markPopScroll) { $("#viewerBody")?.removeEventListener("scroll", markPopScroll); markPopScroll = null; }
  markPopRange = null;
  if (markPop) { markPop.remove(); markPop = null; }
}

function popMarkPicker(pos, onPick) {
  closeMarkPop();
  const pop = el("div", "markpop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "mark this passage");
  const row = el("div", "pens");
  let kind = "objection";  const note = el("textarea");
  note.rows = 3;
  note.placeholder = "say it plainly — the assistant works the marks one by one";
  const blurb = el("div", "mblurb", MARK_PEN[kind].blurb);
  const btns = RED_PENS.map((k) => {
    const b = el("button", "penbtn", `${MARK_PEN[k].icon} ${MARK_PEN[k].name}`);
    b.type = "button";
    b.title = MARK_PEN[k].blurb;
    if (k === kind) b.classList.add("on");
    b.addEventListener("click", () => {
      kind = k;
      btns.forEach((x) => x.classList.remove("on"));
      b.classList.add("on");
      blurb.textContent = MARK_PEN[k].blurb;
      note.placeholder = k === "keep" ? "why it must survive the rewrite (or leave it blank — the star is the point)" : note.placeholder;
      note.focus();
    });
    return b;
  });
  btns.forEach((b) => row.append(b));
  /* A visible way out, because Escape is not a promise this popover can keep on its own: people click
     away from a dialog long before they think to press a key, and a pen that cannot be put down is a pen
     that has to be finished. */
  const quit = el("button", "mkquit");
  quit.type = "button";
  quit.textContent = "✕";
  quit.title = "put the pen down — nothing is written (Escape does this too)";
  quit.setAttribute("aria-label", "cancel the mark");
  quit.addEventListener("click", closeMarkPop);
  row.append(quit);
  const go = el("button", "markgo");
  go.type = "button";
  go.innerHTML = "<b>put it in the margin</b>";
  const err = el("span", "merr");
  const send = async () => {
    const body = note.value.trim();
    if (!body) { err.textContent = "say something — a blank mark tells the assistant nothing"; note.focus(); return; }
    go.disabled = true;
    const r = await onPick(kind, body);
    go.disabled = false;
    if (!r.ok) { err.textContent = r.error || "the desk refused it"; return; }
    closeMarkPop();
  };
  go.addEventListener("click", send);
  note.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); send(); }
    // Escape belongs to the window-level stepper alone; answering it here too closed the note and the
    // sheet underneath it in one press
  });
  pop.append(row, note, blurb, el("div", "padrow", err, go));
  document.body.append(pop);
  /* The words it was called from, cloned before anything takes the selection away — focusing the note box
     moves the selection into the textarea, and a range grabbed after that is the caret, not the sentence.
     Keeping the real one is what lets a scroll move the pop with its words instead of losing the draft. */
  markPopRange = document.getSelection()?.rangeCount ? document.getSelection().getRangeAt(0).cloneRange() : null;
  const place = (pos) => {
    const w = 320;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, pos.x - w / 2))}px`;
    pop.style.top = `${Math.min(window.innerHeight - 190, pos.y + 10)}px`;
  };
  place(pos);
  markPop = pop;
  note.focus();

  /* Clicking anywhere outside puts the pen down. The pop is born on a mouseup, so the next pointerdown
     is always a new intention — never the drag that made the selection. */
  markPopAway = (e) => {
    if (!pop.contains(e.target)) closeMarkPop();
  };
  document.addEventListener("pointerdown", markPopAway, true);

  /* Scrolling must not throw the note away: people scroll to read the rest of a sentence while writing
     about it. So the pop follows the words rather than closing on them — and if the paper re-rendered
     under it, it stays where it is instead of jumping to 0,0. */
  markPopScroll = () => {    if (!markPopRange) return;
    const r = markPopRange.getBoundingClientRect();
    if (r.width || r.height) place({ x: r.left + r.width / 2, y: r.bottom });
  };
  $("#viewerBody")?.addEventListener("scroll", markPopScroll, { passive: true });
}

/* --- putting the marks back on the paper --- */
function looseFinder(quote) {
  // the quote came from the rendered paper, so the usual case is an exact hit; when the paper has
  // been rewritten under the mark, let whitespace and dropped emphasis stretch rather than fail
  const esc = String(quote).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "[\\s*_~`]+");
  return new RegExp(esc, "i");
}

function textPositions(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let all = "";
  const parts = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.nodeValue) continue;
    if (n.parentElement?.closest("mark.mk")) continue; // a pass already wrapped this text
    parts.push({ node: n, at: all.length });
    all += n.nodeValue;
  }
  return { all, parts };
}

function nodeAt(parts, index) {
  for (let i = parts.length - 1; i >= 0; i--) if (parts[i].at <= index) return parts[i];
  return parts[0] || null;
}

/* Wrap every mark's span in a <mark>. Positions are collected first and applied last-to-first, so an
   earlier wrap can never invalidate a later mark's offsets. */
function highlightMarks(root, marks) {
  const found = [];
  for (const m of marks) {
    const q = String(m.anchor?.quote || "").trim();
    if (!q || m.anchor?.type !== "span") continue;
    const { all, parts } = textPositions(root);
    if (!parts.length) return;
    let at = all.indexOf(q);
    let len = q.length;
    if (at < 0) {
      const hit = looseFinder(q).exec(all);
      if (!hit) continue; // not on screen: the margin still lists it, which is the honest half
      at = hit.index;
      len = hit[0].length;
    }
    const a = nodeAt(parts, at);
    const b = nodeAt(parts, at + len - 1);
    if (!a || !b) continue;
    found.push({ start: a.at === at ? a.node.firstChild ? 0 : 0 : at - a.at, sNode: a.node, eNode: b.node, eOff: at + len - b.at, mark: m });
  }
  found.reverse();
  for (const f of found) {
    try {
      const r = document.createRange();
      r.setStart(f.sNode, Math.min(f.start ?? 0, f.sNode.nodeValue.length));
      r.setEnd(f.eNode, Math.min(f.eOff, f.eNode.nodeValue.length));
      const tag = document.createElement("mark");
      tag.className = `mk mk-${f.mark.kind} mk-${f.mark.author}${f.mark.status === "orphaned" ? " mk-lost" : ""}`;
      tag.dataset.mark = f.mark.id;
      tag.title = `${MARK_PEN[f.mark.kind]?.name || f.mark.kind}: ${f.mark.body}`;
      tag.append(r.extractContents());
      r.insertNode(tag);
    } catch { /* a selection the browser will not hand over — the margin entry still stands */ }
  }
}

/* The human's answers on a mark, oldest first, in their own words. `answers` is the append-only log the desk
   writes whenever the human closes one; `resolution` is the latest closing note of ANYONE, including the
   assistant's own afterwards — which is exactly why the margin reads the log and not that field. Rows written
   before either existed fall back to the same inference the desk makes. */
function humanAnswersOf(m) {
  const log = (Array.isArray(m.answers) ? m.answers : []).filter((a) => a?.by === "human" && String(a.note || "").trim());
  const note = String(m.resolution?.note || "").trim();
  const byHuman = m.resolution?.by === "human" ||
    (m.resolution?.by == null && m.author === "agent" && m.kind === "doubt" && m.status === "answered");
  if (note && byHuman && !log.some((a) => a.note === note)) log.push({ by: "human", note });
  return log;
}

function markRow(m, opts = {}) {
  const pen = MARK_PEN[m.kind] || { icon: "🖊", name: m.kind, pen: "red" };
  const row = el("div", `mkrule pen-${m.author}${m.status === "open" ? "" : ` is-${m.status}`}`);
  const head = el("div", "mkhead");
  head.append(el("b", null, `${pen.icon} ${pen.name}`));
  head.append(el("span", "mkwho", m.author === "agent" ? "pencil" : "red pen"));
  if (m.anchor?.type === "span" && m.anchor.confidence < 1 && m.status !== "orphaned")
    head.append(el("span", "mkmoved", `found it at ${Math.round(m.anchor.confidence * 100)}%`));
  row.append(head);
  if (m.anchor?.quote) row.append(el("blockquote", "mkquote", `“${m.anchor.quote}”`));
  row.append(el("div", "mkbody", m.body));
  if (m.status === "orphaned")
    row.append(el("div", "mklost", "the paper changed where this was marked — the words are kept, and you can put it back or settle it here"));
  /* The answer a doubt was settled WITH, in the human's own words, listed every time it was written. It is
     the most load-bearing sentence on the sheet and the one that used to disappear: the assistant closing
     the mark afterwards writes its own note into `resolution`, so the answers are kept in an append-only log
     beside it and shown here from that. `awaiting` is the desk's word for "you answered this and the
     assistant has not built on it yet" — say so, or the human assumes it was read. */
  const answers = humanAnswersOf(m);
  for (const a of answers)
    row.append(el("div", "mkanswer mk-byhuman", `${m.kind === "doubt" ? "you settled it — your answer:" : "you said:"} “${a.note}”`));
  const resNote = String(m.resolution?.note || "").trim();
  if (resNote && !answers.some((a) => a.note === resNote))
    row.append(el("div", `mkanswer mk-${m.resolution.kind || m.status}`, `${m.status === "declined" ? "declined — " : m.status === "answered" ? "answered — " : m.status === "seen" ? "seen — " : "done — "}${resNote}`));
  if (m.awaiting)
    row.append(el("div", "mkawait", "waiting on the next summoning: the assistant reads this when it is next seated, and the memo will say whether it did"));

  const acts = el("div", "mkacts");
  if (opts.onRelocate && m.anchor?.type === "span") {
    const b = el("button", "ghost");
    // "put it back" only makes sense to something that got lost; a mark sitting where it belongs is
    // being moved, not returned, and a button that misnames its own verb is how people stop pressing it
    b.textContent = m.status === "orphaned" ? "put it back" : "move it";
    b.title = m.status === "orphaned"
      ? "select the passage again and the mark goes back on it"
      : "select a different passage and this mark moves there";
    b.addEventListener("click", () => opts.onRelocate(m));
    acts.append(b);
  }
  const settle = el("button", "mksettle");
  settle.textContent = m.status === "open" ? "settle" : "reopen";
  settle.addEventListener("click", async () => {
    if (m.status !== "open") {
      const r = await api("/api/marks/status", "POST", { id: m.id, status: "open" });
      if (r?.ok) opts.onChange?.();
      return;
    }
    row.classList.toggle("asking");
    if (!row.classList.contains("asking")) return;
    const box = el("textarea");
    box.rows = 2;
    box.placeholder = "your note: an answer, or the reason you are not doing it";
    const ways = el("div", "mkways");
    // what "settle" means depends on whose sentence it is: an objection is settled by the paper
    // changing or by a reason why not; a doubt, by an answer or by the doubt being resolved
    const options = m.author === "agent" && m.kind === "doubt"
      ? [["answered", "answered"], ["worked", "settled it"]]
      : [["worked", "done"], ["answered", "answered"], ["declined", "won't do"]];
    let way = options[0][0];
    const chips = options.map(([k, label], idx) => {
      const c = el("button", `ghost${idx === 0 ? " on" : ""}`, label);
      c.type = "button";
      c.addEventListener("click", () => {
        way = k;
        chips.forEach((x) => x.classList.remove("on"));
        c.classList.add("on");
      });
      return c;
    });
    chips.forEach((c) => ways.append(c));
    const ok = el("button", "mkgo", "ok");
    ok.addEventListener("click", async () => {
      const note = box.value.trim();
      if ((way === "declined" || way === "answered") && !note) { box.placeholder = "this one costs a line — say why"; box.focus(); return; }
      /* A doubt settled with nothing written in it is the failure this whole margin was built to end: the
         assistant comes back with a settled mark and an empty answer, which reads to it as "nobody
         objected". The desk refuses it; the button says so before the click is wasted. */
      if (m.author === "agent" && m.kind === "doubt" && !note) { box.placeholder = "the answer it should build on — one line is enough"; box.focus(); return; }
      const r = await api("/api/marks/status", "POST", { id: m.id, status: way, note });
      if (r?.ok) opts.onChange?.();
      else toast(r?.error || "the desk refused it", "error");
    });
    row.append(box, ways, ok);
    box.focus();
  });
  acts.append(settle);
  const del = el("button", "ghost");
  del.textContent = "✕";
  del.title = "take the mark off — a mark has no shelf, the sentence was the whole of it";
  del.addEventListener("click", async () => {
    const r = await api("/api/marks/delete", "POST", { id: m.id });
    if (r?.ok) opts.onChange?.();
  });
  acts.append(del);
  row.append(acts);
  return row;
}

/* The margin column beside an open sheet, plus the selection hook that creates marks.
   `text` is the sheet's current text — the client never computes an offset it cannot defend, but it
   does pass the block's first character as a hint, which is what lets a repeated sentence resolve to
   the copy the human was actually looking at. */
function renderMarkLayer(body, item, content) {
  const marks = S.viewerMarks || [];
  const grid = el("div", "sheetgrid");
  const pane = el("div", "sheetpane");
  while (body.firstChild) pane.append(body.firstChild);
  grid.append(pane);
  const side = el("aside", "margin");
  side.append(el("h4", null, marks.length ? "the margin" : "no marks yet"));
  for (const m of marks.slice().sort((a, b) => (a.anchor?.start ?? 0) - (b.anchor?.start ?? 0) || (a.createdAt || 0) - (b.createdAt || 0)))
    side.append(markRow(m, { onChange: () => reloadViewerMarks(), onRelocate: (mm) => startRelocate(mm, item) }));
  if (!marks.length)
    side.append(el("div", "mhint", "select any passage and the pen appears. A mark is work you are asking for on this paper — hand the sheet back and they are worked one at a time."));
  grid.append(side);
  body.append(grid);
  body.classList.add("has-margin");
  highlightMarks(pane, marks);

  const onUp = () => {
    if (relocating) return; // a relocate in progress owns this selection
    const a = selectionAnchor();
    if (!a) return;
    const sel = document.getSelection();
    const rect = sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
    if (!rect) return;
    popMarkPicker({ x: rect.left + rect.width / 2, y: rect.bottom }, async (kind, bodyText) => {
      const r = await api("/api/marks/add", "POST", {
        sheetId: item.id, kind, body: bodyText, author: "human",
        anchor: { quote: a.quote, before: a.before, after: a.after, block: a.block, start: lineOffset(item._text, a.block ? a.block[0] - 1 : 0) },
      }).then((res) => ({ ok: true, res })).catch((e) => ({ error: e.message.replace(/^\d+:\s*/, "") }));
      // a folded margin gets opened by a mark: the act of marking is intent on the margin itself,
      // and the paper does not swallow its own work into a column nobody is looking at
      if (r.ok) { setMarginFolded(false); await reloadViewerMarks(); toast("put it in the margin", "info"); }
      return r;
    });
  };
  body.addEventListener("mouseup", onUp);
  body._markPick = onUp; // the keyboard route: select, then M
  return pane;
}

// char offset where a 1-based source line begins — a hint for the server, never the answer
function lineOffset(text, lineIndex) {
  if (!text || !Number.isFinite(lineIndex)) return null;
  let at = 0;
  for (let n = 0; n < lineIndex; n++) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) return null;
    at = nl + 1;
  }
  return at;
}

let relocating = null;

/* A mark on a memo has no prose to quote, so it points at a field instead — and the field worth
   pointing at is the question the assistant asked that nobody answered. That hole is why field
   anchors exist; nothing about a memo else needs a fuzzy matcher. */
function popFieldMark(memo, anchor, quoted) {
  const pos = { x: window.innerWidth / 2, y: 140 };
  popMarkPicker(pos, async (kind, bodyText) => {
    const r = await api("/api/marks/add", "POST", {
      sheetId: `memo:${memo.turn}`,
      kind,
      body: bodyText,
      author: "human",
      anchor: { type: "field", ...anchor },
    }).then((res) => ({ ok: true, res })).catch((e) => ({ error: e.message.replace(/^\d+:\s*/, "") }));
    if (r.ok) {
      toast("put it in the margin of the memo", "info");
      refreshMarkCountsOnly();
      openMemo(memo.turn);
    }
    return r;
  });
  const pop = markPop;
  if (pop) {
    const q = el("blockquote", "mkquote", `“${String(quoted).slice(0, 160)}”`);
    pop.insertBefore(q, pop.querySelector("textarea"));
  }
}

function renderMemoMarksInto(m) {
  const host = document.querySelector(`[data-margin-for="${m.turn}"]`);
  if (!host) return;
  host.innerHTML = "";
  host.append(el("b", null, "written here since"));
  const marks = (S.memoMarks || []).filter((x) => !x.shelvedAt);
  if (!marks.length) {
    host.append(el("div", "mhint", "nothing yet. Mark a question above that it asked and never got answered — the answer then reaches the next summoning instead of staying buried in this memo."));
    return;
  }
  for (const mk of marks)
    host.append(markRow(mk, { onChange: () => { fetchMarks(`memo:${m.turn}`).then((mm) => { S.memoMarks = mm; renderMemoMarksInto(m); refreshMarkCountsOnly(); }); } }));
}
function startRelocate(mark, item) {
  relocating = mark.id;
  toast("select the passage it belongs to — the mark moves there", "info");
  const sel = document.getSelection();
  const once = async () => {
    const a = selectionAnchor();
    if (!a) return;
    const r = await api("/api/marks/add", "POST", {
      sheetId: item.id, kind: mark.kind, body: mark.body, author: "human",
      anchor: { quote: a.quote, before: a.before, after: a.after, block: a.block, start: lineOffset(item._text, a.block ? a.block[0] - 1 : 0) },
    }).then(() => ({ ok: true })).catch((e) => ({ error: e.message }));
    if (!r.ok) { toast(r.error, "error"); return; }
    await api("/api/marks/delete", "POST", { id: mark.id });
    relocating = null;
    document.removeEventListener("mouseup", once);
    reloadViewerMarks();
  };
  document.addEventListener("mouseup", once);
  setTimeout(() => { if (relocating) { relocating = null; document.removeEventListener("mouseup", once); } }, 30000);
}

let marksReload = null; // one repaint at a time
let marksAgain = false; // and a request that arrives mid-repaint is honoured, not dropped

async function reloadViewerMarks() {
  if (marksReload) { marksAgain = true; return marksReload; }
  /* Repaint the sheet from the desk rather than patching the margin in place: the paper itself may have
     moved under the marks while it was open, and stale text wearing fresh marks is the worst of both. */
  const top = $("#viewerBody").scrollTop;
  marksReload = (async () => {
    do {
      marksAgain = false;
      const cur = $("#viewerBody").dataset.id;
      if (!cur) break;
      await openViewer(cur);
      $("#viewerBody").scrollTop = top;
      refreshMarkCountsOnly();
    } while (marksAgain);
  })();
  try { await marksReload; } finally { marksReload = null; }
}

function refreshMarkCountsOnly() {
  api("/api/marks").then((r) => {
    S.markCounts = r.counts || S.markCounts;
    syncTrayBadge();
    renderStacks();
  }).catch(() => {});
}

/* --- the Out-Tray: every desk, oldest first --- */
function syncTrayBadge() {
  /* The number on the button is the number of rows the tray will list: marks, unread memos, and a desk
     holding a question. Anything narrower is a promise the tray cannot keep — and `boot` is the cheap
     source, since it already visits every desk to draw the switcher. Both numbers are the desk's own truth:
     a mark the tray swept is `seen`, so it is not open and is in neither count. */
  let n = 0;
  for (const w of S.boot?.workspaces || []) {
    n += (w.marks || 0) + (w.unreadMemos || 0) + (w.attention?.need === "question" ? 1 : 0);
  }
  if (!S.boot?.workspaces?.length) n = marksWaiting(); // a dead boot leaves the desk's own count standing
  if (S.trayCount != null) n = S.trayCount; // a tray opened this session is the fresher truth
  const b = $("#trayN");
  if (b) b.textContent = n ? String(n) : "";
  const btn = $("#btnTray");
  if (btn)
    btn.title = n
      ? `the out-tray — ${n} thing${n === 1 ? "" : "s"} waiting on you across your desks: marks you made, answers held, memos unread`
      : "the out-tray — nothing is waiting on you";
  btn?.classList.toggle("lit", n > 0);
}

let trayRender = 0; // which openTray call still owns the pane — same seq guard as the viewer

async function openTray() {
  const seq = ++trayRender;
  showScrim("#trayScrim");
  const body = $("#trayBody");
  body.innerHTML = "";
  body.append(el("div", "mhint", "reading every desk…"));
  let r;
  try { r = await api("/api/tray"); } catch (e) { body.innerHTML = ""; body.append(el("div", "", `the desk would not answer: ${e.message}`)); return; }
  if (seq !== trayRender) return; // a newer read is already on its way; a stale one never paints over it
  S.trayCount = Number.isFinite(Number(r.count)) ? Number(r.count) : null;
  syncTrayBadge(); // the number on the button and the list under it are now the same measurement
  body.innerHTML = "";
  const desks = r.desks || [];
  if (!desks.length) {
    body.append(el("div", "trayempty", "nothing is waiting on you. Every memo read, every mark settled or seen, every question answered."));
    return;
  }
  const total = desks.reduce((n, d) => n + d.rows.length, 0);
  const toRead = desks.reduce((n, d) => n + d.rows.filter(trayReadable).length, 0);
  const head = el("div", "trayhead");
  head.append(el("span", null, `${total} waiting on you · oldest first — what has waited longest is what you most nearly missed`));
  if (toRead)
    head.append(
      trayClearButton(
        `mark all read (${toRead})`,
        `every unread memo and every mark row on every desk — ${toRead} of these ${total} rows. A mark becomes seen, which is the margin's own word for that, and lives on in the sheet's margin; a held question stays: that wants an answer, not a click.`,
        () => sweepUnread(null, desks),
      ),
    );
  body.append(head);
  for (const d of desks) {
    const sect = el("div", "traydesk");
    const titled = el("div", "traydeskhead");
    titled.append(el("h4", null, d.name));
    const readable = d.rows.filter(trayReadable);
    if (readable.length)
      titled.append(
        trayClearButton(
          `mark all read (${readable.length})`,
          `every unread memo and every mark row at “${d.name}” — ${readable.length} of this desk's ${d.rows.length} rows. Marks become seen; the question stays.`,
          () => sweepUnread(d, desks),
        ),
      );
    sect.append(titled);
    for (const row of d.rows) sect.append(trayRowButton(d, row));
    body.append(sect);
  }
}

/* What the sweep's verb "read" reaches: an unread memo, and a mark row. A question never — a desk holding
   one waits on a sentence, and no button may pass itself off as having heard one. `orphaned` is a mark too:
   it lost its place in the paper, not its right to be waited on, and the sweep sees it the same way. */
const trayReadable = (row) => row.kind !== "question";

function trayRowButton(d, row) {
  // whose sentence it is stays visible here: "waiting on you" means both the review you owe yourself
  // and the doubt the assistant flagged, and those are different errands
  const pen = row.markKind ? MARK_PEN[row.markKind] : null;
  const icon = pen ? pen.icon : row.kind === "memo" ? "📋" : row.kind === "question" ? (row.review ? "🔍" : "❓") : "⚠";
  const b = el("button", "trayrow", `${icon} ${row.label}`);
  b.type = "button";
  b.title = row.markKind
    ? `${pen.name} — ${pen.pen === "pencil" ? "the assistant's own doubt, waiting for you to settle it" : "your mark, waiting to be worked"} · ${fmtTime(row.at || Date.now())}`
    : `${row.kind} · ${fmtTime(row.at || Date.now())}`;
  b.addEventListener("click", async () => {
    closeScrim("#trayScrim");
    if (d.id !== S.wsId) { await switchDesk(d.id, { reason: "tray" }); return; }
    if (row.kind === "memo") openMemo(row.turn);
    else if (row.sheetId && String(row.sheetId).startsWith("memo:")) openMemo(Number(String(row.sheetId).slice(5)));
    else if (row.sheetId) openViewer(row.sheetId);
    else if (row.questionId) showAsk(row.questionId);
  });
  return b;
}

/* The tray's two sweep buttons (the head line's, and one per desk). Each counts what it will actually
   take, and what it takes is the desk's own rows: an unread memo stops being unread, and a mark goes to
   `seen` — the state the margin already carries for "looked at, no longer owed to the human", which is why
   leaving the tray and being seen are the same event, not two files agreeing with each other. The mark's own
   record then lives where settled marks have always lived: the margin of the sheet it was written on. What
   cannot be read stays standing where it is, so the sweep can never look like it did more than it did. */
function trayClearButton(label, title, fn) {
  const b = el("button", "trayclear", label);
  b.type = "button";
  b.title = title;
  b.addEventListener("click", async () => {
    b.disabled = true; // one sweep per click — the tray repaints under it either way
    try {
      await fn();
    } catch (e) {
      toast(`could not mark those read: ${e.message}`, "error");
      b.disabled = false;
      await openTray(); // and the rows come back honest, not left looking swept
    }
  });
  return b;
}

/* Read everything this tray may read — at one desk, or across the whole house. The server answers with
   what it moved per desk, in both kinds, and that map is exactly what the undo puts back. */
async function sweepUnread(d, desks) {
  const r = await api("/api/tray/read-all", "POST", d ? { ws: d.id } : { all: true });
  const swept = r.swept && typeof r.swept === "object" ? r.swept : {};
  const nm = Number.isFinite(Number(r.memos)) ? Number(r.memos) : 0;
  const nk = Number.isFinite(Number(r.marks)) ? Number(r.marks) : 0;
  const scope = d ? `at “${d.name}”` : "across every desk";
  if (!nm && !nk) {
    toast(`nothing was left to read ${scope} — the tray was a moment out of date`, "info");
    await openTray();
    return;
  }
  const covered = d ? d.rows : desks.flatMap((x) => x.rows);
  const asking = covered.filter((x) => x.kind === "question").length; // the one row no button may answer for
  const parts = [nm ? `${nm} memo${nm === 1 ? "" : "s"}` : "", nk ? `${nk} mark${nk === 1 ? "" : "s"}` : ""].filter(Boolean);
  toast(
    `${parts.join(" and ")} read ${scope}${asking ? ` — ${asking} question${asking === 1 ? "" : "s"} still waiting, and that wants an answer, not a click` : ""}`,
    "info",
    { label: "undo", fn: () => restoreUnread(swept) },
  );
  await openTray(); // measured again from the desk, never from what the tray remembered
}

/* The undo: these memos wear their dot again, and these marks are reopened — which is only honest, since
   what the sweep did to them was set a status, and an undo that left a `seen` mark looking settled while its
   row came back would be the desk telling two stories. Anything another hand settled in between stays
   settled: the store reopens only the marks this button closed. */
async function restoreUnread(swept) {
  await api("/api/tray/unread", "POST", { swept });
  for (const [ws, part] of Object.entries(swept)) {
    // this tab put those dots back with its own hands: it may say so, on the desks it is not looking at
    if (ws !== S.wsId && (part?.memos || []).length) S.deskStates[ws] = "unread";
  }
  loadBoot().then(refreshMarkCountsOnly).catch(() => {});
  await openTray();
}

/* ---------------- viewer ---------------- */
/* ---------------- the margin's fold ----------------
   The marginalia column folds away like any other pane (the side chat, the pad): the paper takes
   the whole viewer back, the marks on the spans keep their underline, and the same button brings
   the column back. The choice is a per-browser preference — remembered across sheets and reloads,
   and only a click applies it, the way the pad's fold works. A sheet without a margin (an image,
   a folder, a binary) carries no button at all. */
const MARGIN_PREF_KEY = "deskwork.margin"; // same one-source-per-browser pattern as the pad fold
const marginFolded = () => { try { return localStorage.getItem(MARGIN_PREF_KEY) === "folded"; } catch { return false; } };
function setMarginFolded(folded, persist = true) {
  const grid = document.querySelector("#viewerBody .sheetgrid");
  if (grid) grid.classList.toggle("folded-margin", !!folded);
  const b = document.querySelector("#viewerMargin");
  if (b) {
    b.setAttribute("aria-pressed", folded ? "false" : "true");
    b.title = folded
      ? "bring the marginalia back — the sheet's own column of work"
      : "fold the marginalia away — the marks on the paper stay";
  }
  if (persist) { try { localStorage.setItem(MARGIN_PREF_KEY, folded ? "folded" : "open"); } catch {} }
}
$("#viewerMargin").addEventListener("click", () =>
  setMarginFolded(!document.querySelector("#viewerBody .sheetgrid")?.classList.contains("folded-margin")));

let viewerRender = 0; // which openViewer call still owns the pane — see the seq guard below

/* ---------------- the trail: the pile this paper was lifted out of ----------------
   Taking one sheet off the desk to read it does not leave the pile behind. The viewer remembers the
   run of papers this one came from — TOP SHEET FIRST, exactly as they lie, with a turn's own memo
   lying over them, because that is what a file is — and ◂ ▸ walks the run without anyone going back
   to the desk and lifting another cover. The trail is a snapshot taken from the DOM at the moment of
   the click, so what you step through is the pile the human was looking at, not what a data structure
   believes; and every open that comes from somewhere else (a banner, a plan row, the shelf) hands over
   its own trail or none, so a stale run of papers can never follow a sheet into a different pile.
   The run wraps: a pile is a stack of paper, not a scroll bar, and the counter says where you are. */
let viewerTrail = null; // { key, who, entries: [{ kind:"item"|"memo", … }], at }
let viewerIndex = null; // the open index popover, if any — one level of its own for Escape to step back from

const itemEntry = (it) => ({
  kind: "item", id: it.id, title: it.title || dsName(it), icon: KIND_META[it.kind]?.icon || "🕶",
  meta: it.kind ? metaLine(it) : "",
});
const memoEntry = (m) => ({ kind: "memo", turn: m.turn, title: m.headline || `turn ${m.turn} memo`, icon: MEMO_ICON, meta: memoStamp(m) });
const sameEntry = (a, b) => !!a && !!b && a.kind === b.kind && (a.kind === "memo" ? a.turn === b.turn : a.id === b.id);

/* One entry per card the human can click: a sheet answers to its id, a memo to its turn, a group cover
   to nothing at all — you do not read a folder, you read the papers in it. */
function trailEntry(node) {
  if (node?.dataset?.id) {
    const it = S.items.find((x) => x.id === node.dataset.id);
    return itemEntry(it || { id: node.dataset.id, title: (node.querySelector(".title")?.textContent || "").trim() });
  }
  if (node?.dataset?.memo) {
    const m = S.memos.find((x) => String(x.turn) === node.dataset.memo);
    return memoEntry(m || { turn: Number(node.dataset.memo) });
  }
  return null;
}

/* The strip's one sentence: which pile, how many papers. Counted from the live entries each time it is
   painted, so a page that has left the desk leaves the sentence saying so as well as leaving the index. */
function trailCaption(t) {
  const noun = t.entries.every((e) => e.kind === "memo") ? "memo" : "paper";
  return `${t.who || "the pile"} · ${t.entries.length} ${noun}${t.entries.length === 1 ? "" : "s"}`;
}

/* The pile as the desk laid it: a card's own `.pile`, top sheet first, plus the memo lying over the
   pile when the pile is a turn's — the memo is the first paper of that file, not a header above it. */
function trailFromNode(node) {
  if (!node?.closest) return null;
  const group = node.closest(".pgroup, .dgroup");
  const cover = group?.querySelector(".sheet.group[data-group]") || null;
  let nodes;
  if (node.classList?.contains("group")) {
    // the cover was clicked through to its papers: the pile top-down, with the memo lying over all of it
    nodes = [...(group?.querySelectorAll(":scope > .pile > .sheet") || [])].reverse();
    if (node.dataset?.memo) nodes.unshift(node);
  } else {
    const pile = node.closest(".pile");
    nodes = (pile ? [...pile.querySelectorAll(":scope > .sheet")] : [node]).reverse(); // DOM is oldest-first; the desk is not
    if (cover?.dataset?.memo && !nodes.includes(cover)) nodes.unshift(cover);
  }
  const entries = nodes.map(trailEntry).filter(Boolean);
  if (entries.length < 2) return null;
  const who = group?.querySelector(".sheet.group[data-group] .title")?.textContent?.trim()
    || node.closest?.(".stack")?.querySelector("h2")?.firstChild?.textContent?.trim();
  return { key: group?.dataset?.group || who || "pile", who: who || "the pile", entries, at: 0 };
}

/* The memo's own file, for the doors inside the memo itself: the memo, then the sheets it says it left. */
function trailForMemo(m, live) {
  const entries = [memoEntry(m), ...(live || []).map(itemEntry)];
  return entries.length > 1 ? { key: `memo:${m.turn}`, who: `turn ${m.turn}`, entries, at: 0 } : null;
}

/* Installing a trail means proving the paper being opened is IN it: a trail the sheet is not part of
   is not this sheet's pile, and a nav strip that lies about where you are is worse than no strip. */
function installTrail(trail, entry) {
  viewerTrail = trail?.entries?.length > 1 && trail.entries.some((e) => sameEntry(e, entry)) ? trail : null;
  if (viewerTrail) viewerTrail.at = viewerTrail.entries.findIndex((e) => sameEntry(e, entry));
  closeViewerIndex();
  renderViewerNav();
}

function viewerStep(dir) {
  const t = viewerTrail;
  if (!t || !t.entries || t.entries.length < 2 || t.at < 0) return false;
  const at = (t.at + dir + t.entries.length) % t.entries.length;
  const e = t.entries[at];
  if (e.kind === "memo") openMemo(e.turn, t); else openViewer(e.id, t);
  return true;
}

function closeViewerIndex() {
  if (!viewerIndex) return;
  viewerIndex.remove();
  viewerIndex = null;
  $("#viewerPos")?.setAttribute("aria-expanded", "false");
}

/* The counter is also the door: one click prints the index of the whole run, the way the dossier's own
   cover does, so jumping to the fifth paper of a long turn is one click rather than four ▸'s. */
function toggleViewerIndex() {
  if (viewerIndex) return closeViewerIndex();
  const t = viewerTrail;
  if (!t || t.entries.length < 2) return;
  viewerIndex = el("div", "vnav-list");
  viewerIndex.setAttribute("role", "menu");
  viewerIndex.append(el("div", "vnav-h", trailCaption(t)));
  t.entries.forEach((e, i) => {
    const b = el("button", "vnav-row" + (i === t.at ? " on" : ""));
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.append(el("span", "vr-no", String(i + 1).padStart(2, "0")), el("span", "vr-ic", e.icon || "🕶"), el("span", "vr-t", e.title));
    if (e.meta) b.append(el("span", "vr-m", e.meta));
    b.title = `${e.title}${e.meta ? ` — ${e.meta}` : ""}`;
    b.addEventListener("click", () => {
      closeViewerIndex();
      if (e.kind === "memo") openMemo(e.turn, t); else openViewer(e.id, t);
    });
    viewerIndex.append(b);
  });
  $("#viewerModal").append(viewerIndex);
  $("#viewerPos").setAttribute("aria-expanded", "true");
  viewerIndex.querySelector(".vnav-row.on")?.focus?.();
}

/* One strip, three controls, in the modal's own name-line where the eye already is. It says how far
   into the pile you are before it says anything else — the count is the fact, the arrows are the means. */
function renderViewerNav() {
  const nav = $("#viewerNav");
  if (!nav) return;
  const t = viewerTrail;
  const live = !$("#viewerScrim").classList.contains("hidden") && !!t && t.entries.length > 1 && t.at >= 0;
  nav.classList.toggle("hidden", !live);
  if (!live) return closeViewerIndex();
  const n = t.entries.length;
  const near = (d) => t.entries[(t.at + d + n) % n];
  $("#viewerPos .vp-n").textContent = t.at + 1;
  $("#viewerPos .vp-total").textContent = n;
  $("#viewerPos .vp-where").textContent = trailCaption(t);
  $("#viewerPrev").title = `the paper above this one — “${near(-1).title}” (←)`;
  $("#viewerNext").title = `the paper below this one — “${near(1).title}” (→)`;
}

$("#viewerPrev").addEventListener("click", () => viewerStep(-1));
$("#viewerNext").addEventListener("click", () => viewerStep(1));
$("#viewerPos").addEventListener("click", toggleViewerIndex);
document.addEventListener("mousedown", (e) => {
  const n = e.target instanceof Element ? e.target : null;
  if (viewerIndex && !n?.closest(".vnav-list") && !n?.closest("#viewerPos")) closeViewerIndex();
});

/* ← and → walk the pile under the hand that is already on the keyboard — which is the hand reading a
   paper. Plain arrows only: Alt+← is the desk switch, and `deskOwnsArrowKeys()` already stands down
   while a dialog is standing, so the two never both answer one keypress. */
window.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || markPop) return;
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if ($("#viewerScrim").classList.contains("hidden")) return;
  const t = e.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
  if (!viewerTrail || viewerTrail.entries.length < 2) return;
  e.preventDefault();
  closeViewerIndex();
  viewerStep(e.key === "ArrowRight" ? 1 : -1);
});


async function openViewer(id, trail = null) {
  const seq = ++viewerRender;
  let r;
  try { r = await api(`/api/items/${id}/content`); }
  catch (e) {
    /* A paper that left the desk since the pile was sketched is not coming back, so it comes out of the
       run: ▸ then moves on to a real page instead of stepping onto the same hole twice. Any other
       failure — a hiccup, a server still waking — leaves the run exactly as the human saw it. */
    const gone = { kind: "item", id };
    if ((e.status === 404 || e.status === 410) && viewerTrail?.entries.some((x) => sameEntry(x, gone))) {
      /* `at` still names the paper on screen — this open never reached the pane — so it moves only when
         the removed page lay above the one being read. */
      const at = viewerTrail.entries.findIndex((x) => sameEntry(x, gone));
      viewerTrail.entries = viewerTrail.entries.filter((x) => !sameEntry(x, gone));
      if (at >= 0 && at < viewerTrail.at) viewerTrail.at -= 1;
      if (viewerTrail.at >= viewerTrail.entries.length) viewerTrail.at = Math.max(0, viewerTrail.entries.length - 1);
      renderViewerNav();
    }
    toast(`could not read sheet: ${e.message}`, "error");
    return;
  }
  const { item, content } = r;
  // opening a sheet the assistant wrote counts as reading the memo it belongs to
  if (item.kind === "artifact" && item.turn) readMemo(item.turn);
  $("#viewerTitle").textContent = `${KIND_META[item.kind]?.icon || ""} ${item.title}`;
  const body = $("#viewerBody");
  body.innerHTML = "";
  body.classList.remove("has-margin");
  /* The margin's selection hook lives on #viewerBody itself, which outlives every sheet. Without this
     removal each sheet you opened added another mouseup listener, so after opening three papers one
     drag of the mouse put three marks in the margin. */
  if (body._markPick) { body.removeEventListener("mouseup", body._markPick); delete body._markPick; }
  body.dataset.id = item.id;
  /* The margin is open BEFORE the paper is painted, so a mark that has been sitting there for three
     days is on the page the instant the sheet is — reading a paper without seeing what you already
     asked of it is how marks get forgotten. Images, folders and binaries cannot hold a span, so they
     get no column at all rather than an empty one. */
  const markable = content.kind === "text" && item.kind !== "folder" && item.kind !== "image";
  S.viewerMarks = markable ? await fetchMarks(item.id) : [];
  // A repaint can lose its race: the desk emits `marks` on an add and the client repaints for itself at
  // the same moment. Whoever started last owns the pane; a stale render painting over a fresh one is how
  // one mark shows up as two.
  if (seq !== viewerRender) return;
  item._text = markable ? content.text : null;
  const pathEl = el("div", "path", item.path);
  body.append(pathEl);
  if (content.kind === "text") {
    if (/\.(md|markdown)$/i.test(item.path)) {
      const d = el("div", "md");
      // { blocks: true } stamps every block with the source lines it came from — the only way a
      // selection made on the rendered page can be turned back into a span in the file
      d.innerHTML = mdToHtml(content.text, { blocks: true });
      body.append(d);
    } else {
      const pre = el("pre", "raw");
      pre.textContent = content.text;
      pre.dataset.s = `1-${String(content.text).split("\n").length}`; // the whole file is one block to mark on
      body.append(pre);
    }
  } else if (content.kind === "image") {
    /* One branch for every picture on the desk — the human's paste and the assistant's screenshot
       alike. The viewer draws it; the "open" button below still hands the file to the OS. */
    const img = el("img");
    img.src = content.url;
    img.alt = item.title;
    img.addEventListener("error", () => {
      img.replaceWith(el("div", "", "the picture could not be read — it may have been moved since this sheet was placed"));
    });
    body.append(img);
    if (content.size) body.append(el("div", "img-note", fmtSize(content.size)));
  } else if (content.kind === "folder") {
    if (content.ref) pathEl.textContent = `${item.path} → ${content.ref}`;
    const pre = el("pre", "raw");
    pre.textContent = content.missing
      ? `(the linked folder isn't there right now — ${content.ref || item.path})`
      : content.entries.join("\n") + (content.total > content.entries.length ? `\n… ${content.total - content.entries.length} more` : "");
    body.append(pre);
  } else body.append(el("div", "", `binary file · ${fmtSize(content.size)}`));
  if (markable) renderMarkLayer(body, item, content);
  // the toggle only exists where a margin can exist, and applies the browser's own choice —
  // a fresh sheet never opens folded by surprise
  $("#viewerMargin").classList.toggle("hidden", !markable);
  if (markable) setMarginFolded(marginFolded());
  // Edit means "rewrite the text of this sheet", so it appears only when there is text to rewrite —
  // an artifact whose bytes are a picture must never offer an empty editor over the image.
  $("#viewerEdit").classList.toggle("hidden", content.kind !== "text" || !EDITABLE.has(item.kind));
  $("#viewerEdit").onclick = () => {
    closeScrim("#viewerScrim");
    openEditorEdit(item, content.text ?? "");
  };
  $("#viewerOpen").classList.remove("hidden");
  $("#viewerOpen").onclick = async () => {
    try { await api(`/api/items/${item.id}/open`, "POST"); }
    catch (e) { toast(`couldn't open “${item.title}”: ${e.message}`, "error"); }
  };
  // the same terminal the sheet card offers — folder sheets only
  $("#viewerTerm").classList.toggle("hidden", item.kind !== "folder");
  $("#viewerTerm").title = `open a terminal at ${item.meta?.ref || item.path}`;
  $("#viewerTerm").onclick = async () => {
    try { await api(`/api/items/${item.id}/terminal`, "POST"); }
    catch (e) { toast(`couldn't open a terminal — ${e.message}`, "error"); }
  };
  /* the same door the sheet wears, for whoever got here by opening the folder instead */
  const g = S.git[item.id];
  $("#viewerDiff").classList.toggle("hidden", item.kind !== "folder" || !g?.repo);
  $("#viewerDiff").textContent = g?.counts?.files ? `Δ ${g.counts.files}` : "Δ";
  $("#viewerDiff").title = g?.repo
    ? g.counts?.files ? `${gitCountLine(g)} — see what changed` : "a git repo with nothing changed since the last commit"
    : "";
  $("#viewerDiff").onclick = () => { closeScrim("#viewerScrim"); openDiff(item.id); };
  $("#viewerDel").classList.remove("hidden");
  $("#viewerDel").onclick = () => {
    closeScrim("#viewerScrim");
    shelfMany([item.id]);
  };
  showScrim("#viewerScrim");
  // the pile you came from, installed once the paper is standing: the strip names a run of papers,
  // and it must never appear beside a sheet that is not part of one
  installTrail(trail, { kind: "item", id: item.id });
}
$("#viewerClose").addEventListener("click", () => closeScrim("#viewerScrim"));

/* ---------------- what changed in a linked folder ----------------
   A folder sheet that points into a git repo asks, after the desk has painted, whether it is a repo
   and what is dirty. Nothing here is fetched while the desk is being painted — the papers land
   first, the Δ arrives after — and nothing is fetched at all for a desk without folder sheets.

   The one question this answers that the turn memo never could is "right now": the memo's numbers
   are measured when a turn ends, and a folder linked five seconds ago has never been measured. */

const gitAge = (ts) => {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)} days ago`;
};

const gitCountLine = (g) => {
  const c = g.counts || {};
  const bits = [`${c.files} file${c.files === 1 ? "" : "s"} changed`, `+${c.added} −${c.removed}`];
  // untracked files are not in `git diff`, so they are never folded into the total — the card and
  // the memo have to agree on that number, and "2 new" is the truth the total cannot carry
  if (c.new) bits.push(`${c.new} new`);
  if (c.deleted) bits.push(`${c.deleted} deleted`);
  return bits.join(" · ");
};

let gitTimer = null;
function scheduleGitProbe(force = false) {
  clearTimeout(gitTimer);
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1));
  idle(() => probeGit(force));
}

async function probeGit(force = false) {
  const runs = [];
  for (const it of S.items.filter((x) => x.kind === "folder")) {
    const cur = S.git[it.id];
    // a repo is worth re-asking after 15s; "not a repo" after a minute, so a plain folder on the
    // desk stops costing a round trip on every single paint
    const ttl = cur?.repo ? 15000 : 60000;
    if (cur && !force && Date.now() - cur.at < ttl) continue;
    runs.push(
      api(`/api/items/${it.id}/git`, "GET", undefined)
        .then((g) => {
          const moved = g?.repo && cur?.counts && cur.counts.files !== g.counts?.files;
          S.git[it.id] = { ...(g || { repo: false }), at: Date.now() };
          if (moved) pulseDelta(it.id);
        })
        // a 404 (not a folder sheet) and a 410 (folder gone) are both a plain "no": no toast, no
        // alarm — the sheet either has no Δ or already says the link is broken
        .catch(() => { S.git[it.id] = { repo: false, at: Date.now() }; }),
    );
  }
  if (!runs.length) return;
  await Promise.allSettled(runs);
  renderStacks(); // once for the whole desk: renderStacks rebuilds every pile
  if (DIFF.open) renderDiffHeader();
}

/* one ring, once: the count moved while you were looking at the sheet */
function pulseDelta(id) {
  const card = document.querySelector(`.sheet[data-id="${id}"]`);
  const b = card?.querySelector(".diff");
  if (!b) return;
  b.classList.remove("pulse");
  void b.offsetWidth; // restart the animation even if the ring only just finished
  b.classList.add("pulse");
  setTimeout(() => b.classList.remove("pulse"), 900);
}

const DIFF = { open: false, id: null, data: null, file: null, ws: false, wrap: false, shown: 4000, seq: 0, busy: false, draft: {} };

async function openDiff(id) {
  const it = S.items.find((x) => x.id === id);
  if (!it) return;
  DIFF.open = true;
  DIFF.id = id;
  DIFF.item = it;
  DIFF.file = null;
  DIFF.data = null;
  DIFF.shown = 4000;
  DIFF.busy = false;
  $("#diffTitle").textContent = `Δ ${it.title}`;
  $("#diffSub").textContent = "";
  $("#diffNote").classList.add("hidden");
  $("#diffList").innerHTML = '<div class="dempty">asking the repo…</div>';
  $("#diffPane").innerHTML = "";
  // the half-written message belongs to this sheet, not to the panel: a folder you came back to
  // should still hold what you were typing when you went looking at another one
  $("#commitMsg").value = DIFF.draft[id] || "";
  hidePushAsk();
  hideCommitNote();
  renderCommitBar();
  showScrim("#diffScrim");
  await loadDiff();
  $("#diffClose").focus?.();
}

function closeDiffPanel() {
  DIFF.open = false;
  DIFF.id = null;
  DIFF.data = null;
  DIFF.file = null;
  DIFF.seq++;
  DIFF.busy = false;
  hidePushAsk();
  hideCommitNote();
  renderCommitBar();
  closeScrim("#diffScrim");
}

async function loadDiff(fresh = false) {
  if (!DIFF.id) return;
  const seq = ++DIFF.seq;
  const keepFile = DIFF.file; // staging something must not send the pane off to another file
  let d;
  try {
    d = await api(`/api/items/${DIFF.id}/git/peek${fresh ? "?fresh=1" : ""}`, "GET", undefined);
  } catch (e) {
    $("#diffList").innerHTML = "";
    $("#diffList").append(el("div", "dempty", `DeskWork could not ask this repo — ${e.message}`));
    return;
  }
  if (seq !== DIFF.seq || !DIFF.open) return; // closed, or moved to another sheet, mid-flight
  if (!d?.repo) {
    $("#diffList").innerHTML = "";
    $("#diffList").append(el("div", "dempty", "this folder isn't in a git repository, so there is nothing to compare it against"));
    renderDiffHeader();
    renderCommitBar();
    return;
  }
  if (keepFile && !(d.files || []).some((x) => x.path === keepFile)) DIFF.file = null;
  DIFF.data = d;
  S.git[DIFF.id] = { ...(S.git[DIFF.id] || {}), repo: true, counts: d.counts, branch: d.branch, at: d.at };
  renderDiffHeader();
  renderDiffList();
  renderCommitBar();
  /* Open on the first entry that has something to read. A conflicted, binary or nested-repo row leads
     a sentence rather than a patch, and a panel that opens on a sentence looks broken even when the
     sentence is right. */
  const list = d.files || [];
  const first = (DIFF.file && list.find((x) => x.path === DIFF.file))
    || list.find((x) => !x.conflict && !x.submodule && !x.binary && x.code !== "?")
    || list.find((x) => !x.conflict && !x.submodule) || list[0];
  if (first) await showDiffFile(first.path);
  else {
    DIFF.file = null;
    $("#diffPane").innerHTML = "";
    $("#diffPane").append(el("div", "dempty", d.noCommits
      ? "nothing has been committed in this repository yet — everything in it is new"
      : `nothing has changed since ${d.head?.sha ? `“${d.head.sha}”` : "the last commit"}${d.head?.subject ? ` — ${d.head.subject}` : ""}. The working tree and the last commit are identical.`));
  }
  renderStacks(); // the card's count is now the panel's count, on the same number
}

function renderDiffHeader() {
  const d = DIFF.data;
  if (!DIFF.open) return;
  const sub = $("#diffSub");
  sub.textContent = "";
  const note = $("#diffNote");
  note.classList.add("hidden");
  note.textContent = "";
  if (!d) {
    sub.textContent = "";
    return;
  }
  if (!d.repo) return;
  const where = d.detached ? "detached HEAD — not on a branch" : d.branch || "no branch";
  const head = d.head ? `${where} · ${d.head.sha} “${d.head.subject}” · ${gitAge(d.head.at)}` : where;
  sub.textContent = d.noCommits
    ? `${where} · nothing has been committed yet`
    : `${head} · ${gitCountLine(d)}`;
  const bits = [];
  if (d.noCommits) bits.push("nothing has been committed yet — everything here is new");
  if (d.conflicts) bits.push(`${d.conflicts} file${d.conflicts === 1 ? " is" : "s are"} in the middle of a merge; DeskWork won't touch them`);
  if (d.outsidePrefix) bits.push(`${d.outsidePrefix} more changed in the rest of ${d.root.split("/").pop()} — you only put ${d.prefix || "a subfolder of it"} on the desk`);
  if (d.truncated) bits.push("this repo has more changes than DeskWork lists — a terminal will show the rest");
  if (bits.length) {
    note.textContent = bits.join(" · ");
    note.classList.remove("hidden");
  }
}

function renderDiffList() {
  const list = $("#diffList");
  const scrolled = list.scrollTop; // a refresh must not throw the human back to the top of the list
  list.innerHTML = "";
  const files = DIFF.data?.files || [];
  if (!files.length) return;
  for (const f of files) {
    const row = el("div", "dfile");
    row.dataset.path = f.path;
    /* The tick box is the staging control and it is a real checkbox, not a decoration: what it shows
       is what the last measurement found in the index, which is why every press ends with a re-read
       rather than with a guess. A conflict and a nested repository have no tick box at all — there is
       nothing here to stage, and a greyed box explains that better than a live one that errors. */
    const box = el("button", "stg");
    box.type = "button";
    box.setAttribute("role", "checkbox");
    if (f.conflict || f.code === "C") {
      box.disabled = true;
      box.title = "in the middle of a merge — DeskWork won't stage a conflict";
    } else if (f.submodule || f.code === "S") {
      box.disabled = true;
      box.title = "a repository of its own — its changes live in there, not here";
    } else {
      box.setAttribute("aria-checked", String(!!f.staged));
      box.setAttribute("aria-label", `${f.staged ? "unstage" : "stage"} ${f.path}`);
      box.title = f.staged
        ? f.unstaged
          ? "staged — and edited again since. Click to take the whole thing out of the commit."
          : "staged: this goes in the commit. Click to take it out."
        : "not staged: click to put it in the commit";
      box.addEventListener("click", (e) => {
        e.stopPropagation();
        stageFiles([f.path], !f.staged); // the box you pressed is put back by the repaint that follows
      });
    }
    row.append(box);

    const b = el("button", "dopen");
    b.type = "button";
    b.append(el("span", `code ${f.code}`, f.code === "?" ? "•" : f.code));    const slash = f.path.lastIndexOf("/");
    const name = el("span", "f");
    if (slash >= 0) {
      name.append(el("span", "dir", f.path.slice(0, slash + 1)));
      name.append(el("span", "base", f.path.slice(slash + 1)));
    } else name.append(el("span", "base", f.path));
    name.title = f.path;
    b.append(name);
    const n = el("span", "n");
    if (f.binary) n.textContent = "binary";
    else if (f.submodule) n.textContent = "sub-repo";
    else if (f.code === "C") n.textContent = "in conflict";
    // a move says where it came from, in the slot the numbers would occupy: a bare +0 −0 would read
    // as work nobody did, and the deleted half of a move is not a deletion the human has to answer for
    else if (f.code === "R" && f.from) {
      n.textContent = `from ${f.from.split("/").pop()}`;
      n.title = `moved from ${f.from}`;
    } else if (f.added === 0 && f.removed === 0) n.textContent = "no lines written";
    else if (f.added === null || f.added === undefined) n.textContent = f.code === "?" ? "new" : "—";
    else n.append(el("span", "a", `+${f.added}`), document.createTextNode(" "), el("span", "r", `−${f.removed}`));
    /* Staged and then edited again is the one state a tick box alone gets wrong — the box says yes
       while the file holds work the commit will not contain. So the row says it in as few words as
       it can find. */
    if (f.staged && f.unstaged && !f.binary && !f.submodule && f.code !== "C") {
      n.textContent = "";
      n.append(
        el("span", "a", `+${f.added ?? 0}`), document.createTextNode(" "), el("span", "r", `−${f.removed ?? 0}`),
        document.createTextNode(" "), el("span", "again", "edited after"),
      );
      n.title = "staged — and edited again since. Only what you staged goes in unless you stage it again.";
    }
    b.append(n);
    b.title = n.title || f.path;
    /* One listener, on the row: the file name is a button so the keyboard has something to focus and
       Enter something to press, and its click arrives here by bubbling. The tick box stops its own
       click dead, which is the whole difference between ticking a file and opening one. */
    row.addEventListener("click", () => showDiffFile(f.path));
    row.append(b);
    list.append(row);
  }
  markDiffCurrent();
  list.scrollTop = scrolled;
}

function markDiffCurrent() {
  for (const b of $("#diffList").children) b.setAttribute("aria-current", String(b.dataset.path === DIFF.file));
}

function stepDiff(delta) {
  const files = DIFF.data?.files || [];
  if (!files.length) return;
  const i = files.findIndex((f) => f.path === DIFF.file);
  const next = files[Math.min(files.length - 1, Math.max(0, (i < 0 ? 0 : i) + delta))];
  if (next && next.path !== DIFF.file) showDiffFile(next.path);
  else if (next) $("#diffPane").scrollTop = delta > 0 ? $("#diffPane").scrollHeight : 0;
}

const DIFF_PANE_SAY = {
  binary: () => el("div", "dbinary", "a binary file changed — there is no text to show"),
  submodule: () => el("div", "dpane-note", "this one is a repository of its own. Its changes live in there, not here."),
  conflict: () => el("div", "dpane-note", "this file is in the middle of a merge. DeskWork won't touch it, and there is no clean diff to show until it is resolved — open a terminal and finish the merge."),
  tooBig: (d) => el("div", "dpane-note", `this file is ${fmtSize(d.bytes)} — too big for DeskWork to read the whole of it. A terminal will.`),
  link: (d) => el("div", "dpane-note", `a link, not a file — it points at ${d.linkTo || "somewhere else"}. Its contents are not part of this folder.`),
  gone: () => el("div", "dpane-note", "this file isn't there any more."),
  empty: () => el("div", "dpane-note", "git reports no difference for this file any more."),
  error: (d) => el("div", "dpane-note", `the repo wouldn't answer about this file — ${d.error || "unknown reason"}`),
};

async function showDiffFile(path) {
  if (!DIFF.id) return;
  DIFF.file = path;
  DIFF.shown = 4000;
  markDiffCurrent();
  const pane = $("#diffPane");
  pane.innerHTML = "";
  pane.append(el("div", "dempty", "reading " + path + "…"));
  const seq = DIFF.seq;
  let d;
  try {
    d = await api(`/api/items/${DIFF.id}/git/diff?file=${encodeURIComponent(path)}${DIFF.ws ? "&ignorews=1" : ""}`, "GET", undefined);
  } catch (e) {
    if (seq !== DIFF.seq) return;
    pane.innerHTML = "";
    pane.append(el("div", "dpane-note", `couldn't read this file's diff — ${e.message}`));
    return;
  }
  if (seq !== DIFF.seq || DIFF.file !== path) return;
  DIFF.patch = d.kind === "patch" ? d.patch : null;
  pane.innerHTML = "";
  if (d.kind !== "patch") {
    const say = DIFF_PANE_SAY[d.kind] || DIFF_PANE_SAY.error;
    pane.append(say(d));
    return;
  }
  const head = el("div", "dpane-meta");
  head.append(el("b", null, path));
  head.append(el("span", null, ` +${d.added} −${d.removed}`));
  if (d.truncated) head.append(el("span", "warn", ` · the first ${fmtSize(d.bytes)} of the patch it wrote`));
  if (DIFF.ws) head.append(el("span", null, " · whitespace ignored"));
  pane.append(head);
  paintPatch(pane, d, path);
  if (!/^@@ /m.test(d.patch) && !d.added && !d.removed) {
    // a mode-only change: git wrote a header and no lines, and the human deserves to know why the
    // pane is empty of colour when the list said this file changed
    pane.append(el("div", "dpane-note", "nothing was written — only its mode changed, like the executable bit"));
  }
  pane.scrollTop = 0;
  /* The pane takes focus so the keyboard can scroll it. It never takes it from a row in the list: a
     human standing on a tick box has somewhere to be, and a repaint they did not ask for must not
     move their place out from under them. */
  if (!$("#diffList").contains(document.activeElement)) $("#diffPane").focus?.();
}

function paintPatch(pane, d, path) {
  const cap = DIFF.shown;
  const body = el("div", "patch-body");
  body.append(patchToDom(d.patch, { cap }));
  const rest = (d.lines || 0) - cap;
  if (d.truncated || rest > 0) {
    const cut = el("div", "dcut");
    cut.append(document.createTextNode(
      d.truncated
        ? `the patch is bigger than DeskWork fetches (${fmtSize(d.bytes)})`
        : `… ${rest.toLocaleString()} more lines of this patch`));
    if (!d.truncated) {
      const more = el("button", "ghost", "show them");
      more.type = "button";
      more.addEventListener("click", () => {
        DIFF.shown += 4000;
        pane.querySelectorAll(".patch-body").forEach((n) => n.remove());
        pane.querySelectorAll(".dcut").forEach((n) => n.remove());
        paintPatch(pane, d, path);
      });
      cut.append(more);
    }
    pane.append(cut);
  }
  pane.append(body);
}

/* ---------------- the Δ panel's controls ----------------
   These four re-read or re-present. The three below them write — and they are the only places in the
   whole app that do. */
$("#diffClose").addEventListener("click", closeDiffPanel);
$("#diffAgain").addEventListener("click", () => { probeGit(true); loadDiff(true); });
$("#diffWrap").addEventListener("click", (e) => {
  DIFF.wrap = !DIFF.wrap;
  $("#diffPane").classList.toggle("wrap", DIFF.wrap);
  e.currentTarget.setAttribute("aria-pressed", String(DIFF.wrap));
});
$("#diffWs").addEventListener("click", (e) => {
  DIFF.ws = !DIFF.ws;
  e.currentTarget.setAttribute("aria-pressed", String(DIFF.ws));
  e.currentTarget.textContent = DIFF.ws ? "showing whitespace changes too" : "ignore whitespace";
  if (DIFF.file) showDiffFile(DIFF.file);
});
$("#diffCopy").addEventListener("click", async () => {
  if (!DIFF.patch) { toast("there is no text diff here to copy", "info"); return; }
  try {
    await navigator.clipboard.writeText(DIFF.patch);
    toast(`copied the diff for ${DIFF.file}`, "info");
  } catch {
    toast("this browser wouldn't let DeskWork write to the clipboard", "error");
  }
});


/* ---------------- staging, committing, pushing ----------------
   Three buttons, and three rules hold them together.

   1. THE PANEL NEVER CLAIMS WHAT IT HAS NOT MEASURED. Every write ends by re-asking the repo, and
      the tick boxes, the tally and the push button are all repainted from that answer. A row left
      reading "staged" after a request that failed is the worst lie this panel can tell — which is
      also why a *failed* write re-asks too: some requests fail after doing part of the work.
   2. ONE WRITE AT A TIME. DIFF.busy is held across the request and every control on the bar obeys
      it. Two commits racing each other would fight over the same index.
   3. STAGE AND COMMIT ARE ONE CLICK; A PUSH IS TWO. A push is the only action here that lets
      anything leave this machine, so it asks once more first — and the sentence it asks with names
      the remote and branch the server measured, never one the browser invented. */

const stagedRows = () => (DIFF.data?.files || []).filter((f) => f.staged);
const unstagedRows = () => (DIFF.data?.files || []).filter((f) => f.unstaged && !f.conflict && !f.submodule);

function commitNote(text, kind = "warn") {
  const n = $("#commitNote");
  n.textContent = text;
  n.className = kind === "" ? "hidden" : kind;
}
function hideCommitNote() { $("#commitNote").className = "hidden"; }

function setBusy(on, line = "") {
  DIFF.busy = !!on;
  if (line) commitNote(line, "work");
  renderCommitBar();
}

/* The write is over — succeeded or not. Ask the repo what it looks like now, rather than assuming
   the button got what it asked for. */
async function settle() {
  DIFF.busy = false;
  await loadDiff(true);
  renderCommitBar();
}

function renderCommitBar() {
  const bar = $("#commitBar");
  const d = DIFF.data;
  const show = !!DIFF.open && !!d?.repo;
  bar.classList.toggle("hidden", !show);
  if (!show) return;

  const staged = stagedRows().length;
  const unstaged = unstagedRows().length;
  const c = d.counts || {};
  const tally = [staged ? `${staged} staged` : "nothing staged"];
  if (unstaged) tally.push(`${unstaged} not staged`);
  if (c.files) tally.push(`+${c.added} −${c.removed}`);
  const t = $("#commitTally");
  t.textContent = tally.join(" · ");
  /* The index belongs to the repository, not to the folder on the desk. Anything staged beyond this
     prefix rides along in the commit, so it is said here, before the button is pressed, rather than
     discovered in the log afterwards. */
  if (d.stagedOutside) {
    t.textContent += ` · ${d.stagedOutside} more staged outside ${DIFF.item?.title || "this folder"} — they come along too`;
    t.classList.add("warn");
  } else t.classList.remove("warn");

  const busy = DIFF.busy;
  $("#stageAll").disabled = busy || !unstaged;
  $("#stageAll").title = unstaged
    ? `put every file here that isn't staged yet into the commit (${unstaged})` // conflicts and nested repos are never offered
    : "everything here is already staged";
  $("#unstageAll").disabled = busy || !staged;
  $("#unstageAll").title = staged ? "take every staged file out of the commit — nothing on disk changes" : "nothing is staged";

  const msg = $("#commitMsg").value.trim();
  const cb = $("#commitBtn");
  cb.textContent = staged ? `commit ${staged} file${staged === 1 ? "" : "s"}` : "commit";
  cb.disabled = busy || !staged || !msg;
  cb.title = busy ? "one at a time" : !staged ? "nothing is staged — tick a file first"
    : !msg ? "write what this commit is for — it is the record you leave yourself"
    : `write the ${staged} staged file${staged === 1 ? "" : "s"} into a commit on “${d.branch || "this branch"}”. One click; git's own hooks still run.`;

  const pt = d.pushTo || {};
  const pb = $("#pushBtn");
  const dest = pt.remote ? `${pt.remote}/${pt.branch}` : "the remote";
  /* "nothing to push" belongs on the button, not only in its tooltip: a control that reads `push to
     origin/main` while sitting disabled invites the human to hunt for what is stopping it. */
  const even = !pt.firstPush && (d.ahead || 0) === 0;
  pb.textContent = !pt.ok || pt.usable === false ? "push" : even ? "nothing to push"
    : pt.firstPush ? `push a new ${pt.branch}` : `push to ${dest}`;
  pb.disabled = busy || !pt.ok || pt.usable === false || even;
  pb.title = busy ? "one at a time"
    : !pt.ok || pt.usable === false ? (pt.reason || "there is nowhere to push this to")
    : !pt.firstPush && (d.ahead || 0) === 0 ? `nothing to push — ${dest} already has every commit here (as of your last fetch)`
    : pt.firstPush ? `${dest} doesn't have “${pt.branch}” yet; this push creates it and remembers it as the upstream`
    : `send ${d.ahead} commit${d.ahead === 1 ? "" : "s"} to ${dest}${(d.behind || 0) > 0 ? ` — careful, it has ${d.behind} you don't have` : ""}`;
}

/* One POST, one busy flag, one place where a failure is said out loud. */
async function gitWrite(action, body, busyLine) {
  if (!DIFF.id || DIFF.busy) return null;
  setBusy(true, busyLine);
  let out = null, err = null;
  try {
    out = await api(`/api/items/${DIFF.id}/git/${action}`, "POST", body);
  } catch (e) {
    err = e;
  }
  await settle(); // including after a failure: the repo may have been changed halfway, and it is the one that knows
  if (err) {
    commitNote(err.message);
    toast(`git ${action} didn't work`, "error");
    return null;
  }
  hideCommitNote();
  return out;
}

/* Focus is the keyboard user's place in the list, and a repaint throws it away: the row that was
   focused is built from scratch after every write. So the place is noted before the request and put
   back afterwards — the same row, the same one of its two controls. */
function captureFocus() {
  const a = document.activeElement;
  if (!a || !$("#diffList").contains(a)) return null;
  const row = a.closest(".dfile");
  return row ? { path: row.dataset.path, part: a.classList.contains("stg") ? ".stg" : ".dopen" } : null;
}

function restoreFocus(where) {
  if (!where) return;
  const row = [...$("#diffList").children].find((r) => r.dataset.path === where.path);
  const n = row?.querySelector(where.part);
  if (n && !n.disabled) n.focus();
}

async function stageFiles(paths, staged) {
  if (!DIFF.id || DIFF.busy || !paths.length) return;
  const place = captureFocus(); // the press that got us here may be about to be rebuilt
  const one = paths.length === 1;
  const out = await gitWrite("stage", { paths, staged },
    staged ? `staging ${one ? paths[0] : paths.length + " files"}…` : `taking ${one ? paths[0] : paths.length + " files"} out of the commit…`);
  if (!out) return;
  restoreFocus(place);
  if (!staged && paths.length > 1) toast(`${paths.length} files out of the commit — nothing on disk changed`, "info");
}

async function commitStaged() {
  if (!DIFF.id || DIFF.busy) return;
  const box = $("#commitMsg");
  const msg = box.value.trim();
  if (!stagedRows().length) { toast("nothing is staged — tick a file first", "info"); return; }
  if (!msg) { box.focus(); commitNote("say what the commit is for"); return; }
  const out = await gitWrite("commit", { message: msg }, "committing…");
  if (!out) return;
  box.value = "";
  if (DIFF.id) DIFF.draft[DIFF.id] = "";
  box.focus?.(); // the commit button goes to sleep the moment it succeeds; focus stays on the message box
  let line = `committed ${out.head?.sha || ""} — ${out.head?.subject || ""}`;
  if (out.outsideStaged) line += ` · ${out.outsideStaged} file${out.outsideStaged === 1 ? "" : "s"} from the rest of the repo came along`;
  toast(line, "info");
}

/* The second click. Its whole job is to name the destination before anything leaves the machine, so
   the words come from the server's push plan and not from anything this tab inferred. */
function showPushAsk() {
  const d = DIFF.data;
  const pt = d?.pushTo || {};
  if (!pt.ok || DIFF.busy) return;
  const ask = $("#pushAsk");
  ask.innerHTML = "";
  const ahead = d.ahead || 0;
  ask.append(el("span", "line", pt.firstPush
    ? `push “${pt.branch}” to ${pt.remote}? the branch isn't there yet — this creates it.`
    : `push ${ahead} commit${ahead === 1 ? "" : "s"} to ${pt.remote}/${pt.branch}?`));
  if ((d.behind || 0) > 0) {
    ask.append(el("span", "warn", ` it already has ${d.behind} you don't have, and DeskWork won't pull — expect it to say no.`));
  }
  const yes = el("button", "yes", "yes, push");
  yes.type = "button";
  yes.addEventListener("click", pushForReal);
  const no = el("button", "ghost", "not yet");
  no.type = "button";
  no.addEventListener("click", hidePushAsk);
  ask.append(yes, no);
  ask.classList.remove("hidden");
  yes.focus?.();
}

function hidePushAsk() {
  const ask = $("#pushAsk");
  if (!ask || ask.classList.contains("hidden")) return;
  const had = ask.contains(document.activeElement); // whoever it was that refused, hand the focus back
  ask.classList.add("hidden");
  if (had) $("#pushBtn").focus?.();
}

async function pushForReal() {
  const pt = DIFF.data?.pushTo || {};
  hidePushAsk();
  const out = await gitWrite("push", {}, `pushing to ${pt.remote || "the remote"}/${pt.branch || ""}…`);
  if (!out) return;
  toast(`pushed to ${out.remote}/${out.branch}${out.firstPush ? " — the branch is new there" : ""}`, "info");
}

$("#stageAll").addEventListener("click", () => stageFiles(unstagedRows().map((f) => f.path), true));
$("#unstageAll").addEventListener("click", () => stageFiles(stagedRows().map((f) => f.path), false));
$("#commitBtn").addEventListener("click", commitStaged);
$("#pushBtn").addEventListener("click", showPushAsk);
$("#commitMsg").addEventListener("input", (e) => {
  if (DIFF.id) DIFF.draft[DIFF.id] = e.target.value;
  hideCommitNote();
  renderCommitBar();
});
/* ⌘↵ / Ctrl+↵ commits; a plain ↵ writes a second line, because a commit message with a body in it
   is a good message and Enter must not become a trigger that fires halfway through one. */
$("#commitMsg").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commitStaged(); }
});


/* Arrow keys walk the file list while the peek is up. Nothing else claims ↑/↓ — Alt+← → is desk
   switching and lives elsewhere — and Escape already closes every scrim, so opening the peek from
   the viewer (which closes the viewer first) costs exactly one press to get back to the desk. */
window.addEventListener("keydown", (e) => {
  if (!DIFF.open || $("#diffScrim").classList.contains("hidden")) return;
  const t = e.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
  if (e.key === "ArrowDown") { e.preventDefault(); stepDiff(1); }
  else if (e.key === "ArrowUp") { e.preventDefault(); stepDiff(-1); }
  else if (e.key === "Home") { e.preventDefault(); stepDiff(-9999); }
  else if (e.key === "End") { e.preventDefault(); stepDiff(9999); }
});


/* ---------------- markdown editor ---------------- */
const TEMPLATES = {
  "feature spec": `# Feature — <name>

## Why
<the problem in one paragraph. who hurts today?>

## What
<the shape of the thing, plain prose>

## User stories
- As <role>, I want <capability>, so <payoff>.

## Acceptance criteria
- [ ] <testable statement>
- [ ] <testable statement>

## Out of scope
<things the assistant must NOT do>

## Open questions
- <question the assistant may ask about>
`,
  "bug report": `# Bug — <one-line symptom>

## Expected
<what should happen>

## Actual
<what happens instead>

## Steps to reproduce
1. 
2. 

## Environment
<version / browser / device / data>

## Suspects
<files, recent changes, hunches — the assistant will dig>
`,
  "research brief": `# Research — <topic>

## Question
<the single question this brief needs answered>

## Why it matters
<decision this feeds>

## Where to look
<repos / docs / competitors / datasets the assistant should check>

## Deliverable
<e.g. one-page comparison table in output/ + findings>

## Time budget
<how deep should the assistant dig?>
`,
  "decision doc": `# Decision — <what we're deciding>

## Context
<forces at play>

## Options
1. **<A>** — pros / cons
2. **<B>** — pros / cons

## Recommendation
<what the assistant should argue, if anything>

## Consequences
<what becomes easy/hard after each>
`,
  blank: ``,
};
let editor = null;
function fillTemplateSelect() {
  const sel = $("#edTemplate");
  sel.innerHTML = "";
  for (const name of Object.keys(TEMPLATES)) {
    const o = document.createElement("option");
    o.value = name;
    o.textContent = name === "blank" ? "from scratch" : name;
    sel.append(o);
  }
  sel.onchange = () => {
    const body = $("#edBody");
    const tpl = TEMPLATES[sel.value] ?? "";
    const cur = body.value.trim();
    if (cur && !confirm("Replace what you wrote with this template?")) { sel.value = editor.template || "blank"; return; }
    body.value = tpl;
    editor.template = sel.value;
    previewNow();
  };
}
function previewNow() { $("#edPreview").innerHTML = mdToHtml($("#edBody").value); }
function openEditorNew(kind) {
  editor = { mode: "new", kind, template: kind === "spec" ? "feature spec" : "blank" };
  $("#edTitle").value = kind === "spec" ? "" : "";
  $("#edBody").value = kind === "spec" ? TEMPLATES["feature spec"] : `# ${new Date().toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}\n\n`;
  $("#edTemplate").classList.toggle("hidden", kind !== "spec");
  $("#edTemplate").value = editor.template;
  previewNow();
  showScrim("#editorScrim");
  $("#edBody").focus();
}
function openEditorEdit(item, text) {
  editor = { mode: "edit", kind: item.kind, itemId: item.id, template: "blank" };
  $("#edTitle").value = item.title;
  $("#edBody").value = text;
  $("#edTemplate").classList.add("hidden");
  previewNow();
  showScrim("#editorScrim");
  $("#edBody").focus();
}
$("#edBody").addEventListener("input", () => { clearTimeout(window.__pt); window.__pt = setTimeout(previewNow, 90); });
$("#edClose").addEventListener("click", () => closeScrim("#editorScrim"));
$("#edSave").addEventListener("click", async () => {
  const title = $("#edTitle").value.trim();
  const body = $("#edBody").value;
  if (!body.trim()) { toast("the sheet is empty — write something first", "warning"); return; }
  try {
    if (editor.mode === "new") await api(`/api/items/${editor.kind === "spec" ? "spec" : "note"}`, "POST", { title: title || undefined, body });
    else await api(`/api/items/${editor.itemId}`, "PUT", { title: title || undefined, body });
    closeScrim("#editorScrim");
    toast("pinned to the desk", "info");
  } catch (e) { toast(`save failed: ${e.message}`, "error"); }
});

/* ---------------- voice note — dictation from the 🎙️ button ----------------
   One trigger: the mic button. Which engine answers is the browser's business. What
   varies between machines are two things nobody can know from inside a page — which
   input device the engine grabs, and whether the page must not still be holding that
   device when the recogniser opens. So the panel works the combinations, quickly, and
   the grey line says which attempt is running and what the engine said back. When
   none of them hear anything, that is said out loud and the box is left ready to type
   into — never a timer smiling at an empty transcript.
*/
let recog = null, asr = null, recTimer = null, recSecs = 0, recActive = false, finalText = "";
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const ASR = window.SpeechRecognizer; // Chrome's on-device recogniser; absent in every other browser
const SR_LABEL = window.SpeechRecognition ? "SpeechRecognition" : window.webkitSpeechRecognition ? "webkitSpeechRecognition" : "";
/* Web Speech is not an engine, it is a phone call: `SpeechRecognition` ships only the client,
   and the words are produced by a distant service the browser is expected to have credentials
   for. Chrome and Safari have them; **Electron does not** — its builds carry no Google speech
   keys, by design. So inside the desktop app the engine answers `start`, `audiostart`, and then
   `error: network` about 300 ms in, for every input and every language, forever. That is not a
   microphone problem and no device rotation can fix it (findings/voice-electron-diagnosis.md).
   These are the codes that mean exactly that, rather than "this device or language is wrong". */
const SERVICE_DEAD = new Set(["network", "service-not-allowed", "servicenotallowed"]);
/* A build with no speech service at all. The UA is the only signal a page gets before it tries,
   and trying costs a permission prompt, a mic light and a scary red error first. Electron's UA
   carries `Electron/<version>`; a Chromium build stripped of Google services (Brave, ungoogled)
   is caught at runtime by the `network` handoff below instead, which is why that path exists
   as a fallback and is not merely belt-and-braces. */
const buildHasNoSpeechService = () => /\bElectron\//.test(navigator.userAgent || "");
let engineLabel = SR_LABEL || (ASR ? "SpeechRecognizer" : "");
let micStream = null, inputs = [], plan = [], planIdx = 0, attemptLabel = "";
let langs = [], langIdx = 0, heard = 0, noSpeech = 0, errLog = [];
let quietWatch = null, quietDue = 0, gaveUp = false, restarts = 0, sessionAt = 0;
let engineEvents = 0, deadAirRuns = 0, attemptJudged = false; // did the engine say ANYTHING this attempt? how many times running?
const QUIET_MS = 2200; // silence one attempt gets before the next combination is tried
const SILENCE_BUDGET = 12000; // total silence tolerated before the panel admits defeat
/* ---------------- the dictation sink ----------------
   The engine ladder, the watchdog and the recorder below are one machine; the sink is
   where its words land and where its state is shown — the voice panel's box, or the pad's
   (#padText, item 3). Exactly one recording runs at a time: startDictation moves it.
   Nothing about the pad sink ever sends: the mic fills the box, the human presses the button. */
let padDictating = false, padDictBase = "", padVoiceMsg = "", padVoiceClock = "0:00";
const VOICE_SINK = {
  scope: "voice-note",
  read: () => $("#voiceText").value,
  write: (v) => { $("#voiceText").value = v; },
  writeHeard: (v) => { $("#voiceText").value = v; }, // this box belongs to the engine while it runs
  focusBox: () => $("#voiceText").focus(),
  status: (m) => { $("#voiceState").textContent = m; },
  timer: (s) => { $("#voiceTimer").textContent = s; },
  diagNode: () => $("#voiceDiag"),
  setRec: (on) => $("#voiceBtn").classList.toggle("rec", !!on),
  pausedMsg: "paused — save when happy, or record more",
  typeHint: "type the note below; it still files as a voice note",
  typeHintSentence: "Type the note below — it files exactly the same way",
  panelOpen: () => !$("#voiceScrim").classList.contains("hidden"),
};
const PAD_SINK = {
  scope: "pad",
  read: () => $("#padText").value,
  write: (v) => { $("#padText").value = v; afterPadText(); },
  // what the engine heard sits behind what the human already typed — one space between
  writeHeard: (v) => {
    $("#padText").value = padDictBase ? (v ? padDictBase.replace(/\s+$/, "") + " " + v : padDictBase) : v;
    afterPadText();
  },
  focusBox: () => $("#padText").focus(),
  status: (m) => { padVoiceMsg = m || ""; renderPad(); },
  timer: (s) => { padVoiceClock = s; renderPad(); },
  diagNode: () => null, // no diag strip on the pad — the voicelog still carries every line
  setRec: (on) => paintPadMic(on),
  pausedMsg: "paused — the words stay in the box, 🎙 picks the mic back up",
  typeHint: "type the correction into the box",
  typeHintSentence: "Type the correction into the box — nothing sends itself",
  panelOpen: () => false, // no post-mortem probe flashing over the pad
};
let sink = VOICE_SINK;
/* One authoritative entry point: give it a sink, it moves the microphone there and starts.
   Returns { stop, running } — the handle the pad's mic button holds. */
function startDictation(next) {
  if (recActive || localActive) {
    if (sink !== next) {
      if (localActive) stopLocal(); // the take finishes into the box it started in
      else stopRec(`moved — one microphone at a time`);
    } else return { stop: () => stopRec(), running: () => recActive || localActive };
  }
  sink = next;
  if (sink.scope === "pad") { padDictating = true; padDictBase = $("#padText").value; padVoiceClock = "0:00"; padVoiceMsg = ""; }
  // the flight recorder names which box this session dictated into
  if (!vl.lines.length)
    vl.start({
      desk: (typeof S !== "undefined" && S.wsId) || "?", page: location.origin,
      sink: sink.scope, trigger: sink.scope === "pad" ? "pad microphone button" : "microphone button",
      engines: engineLabel || (SR || ASR ? SR_LABEL || "SpeechRecognizer" : localReady() ? "whisper local" : "none"),
    });
  else vl.set("sink", sink.scope);
  startRec();
  return { stop: () => stopRec(), running: () => recActive || localActive };
}
const fmtClock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
function armRecTimer() {
  clearInterval(recTimer);
  recTimer = setInterval(() => { recSecs++; sink.timer(fmtClock(recSecs)); }, 1000);
}
/* Every decision below is also written down — console, the log block in this panel,
   and logs/voice-*.jsonl on the server (public/voicelog.js). Dictation lives entirely
   in the page, so a session that fails must leave evidence behind by itself. */
const vl = window.VL || { start() {}, set() {}, ev() {}, trackSettings: () => "(no recorder loaded)", dump: () => "(no recorder loaded)", copy: async () => false, flush() {}, tail: async () => "(no recorder loaded)" };
/* Device names only exist once the microphone has been granted, so a log line written
   before that would say "another input" where it means "the JBL you always use". The
   names seen since are remembered for exactly that line. */
const micLabels = (() => { try { return JSON.parse(localStorage.getItem("deskwork.micLabels") || "{}"); } catch { return {}; } })();
const vev = (tag, d) => { try { vl.ev(tag, d); } catch { /* never at the cost of dictation */ } };
const rememberLabels = () => {
  try {
    for (const d of inputs) { const id = d.deviceId || d.id; if (id && d.label) micLabels[id] = d.label; }
    localStorage.setItem("deskwork.micLabels", JSON.stringify(micLabels));
  } catch {}
};
const vflush = (why) => { try { vl.flush(why); } catch {} };

const vState = (m) => sink.status(m);
const micLabel = (id) => {
  const d = inputs.find((x) => (x.deviceId || x.id) === id);
  return d?.label || micLabels[id] || "another input";
};
const attemptName = (a) => `${a.hold ? "microphone held open" : "microphone released"} · ${a.deviceId ? micLabel(a.deviceId) : "default mic"}`;
/* The engine's own words, kept where they can be read. A failure is only silent if
   nothing anywhere says what happened. */
function vDiag(extra) {
  const d = sink.diagNode();
  if (!d) return;
  const bits = [engineLabel ? `engine ${engineLabel}` : "no engine in this browser"];
  if (engineLabel) bits.push(`lang ${langs[langIdx] || "en-US"}`, `results ${heard}`);
  if (attemptLabel) bits.push(attemptLabel);
  if (inputs.length > 1) bits.push(`${inputs.length} inputs present`);
  if (noSpeech) bits.push(`no-speech ×${noSpeech}`);
  if (errLog.length) bits.push(`errors: ${[...new Set(errLog)].join(", ")}`);
  const checked = Object.keys(inputLevels);
  if (checked.length) bits.push(checkNote(checked[0]));
  if (extra) bits.push(extra);
  d.textContent = bits.join(" · ");
  d.title = "what the browser actually reported";
  d.classList.toggle("hidden", !(recActive || gaveUp || heard || errLog.length || noSpeech));
}
/* engines accept only certain tags. An OS locale like en-RO is real but
   almost never on their list — start() then fails or quietly returns nothing.
   Offer the user's languages, then their base tags, then plain English. */
function langList() {
  const nav = [...new Set([...(navigator.languages || []), navigator.language || "en-US"])];
  const all = [];
  for (const l of nav) {
    const b = l.split("-")[0];
    if (!all.includes(l)) all.push(l);
    if (!all.includes(b)) all.push(b);
  }
  if (!all.includes("en-US")) all.push("en-US");
  return all;
}
function openVoice() {
  sink = VOICE_SINK; // the panel paints its own ids again whatever the pad's mic was doing
  $("#voiceText").value = "";
  finalText = ""; recSecs = 0; heard = 0; noSpeech = 0; errLog = []; gaveUp = false; restarts = 0; langIdx = 0; planIdx = 0; attemptLabel = "";
  $("#voiceTimer").textContent = "0:00";
  langs = langList();
  vState(SR || ASR ? "tap the microphone and speak" : "this browser has no dictation engine — type the note below, it still files as a voice note");
  vDiag();
  refreshInputs();
  showScrim("#voiceScrim");
  setTimeout(() => $("#voiceText").focus(), 80);
  // a build with no speech service says so before the mic is pressed, not after it fails
  if (buildHasNoSpeechService()) {
    vState(localReady()
      ? "this app's build has no cloud dictation — the mic uses whisper on this machine"
      : "this app's build has no cloud dictation — install the local model below (one click), then the mic will work");
    const hint = $("#voiceHint");
    if (hint) hint.textContent = localReady()
      ? `🎙️ transcribes with whisper on this Mac (this build has no cloud dictation). Typing in this box files the same way.`
      : `🎙️ needs the local model below — this build has no cloud dictation. Typing in this box files the same way.`;
  }
  // a fresh session per opening: the environment is recorded first, because half of
  // the reasons a recogniser stays mute are facts about the machine, not about the code
  vl.start({
    desk: (typeof S !== "undefined" && S.wsId) || "?",
    page: location.origin,
    sink: "voice-note",
    engines: engineLabel || "none",
    langs: langs.join(","),
    micWanted: chosenMic() ? micLabel(chosenMic()) : "system default",
  });
  paintVoiceLog();
  // whether this machine can transcribe by itself is worth knowing before the mic is pressed
  paintLocalRow();
  LD.status(true).then((s) => { localStatus = s; paintLocalRow(); }).catch(() => {});
}
$("#voiceClose").addEventListener("click", () => { stopRec(); vflush("panel closed"); closeScrim("#voiceScrim"); });
$("#voiceBtn").addEventListener("click", () => {
  if ((recActive || localActive) && sink !== VOICE_SINK) {
    // one microphone at a time: the note box had it — it gives it up, its words stay behind
    if (localActive) stopLocal();
    else stopRec("moved to the voice panel — the note box keeps what it heard");
    toast("the note box had the microphone — tap 🎙️ again to dictate into this panel", "info");
    return;
  }
  if (localActive) return stopLocal();          // recording for the local model: this press ends it
  if (localWantedOnce) { localWantedOnce = false; return startLocal(); }
  if (recActive) return stopRec();
  startRec();
});

async function releaseMic() {
  if (!micStream) return;
  for (const t of micStream.getTracks()) t.stop();
  micStream = null;
}
async function listInputs() {
  try { inputs = (await navigator.mediaDevices.enumerateDevices()).filter((x) => x.kind === "audioinput"); }
  catch { inputs = []; }
}
/* ---------------- which microphone, and whether it is alive ----------------
   More than one input on a machine is the norm — headsets, interfaces, a display's
   phantom input that macOS happily selects and that records nothing at all. The
   panel lets you name the one you mean, and *check* opens it for a moment and shows
   its level, so you can see whether an input is alive before dictating into it.
   Opening the panel only lists devices; nothing is captured until you press the mic
   or *check* — a dialog is not consent to listen.
*/
const micChoiceKey = "deskwork.voiceInput";
const inputLevels = {}; // deviceId ("" = system default) → peak seen by the last check
const lvlBar = (v) => {
  const blocks = "▁▂▃▄▅▆▇█";
  const n = Math.min(1, Math.max(0, v));
  return blocks[Math.max(0, Math.min(7, Math.round(Math.sqrt(n) * 7)))] + " " + Math.round(n * 100) + "%";
};
const chosenMic = () => { try { return localStorage.getItem(micChoiceKey) || ""; } catch { return ""; } };
const checkNote = (id) => (inputLevels[id] === undefined ? "" : `“${id ? micLabel(id) : "system default"}” last checked at ${lvlBar(inputLevels[id])}`);
function paintInputs() {
  const sel = $("#voiceInput");
  if (!sel) return;
  const want = chosenMic();
  sel.innerHTML = "";
  const add = (v, label, title) => {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = label;
    if (title) o.title = title;
    sel.append(o);
  };
  add("", "system default", "whatever macOS is using right now");
  inputs.forEach((d, i) => {
    const id = d.deviceId || d.id || "";
    if (!id) return;
    add(id, d.label || `input ${i + 1}`, inputLevels[id] !== undefined ? `last check: ${lvlBar(inputLevels[id])}` : "check it to see whether it hears anything");
  });
  sel.value = want;
  if (sel.value !== want) sel.value = "";
  const note = $("#voiceLevel");
  if (note) note.textContent = inputLevels[want] === undefined ? "" : lvlBar(inputLevels[want]);
}
async function refreshInputs() {
  await listInputs();
  rememberLabels();
  paintInputs();
}
let meterStop = null;
function stopMeter() { if (meterStop) { try { meterStop(); } catch {} meterStop = null; } }
/* Measure an input without transcribing it. This is the one measurement that
   separates "that microphone is dead" from "this engine is not transcribing". */
async function checkInput() {
  const sel = $("#voiceInput");
  const id = (sel && sel.value) || "";
  const btn = $("#voiceCheck");
  const out = $("#voiceLevel");
  if (recActive) stopRec("check needs the microphone to itself — dictation stopped");
  if (btn) btn.disabled = true;
  if (out) out.textContent = "…";
  vev("check:start", `${id ? micLabel(id) : "system default"} device=${String(id).slice(0, 8) || "(os default)"}`);
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia(id ? { audio: { deviceId: { exact: id } } } : { audio: true });
  } catch (e) {
    if (out) out.textContent = "";
    if (btn) btn.disabled = false;
    vState(`that input could not be opened (${e.name}) — pick another, or allow the microphone for this page`);
    vev("check:could not open", `${e.name}${e.message ? " — " + e.message : ""}`);
    vDiag();
    return;
  }
  vev("check:opened", vl.trackSettings(stream));
  const AC = window.AudioContext || window.webkitAudioContext;
  let peak = 0, ctx = null, done = null;
  const trace = [];
  const finished = new Promise((r) => (done = r));
  try {
    if (AC) {
      ctx = new AC();
      if (ctx.resume) await ctx.resume().catch(() => {});
      vev("check:audioContext", `${ctx.state} ${ctx.sampleRate}Hz`);
      const srcNode = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      an.smoothingTimeConstant = 0.5;
      srcNode.connect(an);
      const buf = new Uint8Array(an.fftSize);
      const tick = setInterval(() => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        const rms = Math.sqrt(sum / buf.length);
        trace.push(rms);
        if (rms > peak) peak = rms;
        if (out) out.textContent = lvlBar(Math.max(peak, rms));
      }, 110);
      meterStop = () => { clearInterval(tick); try { srcNode.disconnect(); } catch {} try { an.disconnect(); } catch {} };
    }
    setTimeout(done, AC ? 1500 : 600);
  } catch (e) { /* a level meter is a bonus; never a requirement for dictating */ vev("check:meter failed", e.name || e.message); }
  await finished;
  stopMeter();
  for (const t of stream.getTracks()) t.stop();
  if (ctx && ctx.close) ctx.close().catch(() => {});
  if (btn) btn.disabled = false;
  const name = id ? micLabel(id) : "the system default input";
  vev(`check:peak ${lvlBar(peak)}`, `${name}  ${Math.round((AC ? 1500 : 600) / 1000)}s of it: ${spark(trace)}`);
  if (!peak) {
    if (out) out.textContent = AC ? "—" : "";
    vState(AC ? `no signal from ${name} — pick another input, or check System Settings → Sound` : `${name} opened; this browser cannot show its level`);
    vev("check:silent", AC ? "the input opened and carried nothing — a dead or wrong input" : "no AudioContext, so silence here proves nothing");
  } else {
    inputLevels[id] = peak;
    paintInputs();
    vState(`${name} is picking up sound — dictate away`);
    vev("check:alive", `${name} is carrying sound — if the transcript stays empty it is the engine, not the microphone`);
  }
  vDiag();
  vflush("level check");
}
/* rms → a sparkline, so one log line shows the shape of a second and a half of audio. */
const spark = (vals) => {
  const blocks = "▁▂▃▄▅▆▇█";
  if (!vals.length) return "(no samples)";
  const step = Math.max(1, Math.floor(vals.length / 40));
  let s = "";
  for (let i = 0; i < vals.length; i += step) {
    const v = Math.max(...vals.slice(i, i + step));
    s += blocks[Math.max(0, Math.min(7, Math.round(Math.sqrt(Math.min(1, v * 3)) * 7)))];
  }
  return s;
};
/* A meter for a stream the page is already holding. It opens nothing new — it reads
   the capture this attempt already owns — so the log can say "this attempt was handed
   sound" instead of leaving "dead input" and "mute engine" indistinguishable. */
let liveStop = null, livePeak = 0, liveTrace = [];
function attachLiveMeter(stream, label) {
  detachLiveMeter("replaced");
  livePeak = 0; liveTrace = [];
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) { vev("meter:unavailable", "this browser has no AudioContext — the level can't be read here"); return; }
  if (!stream) { vev("meter:nothing to read", label); return; }
  try {
    const ctx = new AC();
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 512; an.smoothingTimeConstant = 0.5;
    src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    const tick = setInterval(() => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / buf.length);
      liveTrace.push(rms);
      if (rms > livePeak) livePeak = rms;
      if (liveTrace.length % 25 === 0) vev(`meter:still sounding`, `${label} peak ${lvlBar(livePeak)} after ${Math.round(liveTrace.length * 120 / 1000)}s`);
    }, 120);
    liveStop = () => {
      clearInterval(tick);
      try { src.disconnect(); } catch {}
      try { an.disconnect(); } catch {}
      try { ctx.close(); } catch {}
      liveStop = null;
    };
    vev("meter:attached", `${label} ctx=${ctx.state}`);
  } catch (e) { vev("meter:error", e.name || e.message); }
}
function detachLiveMeter(why) {
  if (liveTrace.length) vev("meter:detached", `${why ? why + " · " : ""}peak ${lvlBar(livePeak)} over ${Math.round(liveTrace.length * 120 / 1000)}s  ${spark(liveTrace)}`);
  if (liveStop) { try { liveStop(); } catch {} }
  liveTrace = [];
}
$("#voiceInput")?.addEventListener("change", () => {
  const id = ($("#voiceInput").value || "");
  try { localStorage.setItem(micChoiceKey, id); } catch {}
  const note = $("#voiceLevel");
  if (note) note.textContent = inputLevels[id] === undefined ? "" : lvlBar(inputLevels[id]);
  vev("input:chosen", `${id ? micLabel(id) : "system default"} device=${String(id).slice(0, 8) || "(os default)"} — ${recActive ? "restarting the attempt" : "not recording"}`);
  if (recActive) { vState("switching to the input you chose…"); softRestart(() => runAttempt()); }
  else vDiag();
});
$("#voiceCheck")?.addEventListener("click", () => { checkInput(); });

async function startRec() {
  if (localBusy) { vState("the last take is still being transcribed — a second or two"); return false; }
  recActive = true; heard = 0; noSpeech = 0; errLog = []; gaveUp = false; langIdx = 0; restarts = 0; sessionAt = Date.now();
  if (!vl.lines.length) vl.start({ trigger: "microphone button" });
  vev("mic:asked", `${SR_LABEL || "no Web Speech engine"}${ASR ? " + SpeechRecognizer" : ""} · langs ${langs.join(",")} · wanted ${chosenMic() ? micLabel(chosenMic()) : "system default"}`);
  /* A build known to have no speech service is asked once whether the local model is ready —
     the status fetch may still be in flight when the human presses the mic a second after boot. */
  if (buildHasNoSpeechService() && !localStatus) {
    try { localStatus = await LD.status(true); paintLocalRow(); } catch { /* the server may be mid-boot; localReady stays false and the ladder decides */ }
  }
  const noService = buildHasNoSpeechService() || localPreferred;
  vev("engine:order", noService
    ? `the browser's engine is skipped before it is tried — ${buildHasNoSpeechService() ? "this build has no speech service (Electron ships no keys for one)" : "it already failed to reach its service this session"}`
    : "the browser's engine goes first — it needs nothing installed and words arrive while you speak");
  /* The browser's engine goes first — nothing to install, words arrive while you speak — but
     it is not asked when it plainly isn't there, nor after it has already been caught
     answering nothing in this session, nor in a build that has no service to answer with.
     Those cases go to this machine's own model. */
  if (localReady() && ((!SR && !ASR) || noService)) {
    vev("engine:passed over", !SR && !ASR
      ? "this browser has no dictation engine at all — going straight to the local model"
      : buildHasNoSpeechService()
        ? "this build has no speech service (Electron) — going straight to this machine's own model"
        : `this browser's engine already answered nothing ${deadAirRuns}× this session — the local model gets the microphone`);
    return startLocal();
  }
  /* No service and no local model is not a microphone problem either: say what is actually
     missing instead of running a ladder that cannot win. */
  if (noService && !localReady() && !ASR) {
    vState(buildHasNoSpeechService()
      ? `this app's build has no cloud dictation — install the local model in the voice panel, or ${sink.typeHintSentence.charAt(0).toLowerCase() + sink.typeHintSentence.slice(1)}`
      : `the browser's dictation service is unreachable and no local model is installed — ${sink.typeHint}`);
    sink.focusBox();
    vev("engine:none usable", "no reachable speech service and no local model — nothing was ever going to transcribe");
    recActive = false;
    paintLocalRow();
    vDiag(); vflush("no usable engine");
    return false;
  }
  if (!SR && !ASR) {
    vState(`no dictation engine in this browser — ${sink.typeHint}`);
    sink.focusBox();
    vev("engine:none", "neither SpeechRecognition nor SpeechRecognizer exists in this browser — nothing was ever going to transcribe");
    vDiag(); vflush("no engine");
    return;
  }
  // the permission ask is explicit (some builds deny the engine's own request with no
  // prompt at all), and device labels only exist once it has been granted
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    micStream = null;
    recActive = false;
    vState(e.name === "NotAllowedError" ? "microphone permission denied — allow it for this page, then tap the mic again"
      : e.name === "NotFoundError" ? "no microphone found — plug one in and tap the mic again"
      : `microphone unavailable (${e.name}) — check System Settings → Sound`);
    vDiag(`getUserMedia: ${e.name}`);
    vev("mic:denied", `${e.name}${e.message ? " — " + e.message : ""} · secure context ${!!window.isSecureContext} · ${location.origin}`);
    vflush("permission denied");
    return;
  }
  vev("mic:granted", vl.trackSettings(micStream));
  await listInputs();
  rememberLabels();
  paintInputs(); // labels only exist once the microphone has been granted — now they do
  if (!recActive) { vev("mic:stopped early", "the panel was closed or the mic toggled off while the prompt was open"); return; }
  if (ASR && (await asrAvailable())) return startAsr();
  if (!SR) return startAsr();
  engineLabel = SR_LABEL;
  const ids = inputs.map((x) => x.deviceId || x.id).filter(Boolean);
  // whatever the human named first, then the system default, then the rest — each in
  // the plain recipe (device released) and the variant that keeps it held open
  const chosen = chosenMic();
  plan = [];
  if (chosen) plan.push({ hold: false, deviceId: chosen }, { hold: true, deviceId: chosen });
  plan.push({ hold: false, deviceId: null }, { hold: true, deviceId: null });
  for (const deviceId of ids.filter((x) => x !== chosen).slice(0, chosen ? 1 : 2)) plan.push({ hold: false, deviceId });
  planIdx = 0;
  vev("plan:built", `${plan.length} combinations: ${plan.map((a, i) => `${i + 1}) ${attemptName(a)}`).join("  ")}`);
  if (!(await runAttempt("listening — speak freely"))) return;
  sink.setRec(true);
  armRecTimer();
}
async function asrAvailable() {
  if (!ASR || typeof ASR.checkAvailability !== "function") return false;
  try {
    const a = String(await ASR.checkAvailability({ languages: langs.slice(0, 4) }));
    const yes = /available/.test(a) && !/unavailable|unsupported|not-/.test(a);
    vev("asr:checkAvailability", `${a} → ${yes ? "tried first" : "skipped"}`);
    return yes;
  } catch (e) {
    vev("asr:checkAvailability threw", e.name || e.message);
    return false;
  }
}
async function runAttempt(note) {
  const a = plan[Math.min(planIdx, plan.length - 1)] || { hold: false, deviceId: null };
  const where = `attempt ${planIdx + 1}/${plan.length} · ${engineLabel} · ${langs[langIdx] || "en-US"} · ${attemptName(a)}`;
  detachLiveMeter("next attempt");
  await releaseMic();
  attemptLabel = attemptName(a);
  engineEvents = 0; attemptJudged = false; // nothing has been said yet on this attempt
  vev("attempt:start", `${where} — ${a.hold ? "page keeps the input open, then starts the engine" : "input released first, the engine opens it itself"}`);
  try {
    micStream = await navigator.mediaDevices.getUserMedia(a.deviceId ? { audio: { deviceId: { exact: a.deviceId } } } : { audio: true });
    vev("attempt:capture", vl.trackSettings(micStream));
  } catch (e) {
    errLog.push(`getUserMedia:${e.name}`);
    vev("attempt:capture failed", `${where} — ${e.name}${e.message ? " (" + e.message + ")" : ""} → ${a.deviceId ? "trying the next combination" : "no input at all"}`);
    if (a.deviceId) return nextTry() && false; // that input isn't usable — try the next combination
    recActive = false;
    vState(e.name === "NotAllowedError" ? "microphone permission denied — allow it for this page, then tap the mic again" : `microphone unavailable (${e.name}) — ${sink.typeHint}`);
    vDiag(); vflush("no capture");
    return false;
  }
  if (!recActive) { vev("attempt:abandoned", "dictation was stopped while the input was being opened"); return false; }
  if (!a.hold) await releaseMic(); // the plain recipe: the engine opens the device itself
  else attachLiveMeter(micStream, attemptName(a));
  if (!startEngine()) return false;
  vState(note || "listening — speak freely");
  vDiag();
  return true;
}
/* Chrome ships a second, on-device recogniser that needs no speech service at all.
   Where it is available it is the better bet, so it goes first. */
async function startAsr() {
  engineLabel = "SpeechRecognizer (on-device)";
  attemptLabel = "on-device, no speech service";
  try {
    asr = await ASR.create({ languages: langs.slice(0, 4) });
  } catch (e) {
    errLog.push(`create:${e.name || e.message}`);
    asr = null;
    if (SR) { engineLabel = SR_LABEL; const r = await runAttempt("listening — speak freely"); sink.setRec(!!r); return r; }
    recActive = false;
    vState(`the on-device engine could not start (${e.name || e.message}) — ${sink.typeHint}`);
    vDiag();
    return false;
  }
  if (!recActive) return false;
  engineEvents = 0; attemptJudged = false;
  vev("asr:create ok", `SpeechRecognizer accepts ${langs.slice(0, 4).join(", ")}`);
  const bind = (name, fn) => { if (`on${name}` in asr) asr[`on${name}`] = fn; else asr.addEventListener?.(name, fn); };
  /* Logged-only events: everything the on-device recogniser can say that this panel
     ignores. An engine that never says one of these was never handed audio. */
  const logOnly = (name, how) => {
    const fn = (e) => { engineEvents++; vev(`asr:${name}`, how ? how(e) : null); };
    try { asr.addEventListener?.(name, fn); }
    catch { try { if (!asr[`on${name}`]) asr[`on${name}`] = fn; } catch {} }
  };
  logOnly("start", () => "the on-device engine says it started");
  logOnly("speechstart", () => "it hears sound");
  logOnly("speechpassed", () => "sound passed over without being turned into words");
  logOnly("error", (e) => `${e?.name || e?.error || "?"}${e?.message ? " — " + e.message : ""}`);
  bind("speechrecognized", (ev) => {
    engineEvents++;
    const txt = typeof ev?.transcript === "string" ? ev.transcript : (ev?.results?.[0]?.[0]?.transcript) || "";
    if (!txt.trim()) { vev("asr:words EMPTY", "an event arrived carrying no words"); return; }
    heard++;
    clearTimeout(quietWatch); quietWatch = null; quietDue = 0;
    const have = sink.read().replace(/\s+$/, "");
    sink.write(have ? have + " " + txt.trim() : txt.trim());
    vev(`asr:words (${txt.trim().length}ch)`, heard === 1 ? `first words — “${txt.trim().slice(0, 60)}”` : `“${txt.trim().slice(0, 60)}”`);
    vDiag();
  });
  bind("speechend", () => { if (recActive && asr) { engineEvents++; vev("asr:restarting", "speech ended; starting it again"); try { asr.start(); } catch (e) { vev("asr:restart threw", e.name); } } });
  bind("error", (ev) => {
    engineEvents++;
    const what = `${ev?.name || ev?.error || "error"}${ev?.message ? " — " + ev.message : ""}`;
    errLog.push(ev?.name || ev?.message || ev?.error || "error");
    vev("asr:error", `${what} → ${heard ? "words already in hand, carrying on" : "nothing heard yet, moving on"}`);
    vDiag(); if (!heard) nextTry();
  });
  try { asr.start(); vev("asr:start called", `waiting for the first word (silence gets ${QUIET_MS}ms)`); }
  catch (e) {
    errLog.push(`start:${e.name}`);
    vev("asr:start threw", `${e.name}${e.message ? " — " + e.message : ""}`);
    if (SR) { engineLabel = SR_LABEL; return runAttempt("listening — speak freely"); }
    recActive = false;
    vState(`could not start dictation (${e.name}) — ${sink.typeHint}`);
    vDiag(); vflush("on-device start threw");
    return false;
  }
  sink.setRec(true);
  vState("listening — speak freely");
  vDiag();
  armQuiet();
  if (!recTimer) armRecTimer();
  return true;
}
/* The engine has answered only if it handed us words. "no-speech" is not an answer —
   it is the engine reporting that it heard nothing, which is exactly the failure that
   used to leave this box smiling and empty. So the clock is armed once and may only be
   armed sooner, never later: silence must not reset its own watchdog. */
function armQuiet(ms) {
  const w = Math.max(0, ms === undefined ? QUIET_MS : ms);
  if (quietWatch && quietDue <= Date.now() + w) return;
  clearTimeout(quietWatch);
  quietDue = Date.now() + w;
  quietWatch = setTimeout(() => {
    quietWatch = null; quietDue = 0;
    if (recActive && !heard) { vev("watchdog:silence", `${w}ms passed with nothing back from ${attemptLabel || "this attempt"} — moving on`); nextTry(); }
  }, w);
}
function nextTry() {
  if (!recActive) return false;
  /* Is the engine mute, or is it merely not hearing? An engine that answers no-speech has
     opened a microphone and is listening — that is a device or language question, and the
     rotation below is the right medicine. An engine that says NOTHING AT ALL — no start,
     no soundstart, no error, no end — never got as far as a microphone, and swapping one
     for another is theatre. Two dead-air attempts on different inputs is proof enough. */
  if (engineEvents === 0) {
    if (!attemptJudged) { // one attempt is judged once, however many ways it fails
      attemptJudged = true;
      deadAirRuns++;
      vev("attempt:dead air", `${attemptLabel || "this attempt"}: the engine reported nothing whatsoever — not that it opened a microphone, not that it heard silence, not an error (${deadAirRuns} attempt(s) running)`);
    }
  } else {
    if (deadAirRuns) vev("attempt:spoke again", `${engineEvents} engine event(s) on ${attemptLabel || "this attempt"} — the rotation is worth continuing`);
    deadAirRuns = 0;
  }
  if (deadAirRuns >= 2) {
    vev("service:mute", `${deadAirRuns} inputs in a row answered nothing at all — this is the browser's speech service, not the microphone`);
    localPreferred = true; // the engine had its chances; the next press of the mic goes local
    vev("local:preferred", localReady() ? "the microphone button will now use this machine's own model" : "no local model installed — the panel can only tell the human to type");
    vev("probe:suggested", `${location.origin}/voice-probe.html tries the minimal, the continuous and the app's own recipe — if all three stay silent, no page code can help this browser`);
    giveUp("dead-air");
    return false;
  }
  if (Date.now() - sessionAt > SILENCE_BUDGET) {
    vev("budget:spent", `${Math.round((Date.now() - sessionAt) / 1000)}s since the mic was tapped, cap is ${SILENCE_BUDGET / 1000}s of silence — giving up`);
    giveUp(); return false;
  }
  if (planIdx + 1 < plan.length) {
    planIdx++;
    vState(`nothing yet — trying the ${attemptName(plan[planIdx])}`);
    vev("rotate:input", `nothing came from ${attemptLabel || "the last attempt"} → now ${attemptName(plan[planIdx])}`);
    softRestart(() => runAttempt());
    return true;
  }
  if (langIdx + 1 < langs.length) {
    langIdx++;
    planIdx = 0;
    vState(`nothing heard in ${langs[langIdx - 1]} — asking the engine in ${langs[langIdx]}`);
    vev("rotate:language", `nothing heard in ${langs[langIdx - 1]} → asking in ${langs[langIdx]}`);
    softRestart(() => runAttempt());
    return true;
  }
  vev("rotate:exhausted", `${plan.length} input combination(s) × ${langIdx + 1} language(s) tried, nothing to show for it`);
  giveUp();
  return false;
}
function softRestart(then) {
  if (recog) { try { recog.onend = null; recog.onresult = null; recog.onerror = null; recog.stop(); } catch {} recog = null; }
  if (asr) { try { asr.stop?.(); } catch {} asr = null; }
  setTimeout(() => { if (recActive) then(); }, 150);
}
function giveUp(why) {
  gaveUp = true;
  const checked = Object.keys(inputLevels);
  const proof = checked.length ? ` You checked ${checkNote(checked[0])} — ${inputLevels[checked[0]] > 0.01 ? "that input is alive, so it is this engine that is not transcribing" : "that input heard nothing either; pick the one you actually speak into"}.` : "";
  const dead = why === "dead-air";
  const localOffer = localReady() ? ` Or press 🎙️ again — this machine can transcribe by itself (whisper ${localStatus.model.name}, nothing leaves this laptop).` : "";
  vev("give-up", dead
    ? `nothing will come of this engine: across ${deadAirRuns} inputs it never once replied — not a start, not a no-speech, not an error. The microphone is not in question${checked.length ? `; the level said ${checkNote(checked[0])}` : ""}`
    : `the engine produced nothing across ${plan.length} input combination(s) and ${langIdx + 1} language(s)` +
      (noSpeech ? `; it answered no-speech ${noSpeech}× — it was listening and heard no speech` : "; it never reported an error and never returned a result") +
      (checked.length ? `; the level check said ${checkNote(checked[0])}` : "; no level was ever measured"));
  stopRec(dead
    ? `this browser's speech service never answered the page — it did not report opening a microphone, hearing silence, or failing, on any input it was given.${proof} No microphone or language can fix that from inside a web page. ${sink.typeHintSentence} — or dictate with the system itself (press the 🌐 key twice) and it types straight into this box.${localOffer}`
    : `this browser's dictation engine heard nothing${noSpeech ? ` (it answered no-speech ${noSpeech}×)` : ""}, whatever device and language it was given.${proof} ${sink.typeHintSentence}.${localOffer}`);
  sink.focusBox();
  vflush(dead ? "engine never answered" : "gave up");
  postMortemProbe();
}
/* The last thing a failed session does is measure the input it just gave up on. That
   measurement is the one that separates a dead input from a mute engine, so it must not
   wait for the human to remember to press *check* before the panel admitted defeat. */
function postMortemProbe(quiet) {
  const want = chosenMic();
  if (inputLevels[want] !== undefined) { vev("probe:already measured", checkNote(want)); vflush("probe"); return; }
  if (!quiet) vState("re-checking that input for the log…");
  vev("probe:why", "no level was measured for the input in use — measuring it now so the log can name the culprit");
  setTimeout(() => { Promise.resolve().then(() => checkInput()).catch(() => {}); vflush("post-mortem probe"); }, 300);
}
function startEngine() {
  recog = new SR();
  recog.lang = langs[langIdx] || "en-US";
  recog.continuous = true;
  recog.interimResults = true;
  vev("engine:new", `${engineLabel} lang=${recog.lang} continuous interimResults`);
  /* The events this panel never acted on, bound for the log alone — they are what tell
     us where the audio died. An engine that says start but never soundstart is reading a
     different input; one that says soundstart then nomatch heard you and returned
     nothing. Behaviour below is untouched. */
  for (const name of ["start", "audiostart", "soundstart", "soundend", "speechstart", "speechend", "nomatch"]) {
    try {
      recog[`on${name}`] = () => {
        engineEvents++;
        vev(`engine:${name}`, name === "nomatch"
          ? "it heard sound and handed back no transcript" : "the engine reports it got this far");
      };
    } catch { /* an old engine may reject the name; the log is never worth a throw */ }
  }
  recog.onresult = (e) => {
    engineEvents++;
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      const t = (r[0] && r[0].transcript) || "";
      if (!t.trim()) continue;
      if (r.isFinal) finalText += t.trim() + "\n";
      else interim += t;
    }
    const box = (finalText + " " + interim).trim();
    if (box) { heard++; clearTimeout(quietWatch); quietWatch = null; quietDue = 0; }
    sink.writeHeard(box);
    vev(box ? `engine:result ${heard === 1 ? "(first words)" : "(more words)"}` : "engine:result EMPTY",
      `${e.results.length} result(s) · final ${finalText.trim().length}ch + interim ${interim.length}ch` +
      (box ? ` · “${box.slice(0, 60)}”` : " · the engine handed back blank space"));
    vDiag();
  };
  recog.onerror = (e) => {
    engineEvents++;
    const code = e.error || "unknown";
    if (code === "no-speech" || code === "aborted") {
      if (code === "no-speech") {
        noSpeech++;
        vev(`engine:error no-speech ×${noSpeech}`, heard ? "words came before this, so this is only a pause" : "it was listening and reports it heard no speech at all");
        vDiag(); if (!heard) armQuiet(1000);
      } else vev("engine:error aborted", "a restart cut the running session short");
      return; // silence between utterances: onend resumes
    }
    errLog.push(code);
    vev(`engine:error ${code}`, `${e.fatal ? "fatal · " : ""}${Date.now() - sessionAt}ms into the session, ${noSpeech} no-speech, ${heard} result(s), ${attemptLabel || "no attempt named"}`);
    vDiag();
    /* The service is not answering — and no input, language or restart changes that. This is the
       one failure a browser engine cannot come back from (Electron: always; a Chromium build
       without Google's keys or a network that eats the endpoint: sometimes). Rather than spend
       the session on combinations that cannot win, hand the microphone to the model on this
       machine in the same press, and remember the verdict for the rest of the session. */
    if (SERVICE_DEAD.has(code)) {
      localPreferred = true;
      const local = localReady();
      vev("service:unreachable", `${engineLabel} answered ${code} after ${Date.now() - sessionAt}ms — this engine's speech service is not available to the page${local ? "; handing the microphone to this machine's own model" : "; and no local model is installed here"}`);
      softRestart(() => {}); // the browser engine is closed before the recorder takes the mic
      /* The dead engine's silence clock is still armed, and it would fire mid-take and drag a
         fresh Web Speech attempt in on top of the recorder. The handoff ends that attempt's
         bookkeeping as well as its process. */
      clearTimeout(quietWatch); quietWatch = null; quietDue = 0;
      if (local) {
        recActive = false; // startLocal owns the session from here
        startLocal().then((ok) => {
          if (!ok) vState(`this browser's dictation service is unreachable — ${sink.typeHintSentence.charAt(0).toLowerCase() + sink.typeHintSentence.slice(1)}`);
        });
        return;
      }
      gaveUp = true;
      stopRec(buildHasNoSpeechService()
        ? `this app's build has no cloud dictation — Electron ships no speech service. Install the local model (whisper, one click in the voice panel) and the mic will work here, or ${sink.typeHint}.`
        : `this browser's speech service is unreachable — it needs a connection it did not get. Install the local model in the voice panel (it transcribes on this machine), or ${sink.typeHint}.`);
      sink.focusBox();
      paintLocalRow(); // the panel must show the install button right where the failure happened
      return;
    }
    if (code === "audio-capture") { softRestart(() => nextTry()); return; } // no usable capture this way — next combination
    if (code === "language-not-supported" || code === "languageunsupported") {
      if (langIdx + 1 < langs.length) { langIdx++; planIdx = 0; softRestart(() => runAttempt(`listening — ${langs[langIdx]}…`)); return; }
      gaveUp = true;
      stopRec(`no dictation voice installed for ${langs.join(" / ")} — install one in System Settings → Keyboard → Dictation, or ${sink.typeHint}`);
      return;
    }
    const why = {
      "not-allowed": "microphone permission denied — allow it for this page and tap the mic again",
      notallowed: "microphone permission denied — allow it for this page and tap the mic again",
      "service-not-allowed": "this browser blocked dictation for the page — allow the microphone, then reload",
      servicenotallowed: "this browser blocked dictation for the page — allow the microphone, then reload",
      "audio-capture": "no microphone the engine can use — check System Settings → Sound, then tap the mic again",
      audiocapture: "no microphone the engine can use — check System Settings → Sound, then tap the mic again",
      network: "this browser's speech service is unreachable — it needs a connection it did not get",
    }[code];
    if (!why) { armQuiet(800); return; } // unknown noise: let the silence clock decide
    gaveUp = true;
    stopRec(`dictation stopped: ${why}`);
    sink.focusBox();
  };
  recog.onend = () => {
    if (!recActive || !recog) return;
    engineEvents++;
    vev(`engine:end ×${restarts + 1}`, "the session closed itself" + (noSpeech ? ` after ${noSpeech} no-speech` : "") + (heard ? ` with ${heard} result(s) in hand` : " and not one word") + "; restarting in a moment");
    if (++restarts > 400) { stopRec("dictation kept closing on its own — type the note below, or tap the mic to try again"); return; }
    // Chrome closes continuous sessions on pauses; restart only after end lands,
    // never from inside start's own error. Back off while it stays mute.
    setTimeout(() => { if (recActive && recog) { try { recog.start(); } catch (e) { vev("engine:restart threw", `${e.name} — the engine would not start again`); } } }, noSpeech > 5 ? 900 : 250);
  };
  try { recog.start(); vev("engine:start called", "now waiting for sound, then for words"); }
  catch (e) {
    errLog.push(`start:${e.name}`);
    vev("engine:start threw", `${e.name}${e.message ? " — " + e.message : ""}`);
    if (!nextTry()) {
      gaveUp = true;
      stopRec(`could not start dictation (${e.name === "NotAllowedError" ? "microphone permission denied" : e.name}) — ${sink.typeHint}`);
    }
    return false;
  }
  armQuiet(); // every fresh attempt gets its own silence clock
  return true;
}
function stopRec(note) {
  const wasRecording = recActive;
  const panelOpen = sink.panelOpen();
  recActive = false;
  clearTimeout(quietWatch);
  quietWatch = null; quietDue = 0;
  const txt = (sink.read() || "").trim();
  detachLiveMeter("dictation stopped");
  vev("stop", `${note || "paused"} · ${recSecs}s on the clock · ${heard} result(s) · ${noSpeech} no-speech · ${restarts} restart(s)` +
    `${errLog.length ? ` · errors ${[...new Set(errLog)].join(", ")}` : " · no engine errors"} · ` +
    (txt ? `${txt.length} characters in the box, ending “${txt.slice(-40)}”` : "the box stayed empty"));
  if (recog) { try { recog.onend = null; recog.onresult = null; recog.onerror = null; recog.stop(); } catch {} recog = null; }
  if (asr) { try { asr.abort?.(); asr.stop?.(); } catch {} asr = null; }
  stopMeter();
  releaseMic();
  const cb = $("#voiceCheck");
  if (cb) cb.disabled = false;
  clearInterval(recTimer);
  recTimer = null;
  sink.setRec(false);
  vState(note || sink.pausedMsg);
  vDiag();
  /* Stopped by hand with an empty box: measure the input quietly, so the log answers
     "was it me, or was it the engine" without anyone hunting for the *check* button.
     Only while the panel is open — a panel that closed gets no flashing microphone. */
  if (wasRecording && panelOpen && !gaveUp && !txt && !skipProbeOnce) postMortemProbe(true);
  skipProbeOnce = false;
  // the pad keeps its own shape: the bar returns to its normal line a beat after the note
  if (wasRecording && sink.scope === "pad") {
    padDictating = false;
    $("#padHint").textContent = note || sink.pausedMsg;
    clearTimeout(padNoteTimer);
    padNoteTimer = setTimeout(() => { if (!padDictating && !recActive) renderPad(); }, 4000);
  }
}
/* Anything written into this box by hand — a correction, a system dictation utility,
   a paste — outranks the engine. The engine steps back rather than overwriting it a
   beat later. */
/* Anything written into a dictated box by hand — a correction, a system dictation utility,
   a paste — outranks the engine. The engine steps back rather than overwriting it a
   beat later. One guard for both boxes: the voice panel's and the pad's. */
function typedOverEngine(scope) {
  if (!recActive || sink.scope !== scope) return;
  finalText = sink.read() + "\n";
  heard++;
  clearTimeout(quietWatch); quietWatch = null; quietDue = 0;
  vev("typed over the engine", "the box changed by hand, so the engine steps back — this is not a dictation failure");
  stopRec(sink.scope === "pad"
    ? "your typing takes the box — what was dictated stays, nothing sends itself"
    : "taking this box — what you typed stays as written. Save when happy, or tap 🎙️ again");
}
$("#voiceText").addEventListener("input", () => typedOverEngine("voice-note"));
$("#voiceSave").addEventListener("click", async () => {
  const text = $("#voiceText").value.trim();
  if (!text) { toast("no transcript yet", "warning"); vev("save refused", "the box was empty, so nothing was filed"); vflush("empty save"); return; }
  stopRec();
  const when = new Date();
  const title = `voice note ${when.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
  const body = `# 🎙 ${title}\n\n> dictated ${when.toLocaleString()}${recSecs ? ` · ~${recSecs}s of speech` : ""}\n\n${text}\n`;
  vev("save", `${title} · ${text.length} characters · engine ${engineLabel || "none"} · heard ${heard} time(s)`);
  vflush("saved a note");
  try {
    await api("/api/items/note", "POST", { title, body, kind: "voice", meta: { speechSeconds: recSecs || null } });
    closeScrim("#voiceScrim");
    toast("voice note filed on the desk", "info");
  } catch (e) { toast(`save failed: ${e.message}`, "error"); vev("save failed", e.message); vflush("save failed"); }
});
/* The log block is painted by the recorder itself (public/voicelog.js) — it owns the
   shape of its own lines. This panel asks for a repaint when it opens and wires the
   buttons that hand the log over. */
function paintVoiceLog() { try { vl.paint && vl.paint(); } catch {} }
$("#voiceLogCopy")?.addEventListener("click", async () => {
  const ok = await vl.copy(false);
  vev("log copied", ok ? "this session's log is on the clipboard" : "the browser refused the clipboard — select the text and copy it by hand");
  toast(ok ? "dictation log copied — paste it to the assistant" : "could not copy — select the log text and copy it", ok ? "info" : "warning");
});
$("#voiceLogAll")?.addEventListener("click", async () => {
  const ok = await vl.copy(true);
  vev("log copied", ok ? "every recent session on this machine is on the clipboard" : "the browser refused the clipboard");
  toast(ok ? "every recent dictation session copied" : "could not copy the log", ok ? "info" : "warning");
});
$("#voiceLogToggle")?.addEventListener("click", () => {
  const box = $("#voiceLogBox");
  box.classList.toggle("collapsed");
  $("#voiceLogToggle").textContent = box.classList.contains("collapsed") ? "show log" : "hide log";
  paintVoiceLog();
});

/* ---------------- dictation with this machine's own model ----------------
   The browser's recogniser is somebody else's service wearing a browser's clothes;
   whisper.cpp is this computer's, and it answers. The panel still tries the browser first —
   nothing to install, and words appear while you speak — and comes here when that engine is
   absent, when it has been caught answering nothing this session, or when the human asks for
   it directly. The audio is a 16 kHz WAV posted to this same server; nothing leaves the
   laptop.

   Unlike the browser engine, this one has no end-of-speech sense of its own: you press the
   microphone to stop, and only then is the recording transcribed.
*/
const LD = window.LocalDictation || {
  supported: () => false,
  status: async () => ({ ready: false, error: "asr.js did not load", install: { phase: "unknown", log: [] } }),
  install: async () => { throw new Error("asr.js did not load"); },
  start: async () => { throw new Error("asr.js did not load"); },
  stop: () => null, cancel() {}, transcribe: async () => { throw new Error("asr.js did not load"); },
  CAP_SECONDS: 300,
};
let localStatus = null, localActive = false, localPreferred = false, localBusy = false;
let localWantedOnce = false, skipProbeOnce = false, installTimer = null;
const localReady = () => !!(localStatus && localStatus.ready && LD.supported());

function paintLocalRow() {
  const box = $("#voiceAsr"), state = $("#voiceAsrState"), btn = $("#voiceAsrBtn"), use = $("#voiceAsrUse");
  if (!box || !state) return;
  const s = localStatus || {};
  const inst = s.install || {};
  let text;
  if (!localStatus) text = "checking whether this machine can transcribe by itself…";
  else if (!LD.supported()) text = "this browser cannot capture audio at all";
  else if (s.reachable === false) text = `the DeskWork server is not answering (${s.error || "?"})`;
  else if (inst.running) { text = `installing — ${inst.step || "working"}${inst.percent ? ` ${inst.percent}%` : ""}`; LD.poll(); }
  else if (inst.phase === "failed") text = `the install stopped: ${inst.error}`;
  else if (s.ready) text = `whisper ${s.version || ""} · ${s.model.name}${s.englishOnly ? " (English)" : ""} · ready — press 🎙️, speak, press again`;
  else if (!s.binary) text = "not installed here — whisper.cpp, one click, audio never leaves this machine";
  else text = `whisper ${s.version || ""} is here but the model is not`;
  state.textContent = text;
  state.classList.toggle("wait", !!inst.running);
  state.classList.toggle("quiet", !!localStatus && !s.ready && !inst.running);
  const needInstall = !!localStatus && LD.supported() && !s.ready && !inst.running && s.reachable !== false;
  btn.classList.toggle("hidden", !needInstall);
  btn.disabled = !!inst.running;
  btn.textContent = !s.binary ? "install whisper" : "get the model";
  btn.title = !s.binary
    ? `what it runs:\n  brew install whisper-cpp${s.can && !s.can.brew ? "\n  (no Homebrew here — it builds from source with git + cmake into vendor/)" : ""}\nthe exact steps appear in the server terminal`
    : `downloads ggml-${(s.model && s.model.name) || "base.en"}.bin (about 148 MB) into models/ on this machine`;
  use.classList.toggle("hidden", !s.ready || localActive || recActive);
  box.title = (inst.log || []).slice(-8).map((l) => l.line).join("\n");
}

$("#voiceAsrBtn")?.addEventListener("click", async () => {
  const s = localStatus || {};
  vev("local:install asked", `binary=${s.binary || "missing"} model=${s.model && s.model.present ? "present" : "missing"} brew=${s.can && s.can.brew ? "yes" : "no"} git=${s.can && s.can.git ? "yes" : "no"} cmake=${s.can && s.can.cmake ? "yes" : "no"}`);
  vState("installing the local model — it happens in the server terminal and takes a minute or two");
  try { await LD.install(); } catch (e) { vev("local:install could not start", e.message); vState(`the install could not start: ${e.message}`); }
  localStatus = null; paintLocalRow();
  if (installTimer) clearInterval(installTimer);
  installTimer = setInterval(async () => {
    localStatus = await LD.status(true).catch(() => localStatus);
    paintLocalRow();
    const st = localStatus || {};
    if (st.ready || (st.install && st.install.phase === "failed") || st.reachable === false) {
      clearInterval(installTimer); installTimer = null;
      vev(st.ready ? "local:install finished" : "local:install failed",
        st.ready ? `${st.binary} · ggml-${st.model.name}.bin · ${Math.round(st.model.bytes / 1048576)} MB` : (st.install && st.install.error) || st.error);
      vState(st.ready ? "the local model is ready — tap the microphone and dictate"
        : `the install stopped: ${(st.install && st.install.error) || st.error || "the server did not answer"}`);
      paintLocalRow();
    }
  }, 1500);
});
$("#voiceAsrUse")?.addEventListener("click", () => {
  if (recActive || localActive) { vState("dictation is already running — press the microphone to stop it first"); return; }
  vev("local:asked directly", "the human chose this machine's model over the browser's engine");
  startLocal();
});

async function startLocal() {
  if (localBusy || localActive) return false;
  localBusy = true;
  recActive = true; localActive = true;
  heard = 0; noSpeech = 0; errLog = []; gaveUp = false; restarts = 0; sessionAt = Date.now(); recSecs = 0;
  engineLabel = `whisper ${localStatus?.version || ""} (local)`;
  const want = chosenMic();
  attemptLabel = `local model · ${want ? micLabel(want) : "system default"}`;
  vev("local:start", `${attemptLabel} · ggml-${localStatus?.model?.name || "?"} · up to ${Math.round((LD.CAP_SECONDS || 300) / 60)} min per take`);
  if (!vl.lines.length) vl.start({ trigger: "local model" });
  try {
    micStream = await navigator.mediaDevices.getUserMedia(want ? { audio: { deviceId: { exact: want } } } : { audio: true });
  } catch (e) {
    micStream = null; recActive = false; localActive = false; localBusy = false;
    vState(e.name === "NotAllowedError" ? "microphone permission denied — allow it for this page, then tap the mic again"
      : `microphone unavailable (${e.name}) — check System Settings → Sound`);
    vev("local:capture refused", `${e.name}${e.message ? " — " + e.message : ""}`);
    vflush("local capture refused");
    return false;
  }
  vev("local:capture", vl.trackSettings(micStream));
  try {
    const info = await LD.start(micStream, {
      onLevel: (rms) => { livePeak = Math.max(livePeak, rms || 0); },
      onCap: () => { vev("local:cap", "the take reached its limit and stopped itself"); stopLocal(); },
    });
    vev("local:capturing", `${info.method} at ${info.inputRate} Hz, resampled to 16 kHz for whisper`);
  } catch (e) {
    vev("local:capture failed", `${e.name || ""} ${e.message}`);
    skipProbeOnce = true;
    stopRec(`could not start recording (${e.message}) — ${sink.typeHint}; it stays ready the same way`);
    localActive = false; localBusy = false;
    return false;
  }
  localBusy = false;
  sink.setRec(true);
  vState("listening with this machine's own model — press 🎙️ again when you have finished");
  armRecTimer();
  paintLocalRow();
  vDiag();
  return true;
}

async function stopLocal() {
  if (!localActive) return;
  localActive = false;
  localBusy = true;
  let take = null;
  try { take = await LD.stop(); } catch (e) { vev("local:stop failed", e.message); }
  skipProbeOnce = true; // the take itself already proves whether the input heard anything
  stopRec("recorded — transcribing on this machine…");
  if (!take || !take.seconds) {
    localBusy = false;
    vev("local:nothing recorded", take ? `${take.wall}s of wall clock, ${take.seconds}s of audio` : "the recorder had nothing to hand back");
    vState("nothing was captured — press *check* to see whether that input is alive");
    vflush("local empty take");
    return;
  }
  const secs = take.seconds || take.wall;
  if (secs < 0.4) {
    localBusy = false;
    vev("local:take too short", `${secs}s — nothing to transcribe`);
    vState("that was too short to read — press 🎙️ and speak a whole sentence");
    return;
  }
  vState(`transcribing ${secs}s of audio with whisper ${(localStatus && localStatus.model && localStatus.model.name) || ""}…`);
  vev("local:transcribing", `${secs}s of audio · ${Math.round(((take.blob && take.blob.size) || 0) / 1024)} kB of WAV`);
  try {
    const lang = String(navigator.language || "en").split("-")[0];
    const r = await LD.transcribe(take.blob, lang);
    const text = String(r.text || "").trim();
    vev("local:transcribed", text ? `${r.tookMs}ms · ${text.length} characters · “${text.slice(0, 60)}”`
      : `${r.tookMs}ms · whisper returned no words for that audio`);
    const have = sink.read().replace(/\s+$/, "");
    if (text) {
      sink.write(have ? have + " " + text : text);
      finalText = sink.read() + "\n"; // hand it to the typing guard: this text stays put
      heard++;
      vState(sink.scope === "pad"
        ? "done — the words are in the box; 🎙 for another sentence, nothing sends itself"
        : "done — fix it up and save, or press 🎙️ for another sentence");
    } else {
      vState("whisper heard no words in that recording — try again a little closer to the microphone");
    }
  } catch (e) {
    vev("local:transcribe failed", `${e.message}${e.asr && e.asr.install ? ` · install phase ${e.asr.install.phase}` : ""}`);
    vState(`the local transcription failed: ${e.message} — ${sink.scope === "pad" ? "the box still takes your typing" : "the note below can still be typed and saved"}`);
    LD.status(true).then((s) => { localStatus = s; paintLocalRow(); }).catch(() => {});
  } finally {
    localBusy = false;
    vflush("local take done");
    paintLocalRow();
  }
}

/* ---------------- workspace menu ---------------- */
async function newDesk() {
  const name = await askModal("Name this desk", { placeholder: "e.g. Q3 pricing revamp", ok: "create" });
  if (!name) return;
  const ws = await api("/api/workspaces", "POST", { name });
  useDesk(ws.id); // this tab moves to the fresh desk; other tabs keep theirs
}

$("#wsChip").addEventListener("click", (e) => {
  e.stopPropagation();
  const menu = $("#wsMenu");
  if (!menu.classList.contains("hidden")) { menu.classList.add("hidden"); return; }
  menu.innerHTML = "";
  for (const w of S.boot.workspaces) {
    const busy = S.deskStates[w.id];
    const here = w.id === S.wsId;
    const unread = here ? unreadMemos().length > 0 : busy === "unread";
    const mark = here ? "✓" : unread ? "●" : busy === "asking" ? "❓" : busy === "working" ? "●" : "";
    const it = el("div", "witem" + (here ? " on" : ""), el("span", "ck" + (unread && !here ? " unread" : ""), mark), w.name);
    if (unread && !here) it.title = "the assistant left papers here that you haven't read";
    it.addEventListener("click", async () => {
      menu.classList.add("hidden");
      useDesk(w.id); // this tab moves at once; also moves the server default
      try { await api(`/api/workspaces/${w.id}/select`, "POST"); }
      catch (err) { toast(`could not switch desks: ${err.message}`, "error"); }
    });
    menu.append(it);
  }
  menu.append(el("hr"));
  const mk = (label, fn) => {
    const a = el("div", "witem act", label);
    a.addEventListener("click", async () => { menu.classList.add("hidden"); await fn(); });
    menu.append(a);
  };
  mk("＋ new desk", newDesk);
  mk("rename this desk", async () => {
    if (!S.ws) return;
    const name = await askModal("Rename desk", { value: S.ws.name, ok: "rename" });
    if (!name) return;
    const ws = await api(`/api/workspaces/${S.ws.id}/rename`, "POST", { name });
    S.ws.name = ws.name;
    await loadBoot();
    renderWs();
  });
  mk("delete this desk…", async () => {
    if (!S.ws) return;
    const burned = S.ws.id;
    const burnedName = S.ws.name;
    const yes = await askModal(`Burn the desk “${burnedName}” and everything on it?`, { ok: "delete", danger: true });
    if (!yes) return;
    const r = await api(`/api/workspaces/${burned}/delete`, "POST");
    // one authoritative switch — it clears the burned desk's views before anything paints,
    // and lands on the server's survivor (the desk before the burned one, else the first)
    await switchDesk(r.activeId ?? null, { reason: "desk-deleted", burned });
    const land = S.ws?.name || S.boot.workspaces.find((w) => w.id === r.activeId)?.name || null;
    toast(land ? `burned “${burnedName}” — you've landed on “${land}”` : `burned “${burnedName}” — that was the last desk`, "info");
  });
  menu.append(el("hr"), el("div", "hintline", `${ALTKEY}← / ${ALTKEY}→ steps from desk to desk`));
  /* #wsMenu is fixed (app.css explains why), so it has to be told where the chip is: its own box is
     the only anchor, and a list wider than the room left at the chip's edge steps back inside. */
  const anchorDeskMenu = () => {
    const c = e.currentTarget.getBoundingClientRect();
    menu.style.top = `${Math.round(c.bottom)}px`;
    menu.style.left = `${Math.round(c.left)}px`;
    menu.classList.remove("hidden");
    const spillover = Math.round(menu.getBoundingClientRect().right - (window.innerWidth - 10));
    if (spillover > 0) menu.style.left = `${Math.round(c.left - spillover)}px`;
  };
  anchorDeskMenu();
});
document.addEventListener("click", () => $("#wsMenu").classList.add("hidden"));

/* ---------------- stepping desk to desk — ⌥← / ⌥→ ----------------
   Reaching up for the desk chip breaks the thread of work, so the arrows walk
   the desk list one at a time and wrap at both ends. Two things stay off limits:
   a text field keeps Alt+arrows as its word-wise caret jump (that is what the
   human asked for), and an open dialog keeps its own keys — a half-finished
   "burn this desk?" prompt must never land on a desk chosen under its feet. */
const IS_MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
const ALTKEY = IS_MAC ? "⌥" : "Alt";
$("#wsChip").title = `Switch desks — ${ALTKEY}← / ${ALTKEY}→ steps one desk at a time`;

function deskOwnsArrowKeys() {
  if (document.querySelector(".scrim:not(.hidden)")) return false; // a dialog owns the keys
  const t = document.activeElement;
  return !(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable));
}

function deskStep(dir) {
  const ws = S.boot.workspaces;
  if (ws.length < 2) {
    toast("this is the only desk", "", { label: "＋ new desk", fn: newDesk });
    return;
  }
  const at = ws.findIndex((w) => w.id === S.wsId);
  const next = ws[(at + dir + ws.length) % ws.length];
  if (next) swapDesk(next.id, dir);
}

window.addEventListener("keydown", (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
  if (!dir || !deskOwnsArrowKeys()) return;
  e.preventDefault(); // Alt+← is "back a page" in some browsers
  deskStep(dir);
});

/* the sweep: this desk's papers go off one side, the next desk's come on from the
   other, and --swap-dir (a CSS var) says which way they travel. The fetch for the
   incoming desk starts under the outgoing sweep, so on a warm server the sweep is
   what you see rather than the wait. Pressing the key again mid-sweep retargets it
   instead of queueing it — every press really is exactly one desk. */
let swapGen = 0;
let deskCountTimer = null;
const SWAP_MS = { out: 170, in: 340 }; // keep in step with --swap-out / --swap-in in app.css
const SWAP_STILL = { out: 110, in: 170 }; // reduced-motion: a plain fade, held a beat shorter

function playSweep(node, cls, ms) {
  node.classList.remove("swap-out", "swap-in");
  void node.offsetWidth; // restart the animation even when the same class is already on
  node.classList.add(cls);
  return new Promise((done) => setTimeout(done, ms));
}

function showDeskCount(id) {
  const box = $("#wsCount");
  const n = S.boot.workspaces.findIndex((w) => w.id === id);
  if (!box || n < 0) return;
  box.classList.remove("hidden");
  box.textContent = `${n + 1}/${S.boot.workspaces.length}`;
  box.classList.remove("on");
  void box.offsetWidth;
  box.classList.add("on");
  clearTimeout(deskCountTimer);
  deskCountTimer = setTimeout(() => {
    box.classList.add("hidden");
    box.classList.remove("on");
  }, 1800);
}

async function swapDesk(id, dir) {
  if (!id || id === S.wsId) return;
  const gen = ++swapGen;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const out = still ? SWAP_STILL.out : SWAP_MS.out;
  const inn = still ? SWAP_STILL.in : SWAP_MS.in;
  const stacks = $("#stacks"), clip = $("#clipboard"), desk = $("#desk"), chip = $("#wsChip");

  $("#wsMenu").classList.add("hidden"); // the menu's ✓ would be a lie by the time it repaints
  document.documentElement.style.setProperty("--swap-dir", dir > 0 ? "1" : "-1");
  showDeskCount(id);

  // the sweep out starts on the keypress, before any fetch comes back, so the desk
  // answers at once. Papers already off the desk (a second press mid-sweep) get
  // swept once: the new desk just comes in when its state lands.
  const swept = stacks.classList.contains("swap-out") || stacks.classList.contains("swap-in");
  if (!swept) {
    desk.classList.add("swapping");
    chip.classList.add("roll");
  }
  const loaded = Promise.resolve(useDesk(id)).catch(() => {}); // paint anyway — a desk that fails to load must not leave the human staring at nothing
  api(`/api/workspaces/${id}/select`, "POST").catch((err) => toast(`could not switch desks: ${err.message}`, "error"));

  if (swept) await loaded;
  else await Promise.all([loaded, playSweep(stacks, "swap-out", out), playSweep(clip, "swap-out", out)]);
  if (gen !== swapGen) return; // a newer press took over — it paints the desk it chose

  await Promise.all([playSweep(stacks, "swap-in", inn), playSweep(clip, "swap-in", inn)]);
  if (gen !== swapGen) return;
  for (const n of [stacks, clip]) n.classList.remove("swap-out", "swap-in");
  desk.classList.remove("swapping");
  chip.classList.remove("roll");
}

/* ---------------- generic modal / toast ---------------- */
let askResolve = null;
function askModal(text, opt = {}) {
  $("#askText").textContent = text;
  const inp = $("#askInput");
  inp.classList.add("hidden");
  if (opt.placeholder || opt.value) {
    inp.classList.remove("hidden");
    inp.value = opt.value || "";
    inp.placeholder = opt.placeholder || "";
  } else inp.classList.add("hidden");
  $("#askOk").querySelector("b").textContent = opt.ok || "ok";
  $("#askOk").style.background = opt.danger ? "linear-gradient(#b3453a,#8f2f24)" : "";
  showScrim("#askScrim");
  (inp.classList.contains("hidden") ? $("#askOk") : inp).focus?.();
  return new Promise((res) => (askResolve = res));
}
$("#askOk").addEventListener("click", () => {
  const v = $("#askInput").classList.contains("hidden") ? true : $("#askInput").value.trim();
  closeScrim("#askScrim");
  askResolve?.(v || (v === true ? true : null));
  askResolve = null;
});
$("#askCancel").addEventListener("click", () => {
  closeScrim("#askScrim");
  askResolve?.(null);
  askResolve = null;
});
function toast(text, kind = "", action = null) {
  const t = el("div", "toast" + (kind ? " " + kind : ""), text);
  let fade = null;
  if (action) {
    const b = el("button", "undo", action.label);
    b.addEventListener("click", () => {
      clearTimeout(fade);
      t.remove();
      Promise.resolve(action.fn()).catch(() => {});
    });
    t.append(b);
  }
  $("#toaster").append(t);
  const hold = action ? 9000 : 4200; // give undo some time to be worth clicking
  fade = setTimeout(() => { t.style.opacity = "0"; t.style.transition = "1s"; setTimeout(() => t.remove(), 1100); }, hold);
}
function showScrim(sel) {
  // opening any dialog hands the microphone back: pad dictation stops before the dialog covers it
  if ((recActive || localActive) && sink.scope === "pad") stopRec("a dialog opened — the note box keeps what it heard");
  /* and the pen goes down: a popover fixed at z-index 90 would otherwise float over the dialog you
     just opened, still asking for a sentence about a paper you can no longer see */
  closeMarkPop();
  $(sel).classList.remove("hidden");
}
function closeScrim(sel) {
  closeMarkPop(); // the paper is going away; the note that was about it goes with it
  $(sel).classList.add("hidden");
}

/* ---- dialogs: focus goes in, Tab cannot leave, and focus comes back ----
   The scrims are real dialogs (role=dialog, aria-modal). This is the part the DOM cannot do by itself:
   when one opens, focus moves to its first control; Tab and Shift-Tab cycle inside it; when it closes,
   focus returns to whatever held it before. Escape is already handled above, once, by the level stack. */
const dialogReturn = new WeakMap();
function dialogFocusables(root) {
  return [...root.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
}
function topScrim() {
  const open = [...document.querySelectorAll(".scrim:not(.hidden)")];
  return open[open.length - 1] || null;
}
document.querySelectorAll(".scrim").forEach((scrim) => {
  new MutationObserver(() => {
    const dialog = scrim.querySelector(".modal");
    if (!dialog) return;
    if (!scrim.classList.contains("hidden")) {
      if (!dialogReturn.has(scrim)) dialogReturn.set(scrim, document.activeElement);
      if (!dialog.contains(document.activeElement)) {
        if (!dialog.hasAttribute("tabindex")) dialog.tabIndex = -1;
        const first = dialogFocusables(dialog)[0] || dialog;
        setTimeout(() => { if (!scrim.classList.contains("hidden")) first.focus(); }, 0);
      }
    } else {
      const back = dialogReturn.get(scrim);
      dialogReturn.delete(scrim);
      if (back && back.isConnected && typeof back.focus === "function") setTimeout(() => back.focus(), 0);
    }
  }).observe(scrim, { attributes: true, attributeFilter: ["class"] });
});
document.addEventListener(
  "keydown",
  (e) => {
    if (e.key !== "Tab") return;
    const scrim = topScrim();
    const dialog = scrim?.querySelector(".modal");
    if (!dialog) return;
    const f = dialogFocusables(dialog);
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (!dialog.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
      return;
    }
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  },
  true,
);
/* The review is not in this sweep: closing it is an answer to the assistant (it releases the turn), so
   it has its own confirm on the way out — see dismissReview(). */
document.querySelectorAll(".scrim").forEach((s) => s.addEventListener("mousedown", (e) => { if (e.target === s && s.id !== "editorScrim" && s.id !== "reviewScrim") { closeMarkPop(); s.classList.add("hidden"); } }));
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    /* The pile index is a level of its own, and the lowest one: the first Escape puts it away and
       leaves the paper standing, so one press never throws away both the index and the sheet. */
    if (viewerIndex) { closeViewerIndex(); return; }
    /* The pen popover is a level of its own: the first Escape puts the pen down and leaves the paper
       open. It used to be closed by its own listener while this one stepped the viewer back too, so one
       press threw away both the sentence being written and the sheet it was about. */
    if (markPop) { closeMarkPop(); return; }
    /* The library is a level too: the first Escape puts the list away and leaves what was typed in the
       box, so one press never throws away both. */
    if (libOpen()) { closeLib(); return; }
    /* The review holds a turn, so Escape has to mean something definite: it sets the review aside
       (asking first if a note was typed) rather than leaving a turn blocked behind a hidden card. */
    if (reviewEscape()) return;
    /* Escape steps back one level, not two. A push asking to be confirmed is dismissed first, so one
       press never both cancels the push and throws away the panel you were reading. */
    const ask = document.getElementById("pushAsk");
    if (ask && !ask.classList.contains("hidden")) { ask.classList.add("hidden"); return; }
    const open = document.querySelectorAll(".scrim:not(.hidden), #wsMenu:not(.hidden), #addMenu:not(.hidden)");
    open.forEach((n) => n.classList.add("hidden"));
    stopRec(); // pad or panel — whichever holds the microphone
    // the side chat is a panel, not a dialog: Escape closes it only when nothing else was standing
    if (!open.length && chatVisible()) { collapseChat(); return; }
    // Escape folds the pad when the pad had focus and nothing else needed closing first — the
    // keyboard's own leave: blur first, so no half-written note stays focused in a hidden box
    if (!open.length && !isPadFolded() && $("#pad").contains(document.activeElement)) {
      document.activeElement.blur();
      setPadFold(true);
    }
    if (S.selecting) setTidy(false);
    return;
  }
  if (e.key !== "Delete" && e.key !== "Backspace") return;
  const t = e.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
  const viewer = $("#viewerScrim");
  if (!viewer.classList.contains("hidden")) {
    // reading a sheet — Delete takes that sheet off the desk
    const id = $("#viewerBody").dataset.id;
    if (!id) return;
    e.preventDefault();
    closeScrim("#viewerScrim");
    shelfMany([id]);
    return;
  }
  if (document.querySelector(".scrim:not(.hidden)")) return; // some other dialog owns the keys
  if (S.picked.size) {
    e.preventDefault();
    shelfMany([...S.picked]);
    return;
  }
  const card = document.activeElement?.closest?.(".sheet");
  if (card?.dataset?.id) {
    e.preventDefault();
    shelfMany([card.dataset.id]);
  }
});

/* ---------------- theme ---------------- */
const theme = localStorage.getItem("deskwork-theme") || localStorage.getItem("deskkit-theme") || "light";
if (theme === "dark") document.body.classList.add("dark");
$("#btnTheme").textContent = theme === "dark" ? "☀" : "☾";
$("#btnTheme").addEventListener("click", () => {
  const dark = document.body.classList.toggle("dark");
  localStorage.setItem("deskwork-theme", dark ? "dark" : "light");
  $("#btnTheme").textContent = dark ? "☀" : "☾";
});

/* ---------------- reveal desk folder + settings ---------------- */
$("#btnReveal").addEventListener("click", async () => {
  try { await api("/api/workspaces/reveal", "POST", {}); }
  catch (e) { toast(`couldn't open the desk folder: ${e.message}`, "error"); }
});

/* The settings live in two layers: a global default every desk inherits, and this desk's own
   override. "pi" on the desk layer means "neither of those — pi's own config decides". */
const PI_DEFAULT = "pi";
const THINK_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

let settingsTouched = false;
let settingsData = null; // { settings: this desk's override, global, effective, piDefault, models }

/* Under each desk-level select, name where the value will actually come from. Two layers are only
   usable if "same as global" says out loud which global value it means. */
const piLabel = (what) => {
  const pi = settingsData?.piDefault || {};
  const v = what === "model" ? pi.model : pi.thinking;
  return v ? `pi's own config (${v})` : "pi's own config";
};
const layerLabel = (what, v) => (v && v !== PI_DEFAULT ? v : piLabel(what));

const addOpt = (sel, value, label) => { const o = el("option", null, label); o.value = value; sel.append(o); return o; };

function setSelectValue(sel, want) {
  const has = [...sel.options].some((o) => o.value === want);
  if (!has && want && want !== PI_DEFAULT) addOpt(sel, want, `${want} (saved)`);
  sel.value = has || want === PI_DEFAULT ? want : (sel.options[0]?.value ?? "");
}

function fillModelSelect(sel, front, value) {
  sel.innerHTML = "";
  for (const f of front) addOpt(sel, f.value, f.label);
  const byProv = {};
  for (const m of settingsData?.models || []) (byProv[m.provider] ||= []).push(m);
  for (const prov of Object.keys(byProv).sort()) {
    const og = document.createElement("optgroup");
    og.label = prov;
    for (const m of byProv[prov].sort((a, b) => a.model.localeCompare(b.model))) {
      const o = document.createElement("option");
      o.value = `${m.provider}/${m.model}`;
      o.textContent = m.thinking ? m.model : `${m.model} — no thinking support`;
      og.append(o);
    }
    sel.append(og);
  }
  setSelectValue(sel, value);
}

function fillThinkingSelect(sel, front, value) {
  sel.innerHTML = "";
  for (const f of front) addOpt(sel, f.value, f.label);
  for (const lv of THINK_LEVELS) addOpt(sel, lv, lv);
  setSelectValue(sel, value);
}

const globalChoice = () => ({
  model: $("#setGModel").value || null, // "" on the global layer means pi's own config
  thinking: $("#setGThinking").value || null,
});

function subHint(sel, value, globalValue, what) {
  const n = $(sel);
  if (value === "") {
    n.textContent = `inherits the global setting — ${layerLabel(what, globalValue)}`;
    n.classList.add("inherit");
  } else {
    n.classList.remove("inherit");
    n.textContent = value === PI_DEFAULT
      ? `pi's own config, over the top of the global default`
      : `this desk's own ${what === "model" ? "model" : "effort"} — no other desk sees it`;
  }
}

function syncDeskHints() {
  const g = globalChoice();
  const fm = $("#setModel").options[0];
  if (fm?.value === "") fm.textContent = `same as global — ${layerLabel("model", g.model)}`;
  const ft = $("#setThinking").options[0];
  if (ft?.value === "") ft.textContent = `same as global — ${layerLabel("thinking", g.thinking)}`;
  subHint("#setModelFrom", $("#setModel").value, g.model, "model");
  subHint("#setThinkingFrom", $("#setThinking").value, g.thinking, "thinking");
}

/* The dialog edits both layers at once, so it paints from one payload. While the human is mid-edit
   the selects are theirs; only the "where does this come from" lines follow the global select. */
function paintSettings() {
  const d = settingsData;
  if (d && !settingsTouched) {
    fillModelSelect($("#setGModel"), [{ value: "", label: piLabel("model") }], d.global?.model || "");
    fillThinkingSelect($("#setGThinking"), [{ value: "", label: piLabel("thinking") }], d.global?.thinking || "");
    fillModelSelect($("#setModel"), [
      { value: "", label: "same as global" },
      { value: PI_DEFAULT, label: piLabel("model") },
    ], d.settings?.model || "");
    fillThinkingSelect($("#setThinking"), [
      { value: "", label: "same as global" },
      { value: PI_DEFAULT, label: piLabel("thinking") },
    ], d.settings?.thinking || "");
  }
  syncDeskHints();
  paintComputerUse();
  paintTeamToggle();
  /* *Mark your doubts* in both layers: the machine's default and this desk's answer to it. The desk
     layer is a three-way select rather than a box, because "unticked" would have to mean both
     "inherit" and "refuse", and a dialog that cannot tell those apart teaches people to stop reading it. */
  if ($("#setGMarkDoubts") && d && !settingsTouched) $("#setGMarkDoubts").checked = d.global?.markDoubts === true;
  if ($("#setMarkDoubts") && d && !settingsTouched)
    $("#setMarkDoubts").value = d.settings?.markDoubts == null ? "" : d.settings.markDoubts ? "1" : "0";
  if ($("#setMarkDoubtsFrom")) {
    const src = d?.effective?.from?.markDoubts || "default";
    const on = d?.effective?.markDoubts === true;
    $("#setMarkDoubtsFrom").textContent = `this desk: ${on ? "the pencil is asked for" : "no pencil marks"} — from the ${src === "desk" ? "desk's own choice" : src === "global" ? "global default" : "nobody's choice (off)"}. The pad can still overrule it for one summoning.`;
  }
  /* *Check the assumptions* is layered the same way and for the same reason: the review holds the turn,
     so a desk that does not want to be interrupted every turn needs a place to say "not here". */
  if ($("#setGReviewAssumptions") && d && !settingsTouched) $("#setGReviewAssumptions").checked = d.global?.reviewAssumptions === true;
  if ($("#setReviewAssumptions") && d && !settingsTouched)
    $("#setReviewAssumptions").value = d.settings?.reviewAssumptions == null ? "" : d.settings.reviewAssumptions ? "1" : "0";
  if ($("#setReviewAssumptionsFrom")) {
    const src = d?.effective?.from?.reviewAssumptions || "default";
    const on = d?.effective?.reviewAssumptions === true;
    $("#setReviewAssumptionsFrom").textContent = `this desk: ${on ? "the review is asked for" : "the assistant starts without checking"} — from the ${src === "desk" ? "desk's own choice" : src === "global" ? "global default" : "nobody's choice (off)"}. The pad can still overrule it for one summoning.`;
  }
}

/* Computer Use is the one switch here whose consequences reach outside this app: with it on, an
   assistant can click, type and screenshot in the human's own apps. So the line under the box says
   both halves — what turning it off refuses, and what the machine still cannot do — and the second
   half is quoted from the driver's own toolchain row, because that row is the only thing that asked
   the driver. It repainted from the install job too, so "checking" cannot outlive the check. */
function paintComputerUse() {
  const box = $("#setComputerUse");
  if (!box) return;
  if (settingsData && !settingsTouched) box.checked = settingsData.global?.computerUse === true;
  const hint = $("#computerUseHint");
  if (!hint) return;
  if (!settingsData) { hint.textContent = "loading what this machine can do…"; return; }
  if (!box.checked) {
    hint.textContent = "Off: an assistant is not even told the driver exists, a call that reaches for it is refused, and DeskWork installs, starts and grants nothing for anyone. Switching it on and saving asks DeskWork to set up whatever is missing — the commands land in the server terminal and the progress shows in its Toolchains row below.";
    return;
  }
  const row = (toolData?.tools || []).find((t) => t.id === "cua-driver");
  if (!toolData) { hint.textContent = "On — checking what this machine can do…"; return; }
  if (!row) { hint.textContent = `On — DeskWork could not check the driver: ${toolData.error || "no answer"}`; return; }
  const need = (row.actions || []).map((a) => a.label);
  hint.textContent = `On — ${row.headline}${row.ready ? " — an assistant seated from now on can drive a window; one already seated needs a swap, which saving offers." : need.length ? ` → ${need.join(", then ")} in its row below.` : ""}`;
}

for (const id of ["#setGModel", "#setGThinking", "#setModel", "#setThinking"]) {
  $(id).addEventListener("change", () => { settingsTouched = true; syncDeskHints(); });
}
$("#setGMarkDoubts")?.addEventListener("change", () => { settingsTouched = true; });
$("#setMarkDoubts")?.addEventListener("change", () => { settingsTouched = true; });
$("#setGReviewAssumptions")?.addEventListener("change", () => { settingsTouched = true; });
$("#setReviewAssumptions")?.addEventListener("change", () => { settingsTouched = true; });
$("#padMarkDoubts")?.addEventListener("change", () => { padDoubtsTouched = true; });
$("#padReviewAssumptions")?.addEventListener("change", () => { padReviewTouched = true; });
$("#setComputerUse")?.addEventListener("change", () => { settingsTouched = true; paintComputerUse(); });

async function openSettings() {
  $("#settingsScrim").classList.remove("hidden");
  $("#settingsDesk").textContent = deskName(S.wsId);
  if (!swHeard) initNotify(); // the row repaints itself when the worker answers
  if ($("#setNotifyPrivate")) $("#setNotifyPrivate").checked = notifyPrivate();
  $("#notifyKnock").textContent = "Knock now — right this second";
  refreshNotifyHint();
  renderNotifyLog();
  settingsTouched = false;
  $("#setModelFrom").textContent = $("#setThinkingFrom").textContent = "loading the model list\u2026";
  refreshTools(); // the toolchains answer for the machine, not the desk: load them alongside
  loadTeamLibrary(); // the Teams library and this desk's toggle load with the dialog
  loadTeamAssignment();
  try {
    settingsData = await api("/api/settings");
  } catch (e) {
    toast(`couldn't load the model list: ${e.message}`, "error");
  }
  paintSettings();
}
$("#btnGear").addEventListener("click", openSettings);
$("#settingsClose").addEventListener("click", () => closeScrim("#settingsScrim"));
$("#settingsSave").addEventListener("click", async () => {
  // never save an empty dialog: a failed model-list fetch would otherwise write nulls over both layers
  if (!settingsData || !$("#setGModel").options.length) {
    toast("the settings are not loaded yet — nothing was saved", "error");
    return;
  }
  try {
    /* Both layers travel in one request: the dialog shows them together, and saving half of them
       is how a desk ends up inheriting something nobody chose. computerUse rides on the global layer
       only — the driver, its daemon and its macOS grants belong to the machine, not to one desk. */
    const wasOn = settingsData.global?.computerUse === true;
    const turningOn = $("#setComputerUse").checked && !wasOn;
    const r = await api("/api/settings", "POST", {
      global: { model: $("#setGModel").value, thinking: $("#setGThinking").value, computerUse: $("#setComputerUse").checked, markDoubts: $("#setGMarkDoubts").checked, reviewAssumptions: $("#setGReviewAssumptions").checked },
      desk: { model: $("#setModel").value, thinking: $("#setThinking").value, markDoubts: $("#setMarkDoubts").value === "" ? null : $("#setMarkDoubts").value === "1", reviewAssumptions: $("#setReviewAssumptions").value === "" ? null : $("#setReviewAssumptions").value === "1" },
    });
    settingsData = { ...settingsData, settings: r.settings, global: r.global, effective: r.effective };
    settingsTouched = false;
    if (turningOn) {
      /* The dialog stays open on purpose: switching this on asks DeskWork to install what is missing,
         and the row that shows that job is two groups below the box they just ticked. */
      refreshTools();
      toast("Computer Use is on — anything missing is being set up now; watch its row below", "info");
    } else {
      closeScrim("#settingsScrim");
      if (settingsData.global?.computerUse === false) refreshTools(); // the row must stop claiming "ready" behind their back
    }
    // pi takes new settings only at spawn: offer to re-seat whoever is still running on old ones
    const stale = r.stale || [];
    if (!stale.length) {
      if (!turningOn) toast("saved — applies the next time the assistant sits down", "info");
      return; // switched on with nobody seated: there is nobody to swap
    }
    const many = stale.length > 1;
    const midTask = stale.some((s) => s.state === "working");
    const go = await askModal(
      `${stale.map((s) => deskName(s.id)).join(", ")} ${many ? "are" : "is"} seated with the old settings. ` +
      (midTask ? "One or more are mid-task, and swapping stops that work. " : "") +
      "Send them away to sit back down with the new ones? The desks and their memory are kept.",
      { ok: midTask ? "stop & swap" : "swap now", danger: true });
    if (go) {
      await api("/api/settings/reseat", "POST", { ids: stale.map((s) => s.id) });
      toast("saved — every desk sits back down with the new settings when summoned", "info");
    } else if (!turningOn) {
      toast("saved — applies the next time the assistant sits down", "info");
    }
  } catch (e) {
    toast(e.message, "error");
  }
});

/* ---- the Team: library, desk toggle, editor, activity strip ----
   Four surfaces, one module. The library (Settings ▸ Teams) is the machine-wide list of teams; the
   desk toggle (Settings ▸ This desk) is the opt-in that puts one team at this desk's disposal and is
   the ONLY thing that makes teams exist for this desk's assistant; the editor defines a team by hand;
   and the strip (above the activity trace) shows the subagents in flight. The toggle saves immediately
   — it has consequences (turning it off stands the desk's subagents down) — so it is its own switch,
   not a field the Save button carries. */

let teamLib = []; // library summaries: [{ id, name, description, roles, updatedAt }]
let teamAssignment = { enabled: false, id: null };
let teamRuns = [];
let teamEditorTeam = null; // the team being edited, or null for a new one
let teamEditorRoles = []; // working copy of the roles while editing
let teamRunsPending = false; // coalesce the burst of team events a single tool call produces
const openTraces = new Map(); // runId -> { box, timer, lastTs, whoSay }: trace boxes the human has open, kept alive across strip repaints and polled while the run works
let teamStripCollapsed = localStorage.getItem("deskwork-teamstrip") === "folded"; // the strip folds away so the main trace keeps the drawer's height

async function loadTeamLibrary() {
  try {
    teamLib = (await api("/api/teams")).teams || [];
  } catch {
    teamLib = [];
  }
  renderTeamLib();
  fillTeamPicker();
}

async function loadTeamAssignment() {
  if (!S.wsId) { teamAssignment = { enabled: false, id: null }; paintTeamToggle(); return; }
  try {
    teamAssignment = (await api("/api/team/desk")).team || { enabled: false, id: null };
  } catch {
    teamAssignment = { enabled: false, id: null };
  }
  paintTeamToggle();
  /* Now that the assignment is known, load the runs. loadTeamRuns reads teamAssignment.enabled
     synchronously, so on a cold desk load it can run before this fetch lands and see "off"; fetching
     here once the answer is in closes that race (the team-assignment event does the same on change). */
  loadTeamRuns();
}

function paintTeamToggle() {
  const box = $("#setTeamEnabled");
  if (!box) return;
  box.checked = teamAssignment.enabled === true;
  fillTeamPicker();
  const from = $("#setTeamFrom");
  if (!from) return;
  if (teamAssignment.enabled && teamAssignment.id) from.textContent = `this desk has the team "${teamAssignment.id}" at its disposal — the assistant may employ it.`;
  else if (teamAssignment.enabled) from.textContent = "the team switch is on but no team is assigned yet — the assistant can interview you to define one.";
  else if (teamAssignment.id) from.textContent = `the team "${teamAssignment.id}" is chosen but switched off.`;
  else from.textContent = "no team at this desk — its assistant is seated with no team tools and no mention of teams.";
}

function fillTeamPicker() {
  const sel = $("#setTeamId");
  if (!sel) return;
  const cur = teamAssignment.id || "";
  sel.innerHTML = "";
  if (!teamLib.length) {
    const o = el("option", "", "no teams in the library yet");
    o.value = "";
    sel.append(o);
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  const placeholder = el("option", "", "choose a team…");
  placeholder.value = "";
  sel.append(placeholder);
  for (const t of teamLib) {
    const n = (t.roles || []).length;
    const o = el("option", "", `${t.name} (${n} role${n === 1 ? "" : "s"})`);
    o.value = t.id;
    sel.append(o);
  }
  sel.value = teamLib.some((t) => t.id === cur) ? cur : "";
}

async function saveTeamToggle() {
  const enabled = $("#setTeamEnabled").checked;
  const id = $("#setTeamId").value || null;
  /* Turning it off takes the team away from the desk, and a team that is no longer at the desk cannot
     keep employing subagents — so the ones in flight go with it. That is destructive, so it is asked. */
  if (!enabled && teamAssignment.enabled) {
    const live = teamRuns.filter((r) => r.status === "running");
    if (live.length) {
      const go = await askModal(`Turning the team off stands ${live.length} running subagent${live.length === 1 ? "" : "s"} down. Their traces stay on the desk. Continue?`, { ok: "turn off", danger: true });
      if (!go) { paintTeamToggle(); return; }
    }
  }
  try {
    const r = await api("/api/team/desk", "POST", { enabled, id });
    teamAssignment = r.team;
    paintTeamToggle();
    loadTeamRuns();
    /* On with no team is the bootstrap: the assistant is now seated with the team tools and can define
       the first team by interview, so say so rather than implying a team is ready. */
    toast(
      enabled && !id
        ? "the team switch is on — summon the assistant and it will interview you to define a team"
        : enabled
          ? `the team "${id}" is at this desk's disposal`
          : "the team is off — this desk's assistant is seated with no team tools",
      "info",
    );
  } catch (e) {
    toast(e.message, "error");
    paintTeamToggle();
  }
}
$("#setTeamEnabled")?.addEventListener("change", saveTeamToggle);
$("#setTeamId")?.addEventListener("change", saveTeamToggle);

function renderTeamLib() {
  const list = $("#teamLibList");
  if (!list) return;
  list.innerHTML = "";
  if (!teamLib.length) {
    list.append(el("div", "tc-note", "the library is empty — make a team here, or summon the assistant and let it interview you through one."));
    return;
  }
  for (const t of teamLib) {
    const row = el("div", "teamlibrow");
    const info = el("div", "teamlibinfo");
    info.append(el("b", "", t.name));
    const n = (t.roles || []).length;
    info.append(el("span", "teamlibmeta", `${t.id} · ${n} role${n === 1 ? "" : "s"}${t.description ? ` · ${t.description}` : ""}`));
    row.append(info);
    const btns = el("div", "teamlibbtns");
    const edit = el("button", "ghost", "edit");
    edit.addEventListener("click", () => openTeamEditor(t.id));
    const del = el("button", "ghost danger", "delete");
    del.addEventListener("click", () => deleteTeam(t.id, t.name));
    btns.append(edit, del);
    row.append(btns);
    list.append(row);
  }
}

async function deleteTeam(id, name) {
  const go = await askModal(`Delete the team "${name}"? Any desk that had it is turned off. This cannot be undone.`, { ok: "delete", danger: true });
  if (!go) return;
  try {
    await api("/api/teams/delete", "POST", { id });
    if (teamAssignment.id === id) { teamAssignment = { enabled: false, id: null }; paintTeamToggle(); loadTeamRuns(); }
    await loadTeamLibrary();
    toast(`deleted the team "${name}"`, "info");
  } catch (e) {
    toast(e.message, "error");
  }
}
$("#teamNew")?.addEventListener("click", () => openTeamEditor(null));
$("#teamEditorClose")?.addEventListener("click", () => closeScrim("#teamEditorScrim"));
$("#teamEdAddRole")?.addEventListener("click", () => {
  teamEditorRoles.push({ id: "", name: "", responsibilities: "", prompt: "", model: null, thinking: null });
  renderRoleEditors();
});
$("#teamEdDelete")?.addEventListener("click", async () => {
  if (!teamEditorTeam) return;
  const id = teamEditorTeam.id;
  const name = teamEditorTeam.name;
  closeScrim("#teamEditorScrim");
  await deleteTeam(id, name);
});

async function openTeamEditor(idOrNull) {
  let team = null;
  if (idOrNull) {
    try {
      team = (await api(`/api/teams/get?id=${encodeURIComponent(idOrNull)}`)).team;
    } catch (e) {
      toast(e.message, "error");
      return;
    }
  }
  teamEditorTeam = team;
  teamEditorRoles = team ? team.roles.map((r) => ({ ...r })) : [{ id: "", name: "", responsibilities: "", prompt: "", model: null, thinking: null }];
  $("#teamEditorTitle").textContent = team ? `Edit team — ${team.name}` : "New team";
  $("#teamEdName").value = team?.name || "";
  $("#teamEdId").value = team?.id || "";
  $("#teamEdId").disabled = !!team; // the id is the key: changing it would orphan the team
  $("#teamEdDesc").value = team?.description || "";
  $("#teamEdDelete").classList.toggle("hidden", !team);
  renderRoleEditors();
  showScrim("#teamEditorScrim");
}

function teamField(label, control) {
  const f = el("div", "teamfield");
  f.append(el("label", "", label));
  f.append(control);
  return f;
}
function teamTextInput(value, oninput, placeholder) {
  const inp = el("input");
  inp.type = "text";
  inp.value = value || "";
  inp.placeholder = placeholder || "";
  inp.addEventListener("input", () => oninput(inp.value));
  return inp;
}
function teamTextArea(value, oninput, placeholder) {
  const ta = el("textarea");
  ta.rows = 4;
  ta.value = value || "";
  ta.placeholder = placeholder || "";
  ta.addEventListener("input", () => oninput(ta.value));
  return ta;
}
function teamModelSelect(value, onchange) {
  const sel = el("select");
  const inherit = el("option", "", "inherit the desk's model");
  inherit.value = "";
  sel.append(inherit);
  for (const m of settingsData?.models || []) {
    const o = el("option", "", `${m.provider}/${m.model}`);
    o.value = `${m.provider}/${m.model}`;
    sel.append(o);
  }
  sel.value = value || "";
  sel.addEventListener("change", () => onchange(sel.value || null));
  return sel;
}
function teamThinkingSelect(value, onchange) {
  const sel = el("select");
  const inherit = el("option", "", "inherit the desk's");
  inherit.value = "";
  sel.append(inherit);
  for (const t of ["low", "medium", "high"]) {
    const o = el("option", "", t);
    o.value = t;
    sel.append(o);
  }
  sel.value = value || "";
  sel.addEventListener("change", () => onchange(sel.value || null));
  return sel;
}

function renderRoleEditors() {
  const wrap = $("#teamEdRoles");
  if (!wrap) return;
  wrap.innerHTML = "";
  teamEditorRoles.forEach((role, i) => {
    const card = el("div", "teamrolecard");
    const r1 = el("div", "teamrolegrid");
    r1.append(teamField("Role id", teamTextInput(role.id, (v) => { teamEditorRoles[i].id = v; }, "architect")));
    r1.append(teamField("Name", teamTextInput(role.name, (v) => { teamEditorRoles[i].name = v; }, "Architect")));
    const rm = el("button", "ghost danger", "remove");
    rm.addEventListener("click", () => { teamEditorRoles.splice(i, 1); renderRoleEditors(); });
    r1.append(el("div", "teamroleactions", rm));
    card.append(r1);
    card.append(teamField("Responsibilities", teamTextInput(role.responsibilities, (v) => { teamEditorRoles[i].responsibilities = v; }, "what this role owns, one line")));
    card.append(teamField("Prompt", teamTextArea(role.prompt, (v) => { teamEditorRoles[i].prompt = v; }, "the full role prompt — appended to the subagent contract")));
    const r2 = el("div", "teamrolegrid");
    r2.append(teamField("Model", teamModelSelect(role.model, (v) => { teamEditorRoles[i].model = v; })));
    r2.append(teamField("Thinking", teamThinkingSelect(role.thinking, (v) => { teamEditorRoles[i].thinking = v; })));
    card.append(r2);
    wrap.append(card);
  });
}

$("#teamEdSave")?.addEventListener("click", async () => {
  const team = {
    id: $("#teamEdId").value.trim(),
    name: $("#teamEdName").value.trim(),
    description: $("#teamEdDesc").value.trim(),
    roles: teamEditorRoles.map((r) => ({
      id: (r.id || "").trim(),
      name: (r.name || "").trim(),
      responsibilities: (r.responsibilities || "").trim(),
      prompt: r.prompt || "",
      model: r.model || null,
      thinking: r.thinking || null,
    })),
  };
  try {
    const r = await api("/api/teams/save", "POST", { team });
    toast(`saved the team "${r.team.name}"`, "info");
    closeScrim("#teamEditorScrim");
    await loadTeamLibrary();
    if (teamAssignment.id === r.team.id) paintTeamToggle();
  } catch (e) {
    toast(e.message, "error");
  }
});

// ---- the activity strip: who is working, who finished, what they last said ----
async function loadTeamRuns() {
  if (!S.wsId || teamAssignment.enabled !== true) { teamRuns = []; renderTeamStrip(); renderTeamBar(); return; }
  try {
    teamRuns = (await api("/api/team/runs")).runs || [];
  } catch {
    teamRuns = [];
  }
  renderTeamStrip();
  renderTeamBar();
}

function scheduleTeamRuns() {
  if (teamRunsPending) return;
  teamRunsPending = true;
  setTimeout(() => { teamRunsPending = false; loadTeamRuns(); }, 150);
}

function renderTeamStrip() {
  const strip = $("#teamStrip");
  if (!strip) return;
  if (teamAssignment.enabled !== true || !teamRuns.length) {
    strip.classList.add("hidden");
    strip.innerHTML = "";
    closeAllRunTraces();
    return;
  }
  strip.classList.remove("hidden");
  strip.innerHTML = "";
  /* The head carries the fold: with a dozen subagents the strip would otherwise own the whole drawer
     and the main trace reads as a sliver. Folded, the head stays (the count is the news) and the rows
     — and any open trace — hide; the main trace takes the room. */
  const head = el("div", "teamstriptitle", `the team — ${teamRuns.length} subagent${teamRuns.length === 1 ? "" : "s"}`);
  const fold = el("button", "teamstripfold ghost", teamStripCollapsed ? "unfold" : "fold");
  fold.type = "button";
  fold.title = teamStripCollapsed
    ? "show the subagents and their traces"
    : "fold the subagents away — the main trace takes the room";
  fold.addEventListener("click", () => {
    teamStripCollapsed = !teamStripCollapsed;
    localStorage.setItem("deskwork-teamstrip", teamStripCollapsed ? "folded" : "open");
    renderTeamStrip();
  });
  head.append(fold);
  strip.append(head);
  strip.classList.toggle("collapsed", teamStripCollapsed);
  const seen = new Set();
  for (const run of teamRuns) {
    seen.add(run.runId);
    const working = run.state === "working" && run.status === "running";
    const row = el("div", "teamrunrow");
    row.dataset.runid = run.runId; // so the desk banner can open this run's trace from the drawer
    row.append(el("span", `teamrundot st-${run.status}${working ? " working" : ""}`));
    const info = el("div", "teamruninfo");
    info.append(el("b", "", run.roleName));
    info.append(el("span", "teamruntask", run.task));
    if (run.worktree) info.append(el("span", "teamrunbranch", `⎇ ${run.worktree.branch}`)); // a worktree run: the branch its changes will land on
    if (run.lastReport) info.append(el("span", "teamrunreport", run.lastReport));
    if (run.error) info.append(el("span", "teamrunerror", run.error));
    row.append(info);
    row.append(el("span", "teamrunstatus", working ? "working" : run.status));
    if (run.status === "running") {
      const stop = el("button", "teamrunstop", "stop");
      stop.type = "button";
      stop.title = `stop ${run.roleName}`;
      stop.addEventListener("click", (ev) => { ev.stopPropagation(); abortRun(run.runId); });
      row.append(stop);
    }
    row.addEventListener("click", () => toggleRunTrace(run.runId, row));
    strip.append(row);
    // keep an open trace box attached to its row across this repaint (innerHTML above detached it)
    const rec = openTraces.get(run.runId);
    if (rec) row.after(rec.box);
  }
  // a run that is gone takes its open trace with it
  for (const runId of [...openTraces.keys()]) if (!seen.has(runId)) closeRunTrace(runId);
}

/* Paint a subagent's trace the way the main trace paints its own: one .te row per entry, with tool
   start/end paired by id into a single line (name + args, ✓/✗, duration, preview). whoSay labels the
   subagent's own speech with its role instead of "waka", so the trace reads as the subagent's. */
function paintTraceEntries(entries, host, whoSay) {
  const toolRecs = new Map(); // tool call id -> { row, body, startedAt }
  host.innerHTML = "";
  for (const e of entries) {
    if (e.t === "tool") {
      let rec = e.id != null ? toolRecs.get(e.id) : null;
      if (!rec || !rec.row.isConnected) {
        rec = traceRow("tool", e.ts, e.isError ? " err" : "");
        host.append(rec.row);
        if (e.id != null) toolRecs.set(e.id, rec);
      }
      const b = rec.body;
      b.textContent = "";
      b.append(el("span", "args", `${e.name} ${e.args || ""}`));
      if (e.phase === "end") {
        b.append(document.createTextNode(e.isError ? " ✗" : " ✓"));
        const ms = e.ts && rec.startedAt ? e.ts - rec.startedAt : 0;
        if (ms > 40) b.append(el("span", "dur", ` ${ms < 10000 ? (ms / 1000).toFixed(1) + "s" : Math.round(ms / 1000) + "s"}`));
        if (e.preview) b.append(el("div", "", "→ " + e.preview.slice(0, 300)));
        rec.row.classList.toggle("err", !!e.isError);
      } else {
        b.append(document.createTextNode(" …"));
        rec.startedAt = e.ts || Date.now();
      }
      continue;
    }
    const { row, body } = traceRow(e.t === "turn" ? "status" : e.t, e.ts);
    if (e.t === "say" && whoSay) row.querySelector(".who").textContent = whoSay;
    body.textContent = e.text ?? "";
    host.append(row);
  }
}

async function toggleRunTrace(runId, row) {
  const existing = row.nextElementSibling;
  if (existing && existing.classList.contains("teamruntrace")) { closeRunTrace(runId); return; }
  /* One trace at a time: opening one folds any other open one, so a stack of runs never becomes a
     stack of trace boxes. */
  closeAllRunTraces();
  const run = teamRuns.find((r) => r.runId === runId);
  /* The box is a head (the way back down, when the reader has scrolled away) over a scrolling body:
     the same follower the main trace runs, so an open subagent trace follows the ink the same way. */
  const box = el("div", "teamruntrace");
  const head = el("div", "teamruntracehead");
  const jump = el("button", "teamtracejump hidden", "↓ new");
  jump.type = "button";
  jump.title = "jump to the newest line";
  head.append(jump);
  const body = el("div", "teamruntracebody");
  body.tabIndex = 0;
  body.setAttribute("aria-label", `${run?.roleName || "subagent"} trace`);
  box.append(head, body);
  row.after(box);
  const rec = { box, host: body, timer: null, lastTs: 0, whoSay: run?.roleName || "subagent" };
  rec.follower = makeFollower(body, jump);
  wireFollower(rec.follower, body, jump);
  openTraces.set(runId, rec);
  await refreshRunTrace(runId, rec, true);
  rec.follower.reset();
  armRunTracePoll(runId, rec);
}

/* Fetch a run's trace tail and paint it. force repaints unconditionally; otherwise only when the
   newest entry is newer than what is already shown, so a poll with nothing new is a no-op. */
async function refreshRunTrace(runId, rec, force) {
  try {
    const r = await api(`/api/team/trace?runId=${encodeURIComponent(runId)}&tail=200`);
    const entries = r.entries || [];
    const lastTs = entries.length ? entries[entries.length - 1].ts || 0 : 0;
    if (!force && lastTs === rec.lastTs) return;
    const fresh = entries.filter((e) => (e.ts || 0) > rec.lastTs).length;
    rec.lastTs = lastTs;
    if (!rec.host.isConnected) return; // closed while the fetch was in flight
    if (!entries.length) { rec.host.innerHTML = ""; rec.host.append(el("div", "tc-note", "(no trace yet)")); return; }
    /* A whole repaint resets the scroll box, so a reader who scrolled up to read is put back where
       they were and the new lines are paid for in the count; the follower decides for the rest. */
    const wasTop = rec.host.scrollTop;
    paintTraceEntries(entries, rec.host, rec.whoSay);
    if (rec.follower.follow) rec.follower.landed();
    else { rec.host.scrollTop = wasTop; rec.follower.missed += fresh; rec.follower.paint(); }
  } catch (e) {
    if (rec.box.isConnected) rec.box.textContent = `could not read the trace: ${e.message}`;
  }
}

/* While the run is still working, keep the open trace current. It stops itself the moment the run
   settles, so a finished subagent's trace is a still record, not a live feed. */
function armRunTracePoll(runId, rec) {
  clearInterval(rec.timer);
  rec.timer = null;
  const tick = async () => {
    const run = teamRuns.find((r) => r.runId === runId);
    if (!run || run.status !== "running") { clearInterval(rec.timer); rec.timer = null; await refreshRunTrace(runId, rec, true); return; }
    await refreshRunTrace(runId, rec, false);
  };
  rec.timer = setInterval(tick, 1500);
}

function closeRunTrace(runId) {
  const rec = openTraces.get(runId);
  if (!rec) return;
  clearInterval(rec.timer);
  rec.box.remove();
  openTraces.delete(runId);
}
function closeAllRunTraces() { for (const runId of [...openTraces.keys()]) closeRunTrace(runId); }

/* The stop button: ask the server to abort this subagent. Waka holds the same lever through team_abort;
   this is the human's hand on it. */
async function abortRun(runId) {
  try {
    const r = await api("/api/team/abort", "POST", { runId });
    if (r.error) toast(`the subagent was not stopped: ${r.error}`);
    else toast(r.status === "aborted" ? "stopped the subagent" : `run ${runId} is already ${r.status}`);
  } catch (e) {
    toast(`the subagent was not stopped: ${e.message}`);
  }
  loadTeamRuns();
}

/* The desk banner: shown while this desk has a team on and at least one subagent is running, so the
   human sees the team at work on the desk itself — not buried in the trace drawer. Each chip opens
   that subagent's trace; the button on the right opens the full trace drawer. */
function renderTeamBar() {
  const bar = $("#teamBar");
  if (!bar) return;
  const running = teamAssignment.enabled === true ? teamRuns.filter((r) => r.status === "running") : [];
  if (!running.length) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    document.body.classList.remove("teamworking");
    return;
  }
  bar.classList.remove("hidden");
  bar.innerHTML = "";
  const label = el("span", "teambarlabel");
  label.append(el("span", "teampulsedot"));
  label.append(document.createTextNode(`the team at work — ${running.length} subagent${running.length === 1 ? "" : "s"}`));
  bar.append(label);
  for (const run of running) {
    const chip = el("button", "teamchip");
    chip.type = "button";
    chip.dataset.runid = run.runId;
    chip.title = `open ${run.roleName}'s trace`;
    chip.append(el("span", "dot"));
    chip.append(el("span", "who", run.roleName));
    if (run.task) chip.append(el("span", "task", run.task));
    chip.addEventListener("click", () => openRunTrace(run.runId));
    bar.append(chip);
    const stop = el("button", "teambarstop", "stop");
    stop.type = "button";
    stop.title = `stop ${run.roleName}`;
    stop.addEventListener("click", () => abortRun(run.runId));
    bar.append(stop);
  }
  const go = el("button", "teambargo", "traces →");
  go.type = "button";
  go.title = "open the activity trace drawer";
  go.addEventListener("click", () => {
    const drawer = $("#drawer");
    if (drawer?.classList.contains("hidden")) { drawer.classList.remove("hidden"); traceGoes.jump(); }
  });
  bar.append(go);
  // the clipboard rides below this banner while the team is at work
  document.body.classList.add("teamworking");
  measureTeamBar();
}

/* The desk banner is sticky at the top of the desk; the clipboard is fixed to the viewport. While the
   team is at work, park the clipboard just under the banner so nothing sits above it. Re-measured on
   resize (the topbar can wrap) and whenever the banner is repainted. */
function measureTeamBar() {
  const bar = $("#teamBar");
  const desk = $("#desk");
  const show = !!bar && !bar.classList.contains("hidden");
  /* The right margin is constant, banner up or not: the banner's 26px plus the desk's own scrollbar
     gutter, so the clipboard never shifts sideways when the team starts or stops working. */
  const gutter = desk ? desk.offsetWidth - desk.clientWidth : 0;
  document.body.style.setProperty("--clip-right", `${gutter + 26}px`);
  /* Vertical: the clipboard's top edge meets the papers' header row — the line it reads against
     whether the banner is up or not — measured at scroll zero, because the desk scrolls under a
     fixed clipboard. The banner pushes the headers down; the clipboard rides with them, so the two
     stay aligned instead of drifting apart by the banner's height. */
  const h2 = document.querySelector("#stacks .stack > h2");
  const top = h2 ? h2.getBoundingClientRect().top + (desk?.scrollTop || 0) : (bar ? bar.getBoundingClientRect().bottom + 14 : 118);
  document.body.style.setProperty("--clip-top", `${Math.round(top)}px`);
}
/* The banner's viewport position depends on whatever sits above the desk — the topbar, the knock
   prompt, the toolbar — and those can settle after the banner is first painted. A measurement taken
   too early parks the clipboard on top of the banner. Watch the banner and the desk itself (the desk
   resizes when something above it grows), plus resize and load, so the clipboard is re-parked the
   moment the layout under it changes. Re-parking only moves the clipboard, so there is no loop. */
const remeasureTeamBar = () => measureTeamBar(); // the right margin is constant, so it is measured whether or not the banner is up
window.addEventListener("resize", remeasureTeamBar);
window.addEventListener("load", remeasureTeamBar);
if (typeof ResizeObserver !== "undefined") {
  const teamBarRO = new ResizeObserver(remeasureTeamBar);
  for (const sel of ["#teamBar", "#desk"]) { const n = $(sel); if (n) teamBarRO.observe(n); }
}

/* Open a subagent's trace from the desk banner: reveal the trace drawer and expand that run's row in
   the strip (fetching its trace tail), scrolling it into view. */
function openRunTrace(runId) {
  const drawer = $("#drawer");
  const opening = drawer?.classList.contains("hidden");
  drawer?.classList.remove("hidden");
  if (opening) traceGoes.jump();
  /* A folded strip has no rows to open: unfold first, or the banner's promise is a lie. */
  if (teamStripCollapsed) {
    teamStripCollapsed = false;
    localStorage.setItem("deskwork-teamstrip", "open");
    renderTeamStrip();
  }
  const row = document.querySelector(`#teamStrip .teamrunrow[data-runid="${CSS.escape(runId)}"]`);
  if (!row) return;
  const existing = row.nextElementSibling;
  if (!existing || !existing.classList.contains("teamruntrace")) toggleRunTrace(runId, row);
  row.scrollIntoView({ block: "nearest" });
}

/* The row that used to read "on" whenever a checkbox happened to be ticked. Permission is the
   browser's to grant, "knock at all" is this browser's to refuse, and until something has actually
   been posted nothing here claims to have arrived. Five states, because five can all really happen. */
function refreshNotifyHint() {
  const h = $("#notifyHint");
  if (!h) return;
  const p = notifyCan() ? Notification.permission : "unsupported";
  const last = notifyLastRead();
  const tail = `${swNote ? ` · worker: ${swNote}` : ""}${last ? ` · last try: ${fmtTime(last.at)} — ${last.why}` : ""}`;
  const box = $("#setNotify");
  if (p === "unsupported") {
    h.textContent = "This browser can't knock at all — no system notifications from a plain tab. Use Chrome, or install DeskWork as an app (Chrome's address-bar install button)." + tail;
    if (box) { box.checked = false; box.disabled = true; }
    return;
  }
  if (box) box.disabled = false;
  if (!swHeard && p === "granted") {
    h.textContent = "The browser would allow knocks, but no DeskWork worker is running here to post them — the log below says why." + tail;
    if (box) box.checked = false;
    return;
  }
  if (p === "denied") {
    h.textContent = "The browser is blocking knocks for this address — Google Chrome ▸ Settings ▸ Privacy and security ▸ Site settings ▸ Notifications ▸ (remove 127.0.0.1 from Block), then tick this box again." + tail;
  } else if (p === "default") {
    h.textContent = `The browser has not been asked yet. ${askCount() < ASK_CAP ? "DeskWork will ask once, with a button behind it." : "You have turned the ask off — use “Knock now” below and the browser will ask."}` + tail;
  } else if (!notifyPrefOn()) {
    h.textContent = "Allowed by the browser, but silenced in this browser. Tick the box to let a desk make a sound." + tail;
  } else {
    /* Worth saying in words: macOS decides how long a banner sits there, and the page cannot overrule
       it — `requireInteraction` asks Chrome, not the operating system. */
    h.textContent = "Allowed by the browser — a desk knocks when it needs you and you are not looking at it. How long a banner stays is macOS's call: System Settings › Notifications › Google Chrome, where Banners fade after seconds and Alerts stay until you dismiss them." + tail;
  }
  if (box) box.checked = p === "granted" && notifyPrefOn(); // AC: never reads "on" without the permission
}

$("#setNotify").addEventListener("change", async () => {
  const box = $("#setNotify");
  if (!notifyCan()) { // the row is disabled against such a browser; nothing here can silently decide
    box.checked = false;
    refreshNotifyHint();
    return;
  }
  if (box.checked && Notification.permission !== "granted") await ensureNotifyPermission("the settings box");
  const on = box.checked && Notification.permission === "granted";
  localStorage.setItem("deskwork.notify", on ? "on" : "off");
  if (box.checked && !on) box.checked = false; // the box cannot be on while the browser says no
  pushNotifyPrefs();
  refreshNotifyHint();
  renderNotifyPrimer();
});

$("#setNotifyPrivate")?.addEventListener("change", () => {
  localStorage.setItem("deskwork.notifyPrivate", $("#setNotifyPrivate").checked ? "on" : "off");
  pushNotifyPrefs();
});

$("#setNotifySystem")?.addEventListener("click", () => {
  /* macOS 26's notification pane id is not one this page can verify from inside a tab, so the row
     says the path in words and hands over the command that jumps there. Better a sentence than a
     button that opens the wrong settings page. */
  const cmd = 'open "x-apple.systempreferences:com.apple.Notifications-Settings.extension"';
  navigator.clipboard?.writeText(cmd).then(
    () => { $("#setNotifySystem").textContent = "copied the System Settings jump"; },
    () => { $("#setNotifySystem").textContent = cmd; },
  );
});

$("#setNotifyKnock")?.addEventListener("click", knockNow);

/* ---------------- toolchains on this machine ----------------
   whisper.cpp and dev-browser are not part of DeskWork: they are programs on this laptop that two
   features lean on. The rows exist so "the microphone did nothing" and "the assistant can't take a
   screenshot" are questions with an answer on screen — what is installed, which version, what is
   missing, and what a button would run before it runs it.

   The panel never tracks progress in its own memory: each row's `install` block is the server's own
   job, so the panel and the terminal cannot disagree about what step the install is on. Nothing here
   installs anything on its own — whisper bootstraps at boot because dictation is pressed without
   thinking, dev-browser waits to be asked, and an assistant that needs one asks through the same
   route this button hits.
*/
let toolData = null, toolTimer = null, toolOpen = new Set(), toolFetching = false;

async function refreshTools() {
  if (toolFetching) return toolData;
  toolFetching = true;
  try { toolData = await api("/api/tools"); }
  catch (e) { toolData = { tools: [], error: String(e.message || e) }; }
  toolFetching = false;
  paintToolchains();
  toolWatch();
  return toolData;
}

/* Watch only while a job is actually running, and say nothing when it finishes: the row changes
   colour, which is the announcement. The pad's microphone learns about whisper separately, because
   it decided at load whether to offer a local take at all. */
function toolWatch() {
  const running = (toolData?.tools || []).some((t) => t.install && t.install.running);
  if (!running || toolTimer) return;
  toolTimer = setInterval(async () => {
    try { toolData = await api("/api/tools"); } catch { /* the server is busy installing; keep the last row */ }
    paintToolchains();
    if (!(toolData.tools || []).some((t) => t.install && t.install.running)) {
      clearInterval(toolTimer); toolTimer = null;
      LD.status(true).then((s) => { localStatus = s; paintPadMic(false); }).catch(() => {});
    }
  }, 1500);
}

function toolRow(t) {
  const inst = t.install || {};
  const state = inst.running ? "wait" : t.ready ? "ok" : t.state === "failed" ? "bad" : t.state === "old" || t.state === "partial" ? "warn" : "off";
  const row = el("div", "tc-row" + (t.ready ? " ok" : ""));
  const top = el("div", "tc-top");
  top.append(el("span", "tc-dot " + state));
  top.append(el("b", "", t.name));
  top.append(el("span", "tc-head", t.headline || ""));
  top.append(el("div", "spacer"));
  if ((inst.log || []).length) {
    const l = el("button", "ghost tc-mini", toolOpen.has(t.id) ? "hide log" : "log");
    l.title = "what the install reported, line by line — the same lines are in the server terminal";
    l.addEventListener("click", () => { toolOpen.has(t.id) ? toolOpen.delete(t.id) : toolOpen.add(t.id); paintToolchains(); });
    top.append(l);
  }
  for (const a of t.actions || []) {
    const b = el("button", "tc-btn", a.label);
    b.title = a.title || "";
    b.addEventListener("click", async () => {
      try {
        const r = await api("/api/tools/install", "POST", a.body || { id: t.id });
        if (r.tools) toolData = { ...toolData, tools: r.tools };
        toolOpen.add(t.id); // the human just asked; let them watch it
        paintToolchains(); toolWatch();
        toast(`${t.name}: installing — the exact commands appear in the server terminal`, "info");
      } catch (e) { toast(e.message, "error"); }
    });
    top.append(b);
  }
  row.append(top);
  if (t.purpose) row.append(el("div", "tc-sub", t.purpose));
  if (inst.running) {
    const bar = el("div", "tc-bar");
    const fill = el("i");
    fill.style.width = `${Math.max(4, inst.percent || 0)}%`;
    bar.append(fill);
    row.append(bar);
  }
  if (t.parts && t.parts.length) {
    const parts = el("div", "tc-parts");
    for (const p of t.parts) {
      parts.append(el("span", "tc-part " + (p.ok ? "yes" : p.warn ? "warn" : "no"), `${p.label}: ${p.text}`));
    }
    row.append(parts);
  }
  if (t.autoBoot) row.append(el("div", "tc-flag", t.autoBootNote || "installs itself at boot — DESKWORK_ASR_AUTOINSTALL=0 turns that off"));
  if (toolOpen.has(t.id) && (inst.log || []).length) {
    const pre = el("pre", "tc-log");
    pre.textContent = inst.log.map((l) => `${(l.step || l.at || "").slice(0, 18).padEnd(18)} ${l.line}`).join("\n");
    row.append(pre);
  }
  return row;
}

function paintToolchains() {
  const box = $("#toolchainRows");
  paintComputerUse(); // the Computer Use switch explains itself with this row's answer
  if (!box) return;
  /* The rows are repainted from a poll while an install runs, so whatever the human was doing in
     them — reading the log, a button under the cursor — has to survive the repaint. */
  const wasScroll = box.querySelector(".tc-log") ? box.querySelector(".tc-log").scrollTop : 0;
  const focusKey = [...box.querySelectorAll("button")].indexOf(document.activeElement);
  box.textContent = "";
  if (!toolData) { box.append(el("div", "tc-note", "checking what is installed\u2026")); return; }
  if (toolData.error) { box.append(el("div", "tc-note", `DeskWork could not answer: ${toolData.error}${/no such route/i.test(toolData.error) ? " — the server is older than this page; restart DeskWork to see the toolchains" : ""}`)); return; }
  for (const t of toolData.tools || []) box.append(toolRow(t));
  const log = box.querySelector(".tc-log");
  if (log && wasScroll) log.scrollTop = wasScroll;
  const b = box.querySelectorAll("button")[focusKey];
  if (focusKey >= 0 && b) b.focus();
  const note = $("#toolchainNote");
  if (note) note.textContent = (toolData.tools || []).some((t) => t.install && t.install.running)
    ? "an install is running; the row updates itself" : "";
}

$("#toolchainRefresh")?.addEventListener("click", () => { paintToolchains(); refreshTools(); });

/* The assistant ships with the app, but a copy can go missing or be replaced by something this app
   does not speak to. This fetches the pinned version again into the data folder — never into the
   signed app bundle — and says what happened in one line. */
$("#btnRepairAssistant")?.addEventListener("click", async () => {
  const note = $("#diagnosticsNote");
  const btn = $("#btnRepairAssistant");
  btn.disabled = true;
  note.textContent = "fetching the pinned assistant…";
  try {
    const r = await dwFetch("/api/assistant/repair", { method: "POST" });
    const d = await r.json();
    note.textContent = d.ok
      ? `pi ${d.status.version} is in place (${d.status.source})`
      : `the fetch did not finish — ${d.error || d.status?.hint || r.status}`;
  } catch (e) {
    note.textContent = `the fetch did not finish — ${e.message || e}`;
  } finally {
    btn.disabled = false;
  }
});

/* One button that answers "what is this machine running?" without asking the human to describe their
   desk. The server builds the report and leaves out everything personal; this only carries it out. */
$("#btnDiagnostics")?.addEventListener("click", async () => {
  const note = $("#diagnosticsNote");
  try {
    const r = await dwFetch("/api/diagnostics");
    if (!r.ok) throw new Error(`${r.status}`);
    const d = await r.json();
    const text = JSON.stringify(d, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      note.textContent = `copied — DeskWork ${d.app}, ${d.desks} desk${d.desks === 1 ? "" : "s"}, node ${d.node}`;
    } catch {
      note.textContent = `could not use the clipboard — ${text.slice(0, 120)}…`;
    }
  } catch (e) {
    note.textContent = `DeskWork could not answer: ${e.message || e}`;
  }
});

/* ---------------- go ---------------- */
fillTemplateSelect();
// the pad rests folded, and hover is what opens it — a device with no hover keeps it open rather
// than hiding a box it has no gesture to bring back
if (padCanHover()) document.body.classList.add("pad-folded");
paintPadMic(false);
LD.status(true).then((s) => { localStatus = s; paintPadMic(false); }).catch(() => {}); // the pad mic must know whether whisper lives here
(async () => {
  try {
    const { deskGone } = await loadBoot();
    if (deskGone || !S.wsId) await switchDesk(S.boot.activeId ?? null, { reason: "boot", burned: S.wsId });
    else await loadState();
    /* The prompt library rides along with the page, not with a desk: one read at boot fills the badges,
       and a tab that opens the list may be looking at a server that has kept nothing yet. */
    loadPrompts().catch(() => {});
    connectEvents();
    // The desk paints whether or not a worker exists here; the worker's arrival only ever adds
    // sound to news the page already shows. Awaiting it would let a broken registration hold
    // the whole desk hostage — which is exactly how this bug hid.
    initNotify().then(() => catchupNotify()); // desks that needed something while this tab was awake to nothing
    const mh = /^#memo-(\d+)$/.exec(location.hash || "");
    if (mh) showMemo(Number(mh[1])); // a clicked notification that had to open a tab
    const askId = new URLSearchParams(location.search).get("ask");
    if (askId) showAsk(askId); // …or one that had to open a tab onto a question
  } catch (e) {
    toast(`DeskWork failed to open: ${e.message}`, "error");
  }
})();

/* ---------------- setup: the first four small steps ----------------
   A desk with no model is a desk that cannot seat anyone, so the sheet exists for one reason: get from
   "just opened" to "the assistant can think" without a terminal, and without pretending the key has
   been proven — the first summon is what proves it. Reachable again from Settings ▸ Diagnostics. */
const SETUP_TITLES = ["welcome", "connect a model", "optional tools", "ready"];
let setupStep = 0;
let setupModels = [];
let setupPick = { provider: "", model: "" };

function setSetupStatus(st) {
  if (st) S.setup = st;
  paintSetupGate();
}

async function refreshSetupStatus() {
  try {
    const r = await dwFetch("/api/setup");
    if (r.ok) S.setup = await r.json();
  } catch { /* leave the gate as it was — a guess would be worse */ }
  return S.setup;
}

function paintSetupGate() {
  const ok = !!S.setup?.model?.connected;
  const b = $("#btnSummon");
  if (b) b.title = ok ? "" : "connect a model first — this opens setup";
}

function openSetup(step = 0) {
  setupStep = Math.max(0, Math.min(SETUP_TITLES.length - 1, step));
  $("#setupScrim").classList.remove("hidden");
  paintSetup();
}

function closeSetup() {
  $("#setupScrim").classList.add("hidden");
}

/* A model id is "provider/vendor/model". A person at a desk reads the last segment; the provider is the
   word they chose a step ago, so it is spelled the way that step spelled it. */
function modelLabel(id) {
  const tail = String(id || "").split("/").filter(Boolean).pop() || String(id || "");
  return tail.trim();
}
function providerLabel(st, id) {
  return (st?.providers || []).find((p) => p.id === id)?.label || id || "";
}

function paintSetup() {
  const st = S.setup || {};
  const model = st.model || {};
  const assistant = st.assistant || {};
  $("#setupTitle").textContent = SETUP_TITLES[setupStep];
  $("#setupDots").innerHTML = SETUP_TITLES.map((_, i) => `<i class="${i === setupStep ? "on" : ""}"></i>`).join("");
  const body = $("#setupBody");

  if (setupStep === 0) {
    body.innerHTML = `<div class="setgroup">
      <p class="setpara">DeskWork is a desk for one person. Put the things you are working on in it — files, papers, notes, a folder — and summon an assistant that reads what is there and leaves its work on the desk.</p>
      <p class="setpara">Everything stays on this Mac except the work you hand the assistant, which goes to the model provider you choose in the next step.</p>
      <p class="setpara">${assistant.ready ? `The assistant is ready (${esc(assistant.version || "")}).` : `<span class="setupbad">${esc(assistant.hint || "the assistant runtime is not ready")}</span>`}</p>
    </div>`;
    $("#setupHint").textContent = "one API key is all you need — OpenRouter covers most models";
  } else if (setupStep === 1) {
    const providers = st.providers || [];
    body.innerHTML = `<div class="setgroup">
      <p class="setpara">Pick a provider and paste its API key. It is saved on this Mac and sent only to that provider — never to us.</p>
      <div class="setrow"><label for="setupProvider">Provider</label>
        <select id="setupProvider">${providers.map((p) => `<option value="${esc(p.id)}">${esc(p.label)} — ${esc(p.hint)}</option>`).join("")}</select></div>
      <div class="setrow"><label for="setupKey">API key</label>
        <input id="setupKey" type="password" autocomplete="off" placeholder="paste the key here"></div>
      <div class="rowact">
        <button id="setupConnect" class="ghost">connect</button>
        <span class="tc-note" id="setupModelNote" aria-live="polite"></span></div>
    </div>
    <div class="setgroup setupmodel ${setupModels.length ? "" : "hidden"}" id="setupModelGroup">
      <div class="setrow"><label>Model</label>
        <select id="setupModel">${setupModels.map((m) => `<option value="${esc(m.model)}"${m.model === setupPick.model ? " selected" : ""}>${esc(m.model)}</option>`).join("")}</select></div>
      <div class="setsubline">connected to <b id="setupConnectedAs">${esc(providerLabel(st, setupPick.provider))}</b>. the first summon is the real test of the key.</div>
    </div>`;
    if (setupPick.provider && setupModels.length) {
      $("#setupProvider").value = setupPick.provider;
      $("#setupModelNote").className = "tc-note setupok";
      $("#setupModelNote").textContent = "connected";
    }
    $("#setupConnect")?.addEventListener("click", setupConnect);
    $("#setupModel")?.addEventListener("change", (e) => { setupPick.model = e.target.value; });
    $("#setupHint").textContent = "saved on this Mac; sent only to the provider you pick";
  } else if (setupStep === 2) {
    const d = st.dictation || {};
    body.innerHTML = `<div class="setgroup">
      <p class="setpara">The desk works without any of this. Add what you want now; the rest stays in Settings.</p>
      <div class="setrow"><label>Dictation (whisper.cpp)</label>
        <div class="rowact">
          <button id="setupDictation" class="ghost">${d.ready ? "installed" : "install"}</button>
          <span class="tc-note" id="setupDictationNote" aria-live="polite">${d.ready ? "ready — the mic transcribes on this Mac" : "a one-time download of about 150 MB, then it runs locally"}</span>
        </div></div>
      <div class="setrow"><label>Browser and Computer Use</label>
        <span class="hint">optional, installed on first use — switch them on in Settings when you want them</span></div>
    </div>`;
    $("#setupDictation")?.addEventListener("click", setupInstallDictation);
    $("#setupHint").textContent = "nothing here is required — the desk works without it";
  } else {
    body.innerHTML = `<div class="setgroup">
      <p class="setpara">Your desk is ready.</p>
      <p class="setpara">Summon the assistant with the button under the pad, or with ⌘↵. It reads the sheets on the desk and leaves its work in <b>Waka's papers</b>.</p>
      <p class="setpara">${model.connected ? `Model: <b>${esc(modelLabel(setupPick.model || model.default?.model || ""))}</b>${setupPick.provider ? ` via ${esc(providerLabel(st, setupPick.provider))}` : ""}` : "<span class=\"setupbad\">no model is connected yet — you can still open the desk, but summoning will ask for one</span>"}</p>
    </div>`;
    $("#setupHint").textContent = "reopen this sheet any time from Settings";
  }

  $("#setupBack").classList.toggle("hidden", setupStep === 0);
  const next = $("#setupNext");
  next.querySelector("b").textContent = ["connect a model", "use this model", "finish", "open my desk"][setupStep];
  next.disabled = setupStep === 1 && !setupPick.model;
}

async function setupConnect() {
  const provider = $("#setupProvider").value;
  const key = $("#setupKey").value.trim();
  const note = $("#setupModelNote");
  note.className = "tc-note";
  note.textContent = "checking…";
  try {
    const r = await dwFetch("/api/setup/model", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider, key }),
    });
    const d = await r.json();
    if (!r.ok) {
      note.className = "tc-note setupbad";
      note.textContent = d.error || `the key was not accepted (${r.status})`;
      return;
    }
    setupPick.provider = provider;
    setupModels = d.models || [];
    setupPick.model = setupModels[0]?.model || "";
    await refreshSetupStatus();
    paintSetup();
  } catch (e) {
    note.className = "tc-note setupbad";
    note.textContent = `could not reach the app: ${e.message || e}`;
  }
}

async function setupInstallDictation() {
  const btn = $("#setupDictation");
  const note = $("#setupDictationNote");
  btn.disabled = true;
  note.className = "tc-note";
  note.textContent = "installing — this can take a few minutes…";
  try {
    const r = await dwFetch("/api/asr/install", { method: "POST" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `${r.status}`);
    for (let i = 0; i < 120; i++) {
      await new Promise((res) => setTimeout(res, 2000));
      const s = await (await dwFetch("/api/asr")).json();
      if (s.ready) { note.className = "tc-note setupok"; note.textContent = "ready — the mic transcribes on this Mac"; btn.textContent = "installed"; return; }
    }
    note.textContent = "still installing — check Settings ▸ toolchains in a minute";
    btn.disabled = false;
  } catch (e) {
    note.className = "tc-note setupbad";
    note.textContent = `install did not finish: ${e.message || e}`;
    btn.disabled = false;
  }
}

$("#setupNext")?.addEventListener("click", async () => {
  if (setupStep === 2) {
    /* The step turns before the write is answered: a click that looks ignored for a second reads as a
       broken button. If the write fails, the ready page says so instead of claiming a desk that was never
       recorded — and "back" is right there. */
    setupStep = 3;
    paintSetup();
    try {
      const r = await dwFetch("/api/setup/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(setupPick.model ? { provider: setupPick.provider, model: setupPick.model } : {}),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `${r.status}`);
    } catch (e) {
      $("#setupHint").textContent = `setup could not be saved — ${e.message || e}. try again from back`;
      return;
    }
    await refreshSetupStatus();
    paintSetup();
    return;
  }
  if (setupStep === 3) { closeSetup(); await refreshSetupStatus(); return; }
  setupStep += 1;
  paintSetup();
});

$("#setupBack")?.addEventListener("click", () => {
  setupStep = Math.max(0, setupStep - 1);
  paintSetup();
});

$("#setupClose")?.addEventListener("click", () => closeSetup());
$("#setupScrim")?.addEventListener("click", (e) => { if (e.target.id === "setupScrim") closeSetup(); });
$("#btnSetupOpen")?.addEventListener("click", async () => {
  await refreshSetupStatus();
  const connected = !!S.setup?.model?.connected;
  if (connected && S.setup?.model?.providers?.[0]) {
    const provider = S.setup.model.providers[0];
    const full = S.setup.model.default?.model || "";
    setupPick = { provider, model: full.startsWith(`${provider}/`) ? full.slice(provider.length + 1) : full };
  }
  openSetup(connected ? 2 : 1);
});

(async function initSetup() {
  const st = await refreshSetupStatus();
  if (!st) return;
  if (st.needsSetup) openSetup(0);
  else if (!st.assistant.ready) toast(`the assistant is not ready — ${st.assistant.hint}`, "error");
})();
