// DeskWork workspace store — plain files, no database.
// workspaces/<id>/  registry tracked in workspaces/registry.json
//   .desk/manifest.json   items on the desk
//   .desk/trace.jsonl     activity trace (assistant log + tools + plan events)
//   .desk/plan.json       last plan posted by the assistant (emptied by "clear traces")
//   .desk/memos.json      one memo per finished turn — the hand-over notes
//   .desk/marks.json      Marginalia: marks on the paper, kept in the desk's own margin
//   .desk/touched.json    what changed in the human's own folders, read from disk
//   .desk/assumptions.json  the assumption reviews: what a turn was about to build on, confirmed
//   .desk/session.json    pi session id (durable across server restarts; rotated by "clear traces")
//   desk/{specs,notes,files,images,folders}/  user context (read-only to the agent)
//   findings/  output/                         the agent's papers

import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import * as gitlib from "./git.js";
import {
  MARK_KINDS, AGENT_KINDS, MARK_STATUS, isOpen, MAX_DOUBTS_PER_SHEET,
  makeSpanAnchor, reanchorSheet, briefLine, resolveFieldAnchor, textRev,
  awaitsAgent, answersAway, answerNote, humanAnswers, resolveAnchor,
} from "./marks.js";
import {
  REVIEW_LIMITS, cleanReviewItems, reviewHeadline, reviewSummary,
} from "./assumptions.js";

export const ROOT = path.resolve(import.meta.dirname, "..");
/* Packaged as a desktop app the bundle is read-only, so everything written at runtime can be
   redirected: Electron's main process sets DESKWORK_DATA to the user's Application Support folder
   and workspaces/, logs/, models/, vendor/ and server/pi-home/ land there instead. Unset — the
   normal dev case — this is just ROOT, exactly as before. */
export const DATA = process.env.DESKWORK_DATA ? path.resolve(process.env.DESKWORK_DATA) : ROOT;
export const WS_ROOT = path.join(DATA, "workspaces");
// the global layer of assistant settings — a default every desk inherits unless it overrides it
export const GLOBAL_SETTINGS = path.join(WS_ROOT, "settings.json");
export const PI_DEFAULT = "pi"; // desk-level: "pi's own config, not the global default"
export const SETTINGS_FIELDS = ["model", "thinking"];
/* Computer Use is the one global setting that is NOT in SETTINGS_FIELDS, on purpose: model and
   effort are preferences a desk may want its own answer to, while the driver, its daemon and the
   macOS grants behind it belong to the machine. A switch that means "this assistant may" when the
   permission behind it means "this machine can" would only produce a desk that says yes and an
   assistant that cannot. So: one layer, read here and nowhere else. */
export const COMPUTER_USE_FIELD = "computerUse";
export function computerUseOf(settings) {
  return settings?.[COMPUTER_USE_FIELD] === true; // opt-in: an absent key is "off", never "on"
}
/* *Mark your doubts* — the pad clause that asks the assistant to pencil its own uncertainty into the
   margin of the papers it writes. Unlike Computer Use it costs nothing but attention, so it has a
   desk layer and a global default like model and effort. It is still opt-in both ways: a desk that
   never asked gets no pencil marks, and "requested — none marked" stays a legitimate answer. */
export const MARK_DOUBTS_FIELD = "markDoubts";
/* *Check the assumptions* — the desk clause that puts a gate between "I have read the desk" and "I have
   started building": the assistant names what it is about to take for granted, the human confirms or
   corrects each one, and the corrections come back as instructions. Like the pencil it is opt-in and
   has a desk layer over a global default; unlike the pencil it holds the turn, so it is only ever
   asked for when somebody said yes to it. The record and its wording live in server/assumptions.js. */
export const REVIEW_ASSUMPTIONS_FIELD = "reviewAssumptions";
/* Team is the one opt-in with NO global layer on purpose: the per-desk toggle IS the opt-in (there is
   no machine-wide "teams" switch to inherit), and a desk that never turned it on gets nothing — not
   a tool, not a clause, not a mention. The library of team definitions lives beside the desks, in
   TEAMS_DIR, the same standing as the prompt library: it survives clearing, archiving and firing a
   desk, because a team is furniture, not one desk's work. */
export const TEAM_FIELD = "team";
export const TEAMS_DIR = path.join(WS_ROOT, "teams");
// the same name the client labels the pile with (public/app.js ASSISTANT_NAME, server/prompt.md)
const ASSISTANT_NAME = "Waka";

/* The prompt library — prompts worth saying twice. It lives beside the desks rather than inside one
   because in DeskWork a new task is usually a new desk, and a prompt saved while chasing Monday's
   bug is exactly the sentence Tuesday's desk wants to start from. Nothing in it is the desk's work:
   it survives clearing a desk, archiving one and firing the assistant, the same standing as the
   global settings file above. Shape: { prompts: [{ id, title, text, createdAt, usedAt, uses }] }. */
export const PROMPT_LIBRARY = path.join(WS_ROOT, "prompt-library.json");
/* A library nobody can find a prompt in is not a library, and an assistant's prompt is a few
   paragraphs, not a book: these caps are what keep the popover a list instead of a scroll hunt. */
export const PROMPT_LIMITS = { count: 200, title: 120, text: 40000 };

/* A prompt's name when nobody typed one: the first line that says anything, stripped of the markup
   that made it a heading or a bullet — the sentence itself is the best label it has. */
export function promptTitleOf(text) {
  const line = String(text || "")
    .split("\n")
    .map((l) => l.replace(/^\s*(#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)/, "").trim())
    .find((l) => l.length);
  return (line || "Untitled prompt").slice(0, 60).trim();
}

const SUBDIRS = [
  "desk/files",
  "desk/images",
  "desk/folders",
  "desk/specs",
  "desk/notes",
  "findings",
  "output",
  ".desk",
  // the side chat's own corner: its log, its session, and where it puts a screenshot. Deliberately
  // nowhere near findings/ or output/, so a paper sweep, the desk brief and "fire" all walk past it.
  ".desk/chat",
];

// the stack turn cards sit on — the client renders memos there too (KIND_META.memo)
const MEMO_STACK = stackOf("memo");

// kind -> stack shown on the desk
export function stackOf(kind) {
  if (kind === "note" || kind === "voice") return "notes";
  if (kind === "artifact" || kind === "memo") return "agent"; // turn cards lie with the papers
  return kind + "s"; // files / folders / images / specs — matches the client's stack keys
}
/*
Assistant settings come in two layers, both { model: "provider/modelId" | null,
thinking: level | null }:

  workspaces/settings.json            the GLOBAL default, applied to every desk
  workspaces/<id>/.desk/settings.json THIS DESK's override of it

null means "nobody chose here", and each layer answers that differently:
  global null -> pi's own config (server/pi-home/settings.json) picks
  desk   null -> inherit whatever the global layer chose
A desk field may also hold the sentinel PI_DEFAULT below: "pi" means "ignore the
global default, let pi's own config pick for this desk" — the one way a desk can
step *below* the global setting.

Store.effectiveSettings(id) flattens the layers into what the assistant is actually
seated with; that is the only thing agent.js needs to know about.

One field has no desk layer: `computerUse` (true/false, default false) exists only in the global
file, because the driver, its daemon and the macOS grants behind it are the machine's. See
server/computer.js and skills/computer-use.
*/

const TEXT_EXT = new Set([
  ".md", ".markdown", ".txt", ".json", ".jsonc", ".yaml", ".yml", ".toml", ".ini", ".cfg",
  ".csv", ".tsv", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".css", ".scss",
  ".py", ".rb", ".go", ".rs", ".java", ".kt", ".c", ".h", ".cpp", ".hpp", ".sh", ".bash",
  ".zsh", ".sql", ".xml", ".env", ".gitignore", ".log", ".diff", ".patch",
]);

/* Pictures. The extension is the whole test, and it is deliberately the same list the human's
   drag-and-drop route uses to call a sheet an "image". A sheet is a picture because of what its
   bytes are, not because of who placed it: the human's .png arrives as kind "image", the assistant's
   screenshot written under findings/ arrives as kind "artifact" — and the viewer must open both the
   same way. The same set backs the /raw route's content-type, because assistant paper is registered
   without a mime and would otherwise be served as a download. */
const IMAGE_MIME = new Map([
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"],
  [".gif", "image/gif"], [".webp", "image/webp"], [".svg", "image/svg+xml"],
  [".bmp", "image/bmp"], [".avif", "image/avif"],
]);

export function imageMime(p) {
  return IMAGE_MIME.get(path.extname(String(p || "")).toLowerCase()) || null;
}

function sanitizeName(name) {
  let n = String(name || "untitled")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/]+/g, "-")
    .replace(/^\.+/, "")
    .trim();
  if (!n) n = "untitled";
  return n.slice(0, 120);
}

function relJoin(rel) {
  // sanitize a client-supplied relative path (folder uploads)
  return String(rel)
    .split(/[\\/]/)
    .map((seg) => sanitizeName(seg))
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join("/");
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function readJson(p, fallback) {
  try {
    return JSON.parse(await fs.readFile(p, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(p, obj) {
  const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(obj, null, 2));
  await fs.rename(tmp, p);
}

// what a headline looks like in a ledger row and on a banner: one line, and a length macOS likes
function ledgerLine(s, n = 140) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
}

/* The machine-wide layer, read by anything that must know the answer without holding a Store —
   server/computer.js reports it in its toolchain row. Defaults live here so a missing key and an
   explicit "off" cannot mean different things in different files. */
export async function readGlobalSettings() {
  return {
    model: null, thinking: null, computerUse: false, markDoubts: false, reviewAssumptions: false,
    ...(await readJson(GLOBAL_SETTINGS, {})),
  };
}

export async function uniqueInDir(dir, name) {
  let out = name;
  let i = 2;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  while (await exists(path.join(dir, out))) {
    out = `${stem}-${i++}${ext}`;
  }
  return out;
}
// move a sheet (file or folder) between the desk and the shelf — rename first,
// copy+rm only when the filesystem refuses (cross-device, open file).
async function moveInto(from, to) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.rename(from, to);
  } catch (e) {
    if (e.code !== "EXDEV" && e.code !== "EPERM") throw e;
    await fs.cp(from, to, { recursive: true });
    await fs.rm(from, { recursive: true, force: true });
  }
}

export function inside(dir, candidate) {
  const r = path.relative(dir, candidate);
  return r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
}

/* The desk's own papers are never "your files": findings/, output/ and desk/ all live inside the
   workspace folder, and the sheets among them are already listed by path. */
function skipPath(deskDir, absPath) {
  return inside(deskDir, absPath) || /(^|[\/])\.git([\\/]|$)/.test(absPath);
}

const SHOW = 12; // rows on the memo; past that it is a count, and a click

/* Whether a sheet is the assistant's own paper rather than the human's. Both marks are written when
   a sheet is registered (`addItem` takes `source`, and the artifact routes pass "agent" plus
   `kind: "artifact"`); either one alone is enough, because nothing the human placed arrives
   wearing both. */
function isAgentPaper(it) {
  return it.kind === "artifact" || it.source === "agent";
}

/* One row per linked folder that sits in a repo, in the shape the memo has always printed. The
   reading itself lives in server/git.js — one porcelain reader for the desk, and it is the same
   measurement the Δ panel answers from, so the memo's numbers and the panel's cannot disagree. */
async function gitTouched(item, abs, deskDir) {
  return gitlib.touched(item, await fs.realpath(abs).catch(() => abs), deskDir);
}

async function mtimeTouched(item, abs, sinceMs, deskDir) {
  const changed = [];
  let walked = 0;
  let truncated = false;
  const walk = async (d) => {
    if (truncated) return;
    let dents = [];
    try {
      dents = await fs.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of dents) {
      if (truncated) return;
      if (e.name === ".git") continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        await walk(full);
        continue;
      }
      if (++walked > 2000) {
        truncated = true;
        return;
      }
      if (skipPath(deskDir, full)) continue;
      let mt = 0;
      try {
        mt = (await fs.stat(full)).mtimeMs;
      } catch {
        continue;
      }
      if (sinceMs == null || mt >= sinceMs) changed.push(path.relative(abs, full));
    }
  };
  await walk(abs);
  return {
    id: item.id,
    folder: item.title,
    ref: abs,
    git: false,
    changedCount: changed.length,
    changed: changed.slice(0, SHOW),
    walked,
    truncated, // "…and more" past the 2000-entry walk, same cap as the desk brief
  };
}

export class Store {
  constructor() {
    this.registry = null;
    this._queue = Promise.resolve();
  }

  _tx(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.then(
      () => { },
      () => { },
    );
    return run;
  }

  async loadRegistry() {
    if (this.registry) return this.registry;
    await fs.mkdir(WS_ROOT, { recursive: true });
    this.registry = await readJson(path.join(WS_ROOT, "registry.json"), {
      version: 1,
      activeId: null,
      workspaces: [],
    });
    return this.registry;
  }

  async saveRegistry() {
    await writeJsonAtomic(path.join(WS_ROOT, "registry.json"), this.registry);
  }

  /* Every desk, each with whatever it is waiting on. A brand-new tab asks this first, so a desk it
     is not looking at can still tell the human about itself. Copies, never the registry's own
     objects: the ledger must not leak into the in-memory registry and be saved back out. */
  async list() {
    const r = await this.loadRegistry();
    const workspaces = [];
    for (const w of r.workspaces) {
      const attention = await this.attentionFor(w.id);
      // a desk this tab is not looking at still has pens on it: the tray's count is honest across desks
      const [marks, memos] = await Promise.all([this.markCounts(w.id), this.getMemos(w.id, 50)]);
      // `unreadMemos` rides along so the out-tray's badge can be the same number the tray lists — a badge
      // that counts only half of what is behind it is a badge people stop believing. Both numbers are the
      // desk's own truth: a mark the tray swept is `seen`, so it is no longer open and no longer waits.
      const unreadMemos = memos.filter((x) => x.unread).length;
      workspaces.push({ ...w, attention, marks: marks.open, orphanedMarks: marks.orphaned, unreadMemos });
    }
    return { activeId: r.activeId, workspaces };
  }

  wsDir(id) {
    const r = this.registry;
    const ws = r && r.workspaces.find((w) => w.id === id);
    if (!ws) throw Object.assign(new Error("workspace not found"), { status: 404 });
    return path.join(WS_ROOT, id);
  }

  async create(name) {
    return this._tx(async () => {
      const r = await this.loadRegistry();
      const clean = sanitizeName(name);
      const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "desk";
      const id = `${slug}-${Date.now().toString(36)}`;
      const dir = path.join(WS_ROOT, id);
      for (const sub of SUBDIRS) await fs.mkdir(path.join(dir, sub), { recursive: true });
      const ws = { id, name: clean, createdAt: Date.now() };
      r.workspaces.push(ws);
      r.activeId = id;
      await this.saveRegistry();
      await writeJsonAtomic(path.join(dir, ".desk/manifest.json"), { items: [] });
      await writeJsonAtomic(path.join(dir, ".desk/plan.json"), { status: "", items: [] });
      return ws;
    });
  }

  async select(id) {
    return this._tx(async () => {
      const r = await this.loadRegistry();
      const ws = r.workspaces.find((w) => w.id === id);
      if (!ws) throw Object.assign(new Error("workspace not found"), { status: 404 });
      r.activeId = id;
      await this.saveRegistry();
      return ws;
    });
  }

  async rename(id, name) {
    return this._tx(async () => {
      const r = await this.loadRegistry();
      const ws = r.workspaces.find((w) => w.id === id);
      if (!ws) throw Object.assign(new Error("workspace not found"), { status: 404 });
      ws.name = sanitizeName(name);
      await this.saveRegistry();
      return ws;
    });
  }

  async remove(id) {
    return this._tx(async () => {
      const r = await this.loadRegistry();
      const idx = r.workspaces.findIndex((w) => w.id === id);
      if (idx === -1) throw Object.assign(new Error("workspace not found"), { status: 404 });
      r.workspaces.splice(idx, 1);
      if (r.activeId === id) r.activeId = (r.workspaces[idx - 1] || r.workspaces[0] || {}).id || null;
      await this.saveRegistry();
      await fs.rm(path.join(WS_ROOT, id), { recursive: true, force: true });
      return { activeId: r.activeId };
    });
  }

  async activeId() {
    const r = await this.loadRegistry();
    return r.activeId;
  }

  // ---- assistant settings: the global default and this desk's override ----

  async getSettings(id) {
    return {
      model: null,
      thinking: null,
      ...(await readJson(path.join(this.wsDir(id), ".desk/settings.json"), {})),
    };
  }

  async setSettings(id, patch) {
    const next = { ...(await this.getSettings(id)), ...patch };
    await writeJsonAtomic(path.join(this.wsDir(id), ".desk/settings.json"), next);
    return next;
  }

  async getGlobalSettings() {
    return readGlobalSettings();
  }

  async setGlobalSettings(patch) {
    const next = { ...(await this.getGlobalSettings()), ...patch };
    await writeJsonAtomic(GLOBAL_SETTINGS, next);
    return next;
  }

  /* What the assistant gets seated with: the desk's own choice where it made one, the global
     default otherwise, pi's own config if neither layer chose (or the desk said "pi"). `from`
     says which layer each field came in from, so the UI can explain itself: "desk", "global"
     or "pi". Computer Use rides along at the end because it has no desk layer to flatten — it is
     here so that "what a seated assistant actually gets" has exactly one answer, which is what
     server/agent.js compares against to know a desk is sitting on stale settings. */
  async effectiveSettings(id) {
    const [g, d] = await Promise.all([
      this.getGlobalSettings(),
      id ? this.getSettings(id) : Promise.resolve({}),
    ]);
    const out = { model: null, thinking: null, computerUse: false, from: {} };
    for (const k of SETTINGS_FIELDS) {
      const desk = d?.[k];
      if (desk === PI_DEFAULT) { out[k] = null; out.from[k] = "pi"; }
      else if (desk != null) { out[k] = desk; out.from[k] = "desk"; }
      else if (g[k] != null) { out[k] = g[k]; out.from[k] = "global"; }
      else { out[k] = null; out.from[k] = "pi"; }
    }
    out.computerUse = computerUseOf(g);
    out.from.computerUse = "global";
    /* *Mark your doubts* is the one preference with a desk layer that is not a model setting, and it
       keeps its own line rather than joining SETTINGS_FIELDS because it is a boolean with a real
       default: an absent key means "nobody asked for pencil marks", exactly as an absent computerUse
       means off. Absence must never read as a request to spend the human's tokens. */
    out.markDoubts = d?.[MARK_DOUBTS_FIELD] ?? g?.[MARK_DOUBTS_FIELD] ?? false;
    out.from.markDoubts = d?.[MARK_DOUBTS_FIELD] != null ? "desk" : g?.[MARK_DOUBTS_FIELD] != null ? "global" : "default";
    /* *Check the assumptions* is a second opt-in of exactly that shape — it also costs attention and
       not permissions — so it flattens the same way, next to the pencil it sits beside on the pad. */
    out.reviewAssumptions = d?.[REVIEW_ASSUMPTIONS_FIELD] ?? g?.[REVIEW_ASSUMPTIONS_FIELD] ?? false;
    out.from.reviewAssumptions = d?.[REVIEW_ASSUMPTIONS_FIELD] != null ? "desk" : g?.[REVIEW_ASSUMPTIONS_FIELD] != null ? "global" : "default";
    /* Team flattens from the desk layer only — there is no global default to flatten against, and an
       absent key must never read as a request to spend the human's tokens on background agents.
       `enabled` stands on its own: a desk can be switched on with no team yet (the bootstrap the
       interview needs), so it must not depend on an id being present. `id` is kept even when
       `enabled` is false so the UI can remember which team a desk last chose. */
    const t = d?.[TEAM_FIELD];
    out.team = {
      enabled: t?.enabled === true,
      id: typeof t?.id === "string" && t.id.length > 0 ? t.id : null,
    };
    out.from.team = "desk";
    return out;
  }

  // ---- the prompt library: prompts the human saved to use again ----

  /* Newest-reached-for first. A library sorted by when it was written buries the two prompts that
     actually work under the twenty that were tried once, so `usedAt` (falling back to `createdAt`)
     is the order. Rows that lost their text are dropped here rather than shown as blank paper. */
  async listPrompts() {
    const raw = await readJson(PROMPT_LIBRARY, { prompts: [] });
    const list = Array.isArray(raw?.prompts) ? raw.prompts : [];
    const out = [];
    for (const p of list) {
      if (!p || typeof p.text !== "string" || !p.text.trim()) continue;
      out.push({
        id: String(p.id || ""),
        title: String(p.title || "").trim() || promptTitleOf(p.text),
        text: p.text,
        createdAt: Number(p.createdAt) || 0,
        usedAt: Number(p.usedAt) || 0,
        uses: Number(p.uses) || 0,
      });
    }
    return out.sort((a, b) => (b.usedAt || b.createdAt) - (a.usedAt || a.createdAt));
  }

  /* Save a prompt, or edit one by id. Saved words are compared with whitespace flattened: keeping
     the same prompt twice is a slip, not a second prompt, so the existing row is returned instead
     of a duplicate — the caller can tell the two apart by `created`. */
  async savePrompt({ title, text, id } = {}) {
    const body = String(text ?? "");
    if (!body.trim()) throw Object.assign(new Error("nothing to save — the box is empty"), { status: 400 });
    if (body.length > PROMPT_LIMITS.text)
      throw Object.assign(new Error(`that prompt is longer than the library keeps (${PROMPT_LIMITS.text} characters)`), { status: 400 });
    const cleanTitle = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, PROMPT_LIMITS.title);
    return this._tx(async () => {
      const list = await this.listPrompts();
      const key = body.replace(/\s+/g, " ").trim();
      const same = list.find((p) => (id ? p.id === id : p.text.replace(/\s+/g, " ").trim() === key));
      if (same) {
        /* Editing by id rewrites the kept words; a second save of the same prompt (same words, maybe
           different wrapping) does not — the human pressed ☆ twice, they did not ask for an edit. */
        if (id) same.text = body;
        if (cleanTitle) same.title = cleanTitle;
        await writeJsonAtomic(PROMPT_LIBRARY, { prompts: list });
        return { prompt: same, created: false };
      }
      if (list.length >= PROMPT_LIMITS.count)
        throw Object.assign(new Error(`the library is full (${PROMPT_LIMITS.count} prompts) — delete one to make room`), { status: 400 });
      const now = Date.now();
      const prompt = {
        id: `p-${now.toString(36)}-${randomUUID().slice(0, 4)}`,
        title: cleanTitle || promptTitleOf(body),
        text: body,
        createdAt: now,
        usedAt: 0,
        uses: 0,
      };
      list.push(prompt);
      await writeJsonAtomic(PROMPT_LIBRARY, { prompts: list });
      return { prompt, created: true };
    });
  }

  async deletePrompt(id) {
    return this._tx(async () => {
      const list = await this.listPrompts();
      const rest = list.filter((p) => p.id !== id);
      if (rest.length === list.length) return { removed: null, prompts: list };
      await writeJsonAtomic(PROMPT_LIBRARY, { prompts: rest });
      return { removed: list.find((p) => p.id === id) || null, prompts: rest };
    });
  }

  /* Reaching for a prompt is what makes it useful, so using one is what moves it up the list. */
  async usePrompt(id) {
    return this._tx(async () => {
      const list = await this.listPrompts();
      const p = list.find((x) => x.id === id);
      if (!p) return { prompt: null, prompts: list };
      p.usedAt = Date.now();
      p.uses = (p.uses || 0) + 1;
      await writeJsonAtomic(PROMPT_LIBRARY, { prompts: list });
      return { prompt: p, prompts: await this.listPrompts() };
    });
  }

  /* Two one-time migrations, both marked by the evidence file settings.json.migrated:
     1. desks had no settings of their own — seed them from the old global file.
     2. the global file is back, with a new meaning (a default, not the only setting). The legacy
        value becomes today's global default, and any desk still wearing exactly that value is put
        back on "inherit". No desk changes the model or effort it actually runs — only the reason
        it runs it changes. Idempotent: re-running is a no-op, and a crash midway leaves every
        desk behaving as it always did. */
  async migrateSettings() {
    const old = await readJson(GLOBAL_SETTINGS, null);
    if (!old) return;
    if (await exists(`${GLOBAL_SETTINGS}.migrated`)) return; // already done once; this file is the NEW global one
    await writeJsonAtomic(`${GLOBAL_SETTINGS}.migrated`, old); // evidence first: it is also the "migrated" marker
    const r = await this.loadRegistry();
    for (const ws of r.workspaces) {
      const p = path.join(WS_ROOT, ws.id, ".desk/settings.json");
      let cur = await readJson(p, null);
      if (!cur) {
        await fs.mkdir(path.dirname(p), { recursive: true });
        cur = { model: null, thinking: null, ...old };
        await writeJsonAtomic(p, cur);
      }
      const next = { ...cur };
      let changed = false;
      for (const k of SETTINGS_FIELDS) {
        if (cur[k] != null && cur[k] === old[k]) { next[k] = null; changed = true; }
      }
      if (changed) await writeJsonAtomic(p, next);
    }
    /* Everything the legacy file carried is kept, not just model and effort: the global layer has grown
       (Computer Use, the pencil, the assumption review), and a migration that recognised only the two
       fields it was written for would silently drop the rest of the human's answers. */
    await writeJsonAtomic(GLOBAL_SETTINGS, {
      ...old,
      model: old.model ?? null,
      thinking: old.thinking ?? null,
    });
  }

  /* ---- the assumption review: what the assistant is about to build on, confirmed by the human ----
     One file per desk (`.desk/assumptions.json`), because this is one conversation per turn — the
     same standing as the plan and the trace. A review is opened by the extension's tool, answered in
     the browser, and read back by the tool's poll; nothing about it is inferred from prose.

     Every method here is a small transaction on that file: two windows can answer the same review at
     once, and the first answer is the record — a second one is not a correction of it. */
  assumptionFile(id) {
    return path.join(this.wsDir(id), ".desk/assumptions.json");
  }

  async _reviewsRaw(id) {
    const raw = await readJson(this.assumptionFile(id), { reviews: [] });
    return Array.isArray(raw?.reviews) ? raw : { reviews: [] };
  }

  /* The review a turn is waiting on, if any: oldest first, so a desk that somehow opened two is
     always showing the one that has waited longest. */
  async openAssumptionReview(id) {
    const raw = await this._reviewsRaw(id);
    return raw.reviews.filter((r) => r?.status === "open").sort((a, b) => (a.at || 0) - (b.at || 0))[0] || null;
  }

  /* What a tab paints from: the open review (or null), and the recent ones behind it, newest first —
     read from ONE snapshot of the file, so a review answered between the two halves cannot come back
     as both. */
  async getAssumptions(id, { limit = 12 } = {}) {
    const raw = await this._reviewsRaw(id);
    const reviews = [...raw.reviews].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, limit);
    const open = raw.reviews.filter((r) => r?.status === "open").sort((a, b) => (a.at || 0) - (b.at || 0))[0] || null;
    return { open, reviews };
  }

  async openAssumptions(id, { items, kind, turn } = {}) {
    const clean = cleanReviewItems(items);
    if (!clean.length)
      throw Object.assign(new Error("a review needs at least one assumption to look at"), { status: 400 });
    return this._tx(async () => {
      const raw = await this._reviewsRaw(id);
      const mine = raw.reviews.filter((r) => r?.turn === turn);
      const review = {
        id: `rv-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`,
        turn:
          Number.isFinite(Number(turn)) && Number(turn) > 0 ? Number(turn) : 0,
        round: mine.length + 1, // the same turn asking again is round two, and the modal says so
        kind: kind === "new" ? "new" : "first",
        at: Date.now(),
        status: "open",
        answeredAt: null,
        items: clean,
      };
      raw.reviews.push(review);
      raw.reviews = raw.reviews.slice(-REVIEW_LIMITS.kept);
      await writeJsonAtomic(this.assumptionFile(id), raw);
      return review;
    });
  }

  /* The human's answer. Rows the browser did not name stay unjudged rather than counting as a yes:
     "confirmed" has to be something somebody pressed. `dismissed` is the honest third outcome — the
     assistant is told to proceed on its own reading instead of being left to guess that it was ignored. */
  async answerAssumptions(id, reviewId, { items, dismissed } = {}) {
    return this._tx(async () => {
      const raw = await this._reviewsRaw(id);
      const review = raw.reviews.find((r) => r?.id === String(reviewId || ""));
      if (!review) return null;
      if (review.status !== "open") return review; // already settled: the first answer is the record
      if (dismissed) {
        review.status = "dismissed";
      } else {
        for (const v of Array.isArray(items) ? items : []) {
          const it = review.items?.[Number(v?.i)];
          if (!it) continue;
          it.verdict = v?.verdict === "wrong" ? "wrong" : v?.verdict === "right" ? "right" : it.verdict;
          if (v?.note !== undefined) it.note = String(v.note || "").replace(/\s+/g, " ").trim().slice(0, REVIEW_LIMITS.note);
        }
        review.status = "answered";
      }
      review.answeredAt = Date.now();
      await writeJsonAtomic(this.assumptionFile(id), raw);
      return review;
    });
  }

  /* The turn ended under an open review (a step back, a dead process, a cleared desk). The review is
     kept as a record but nobody is waiting on it any more — an open review left behind is a modal
     that would greet the human tomorrow with work that no longer exists. */
  async expireAssumptions(id, reason = "the turn ended") {
    return this._tx(async () => {
      const raw = await this._reviewsRaw(id);
      const open = raw.reviews.filter((r) => r?.status === "open");
      if (!open.length) return [];
      for (const r of open) {
        r.status = "expired";
        r.endedAt = Date.now();
        r.endedWhy = String(reason).slice(0, 160);
      }
      await writeJsonAtomic(this.assumptionFile(id), raw);
      return open;
    });
  }

  /* The memo's own count of what this turn settled, or null when the question was never asked. */
  async reviewSummaryForTurn(id, turn) {
    const raw = await this._reviewsRaw(id);
    return reviewSummary(raw.reviews.filter((r) => r?.turn === turn));
  }

  // the headline the ledger and the tray carry for an open review
  reviewLine(review) {
    return reviewHeadline(review);
  }

  async clearAssumptions(id) {
    await fs.rm(this.assumptionFile(id), { force: true });
  }

  // ---- manifest ----

  async manifest(id) {
    const dir = this.wsDir(id);
    return readJson(path.join(dir, ".desk/manifest.json"), { items: [] });
  }

  async saveManifest(id, m) {
    await writeJsonAtomic(path.join(this.wsDir(id), ".desk/manifest.json"), m);
  }

  /* A pile on the desk fans down-right and the LAST sheet lies in front of the rest — that is the
     one you read, and the others peek from behind it at the top-left. Every stack on the desk gets
     that for free because sheets are appended: newest added = newest in front. The assistant's
     papers must behave the same way, and desks built while that rule was inverted need squaring
     once: their agent run is turned back oldest→newest and the desk remembers it happened, so a
     pile you later drag by hand is never fought. */
  /* The broom for desks that already carry papers that were never papers — dependencies and VCS
     internals registered before both doors learned to refuse them (see agent.js). Run from the
     state snapshot, so the first look at a desk heals it: the items that ship to the tab shrink
     on the spot, and the manifest on disk is squared in the same write the sort below would make.
     A path counts as junk only when node_modules/.git is a whole segment of it, so a file the
     human genuinely named "node_modules.md" keeps its place on the desk. */
  async sweepJunkPapers(id) {
    return this._tx(async () => {
      const m = await this.manifest(id);
      const junk = (it) => it.kind === "artifact" && String(it.path || "").split("/").some((seg) => seg === "node_modules" || seg === ".git");
      const n = m.items.filter(junk).length;
      if (!n) return m;
      m.items = m.items.filter((it) => !junk(it));
      await this.saveManifest(id, m);
      console.log(`[deskwork] swept ${n} non-paper files off ${id}'s desk (dependencies, VCS internals)`);
      return m;
    });
  }

  async normalizeAgentOrder(id) {
    return this._tx(async () => {
      const m = await this.manifest(id);
      if (m.agentOrder === "newest-last") return m;
      const slots = [];
      m.items.forEach((it, i) => {
        if (stackOf(it.kind) === "agent") slots.push(i);
      });
      const where = new Map(m.items.map((it, i) => [it, i]));
      const run = slots.map((i) => m.items[i]);
      const sorted = run
        .slice()
        .sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0) || (where.get(a) || 0) - (where.get(b) || 0));
      slots.forEach((slot, k) => {
        m.items[slot] = sorted[k];
      });
      m.agentOrder = "newest-last";
      await this.saveManifest(id, m);
      return m;
    });
  }

  async addItem(id, { kind, title, relPath, size, mime, meta, source, turn }) {
    return this._tx(async () => {
      const m = await this.manifest(id);
      const item = {
        id: randomUUID().slice(0, 8),
        kind,
        title: sanitizeName(title),
        path: relPath,
        addedAt: Date.now(),
        source: source || "user",
        size: size ?? null,
        mime: mime || null,
        meta: meta || null,
        turn: turn ?? null, // which assistant turn produced it; null = placed by a human
      };
      // appended: the newest sheet lands in front of its pile, like every other stack on the desk
      m.items.push(item);
      await this.saveManifest(id, m);
      return item;
    });
  }

  async findItem(id, itemId) {
    const m = await this.manifest(id);
    return m.items.find((it) => it.id === itemId) || null;
  }

  async updateItem(id, itemId, patch) {
    return this._tx(async () => {
      const m = await this.manifest(id);
      const it = m.items.find((x) => x.id === itemId);
      if (!it) throw Object.assign(new Error("item not found"), { status: 404 });
      if (patch.title) it.title = sanitizeName(patch.title);
      if (patch.meta) it.meta = { ...it.meta, ...patch.meta };
      await this.saveManifest(id, m);
      return it;
    });
  }

  // ---- the shelf ----
  // Taking a sheet off the desk moves the file to .desk/trash/ and its manifest
  // entry to .desk/trash.json. Nothing is destroyed until the shelf is emptied,
  // so "undo" is just putting it back.

  shelfDir(id) {
    return path.join(this.wsDir(id), ".desk/trash");
  }

  shelfFile(id) {
    return path.join(this.wsDir(id), ".desk/trash.json");
  }

  async listShelf(id) {
    const t = await readJson(this.shelfFile(id), { items: [] });
    const m = await this._memosRaw(id);
    // memos put away with their turn wait here too — same shelf, same way back
    const memos = (m.memos || []).filter((x) => x.shelvedAt).map((x) => this._memoShelfRow(x));
    return [...(t.items || []), ...memos];
  }

  async shelfItems(id, itemIds) {
    return this._tx(async () => {
      const m = await this.manifest(id);
      const t = await readJson(this.shelfFile(id), { items: [] });
      t.items ||= [];
      const dir = this.wsDir(id);
      const shelved = [];
      // where each sheet sat on the desk, so putting it back restores the order
      const where = new Map(m.items.map((x, i) => [x.id, i]));
      for (const itemId of itemIds) {
        const idx = m.items.findIndex((x) => x.id === itemId);
        if (idx === -1) continue;
        const [it] = m.items.splice(idx, 1);
        const from = path.join(dir, it.path);
        const to = path.join(this.shelfDir(id), it.id);
        let file = false;
        if (await exists(from)) {
          await fs.rm(to, { recursive: true, force: true }); // stale copy from an earlier shelf trip
          await moveInto(from, to);
          file = true;
        }
        t.items.unshift({ ...it, at: where.get(it.id), shelvedAt: Date.now(), file });
        shelved.push(it);
      }
      if (!shelved.length) return { shelved };
      await this.saveManifest(id, m);
      await writeJsonAtomic(this.shelfFile(id), t);
      await this._marksShelve(id, shelved.map((x) => x.id), true); // the margin goes with the paper
      return { shelved };
    });
  }

  /* stack = one desk stack key ("notes", "agent"…), or null for the whole surface.
     Turn cards are paper in the assistant's stack as much as any sheet — they just live in
     memos.json instead of the manifest — so clearing that stack, or the whole surface, puts the
     memos away with the sheets. A stack clear that left the turn cards behind was a clear that
     only did half the pile. */
  async shelfStack(id, stack) {
    const m = await this.manifest(id);
    const ids = m.items.filter((it) => !stack || stackOf(it.kind) === stack).map((it) => it.id);
    const { shelved } = await this.shelfItems(id, ids);
    if (stack && stack !== MEMO_STACK) return { shelved, memos: [] };
    // sheets first: shelveMemos parks the memo in the slot its papers came off, and they are
    // on the shelf by now with that slot remembered
    const { shelved: memos } = await this.shelveMemos(id, await this.onDeskMemoTurns(id));
    return { shelved, memos };
  }

  async unshelve(id, itemId) {
    const memoTurn = this.memoTurnOfShelfId(itemId);
    if (memoTurn !== null) return this.unshelveMemo(id, memoTurn);
    return this._tx(async () => {
      const t = await readJson(this.shelfFile(id), { items: [] });
      const idx = (t.items || []).findIndex((x) => x.id === itemId);
      if (idx === -1) return { restored: false };
      const [entry] = t.items.splice(idx, 1);
      const dir = this.wsDir(id);
      let rel = entry.path;
      const from = path.join(this.shelfDir(id), entry.id);
      if (entry.file && (await exists(from))) {
        const home = path.join(dir, rel);
        if (await exists(home)) {
          // something else took the sheet's place — give it a free slot
          const stem = await uniqueInDir(path.dirname(home), path.posix.basename(rel));
          const parent = path.posix.dirname(rel);
          rel = parent === "." ? stem : `${parent}/${stem}`;
        }
        await moveInto(from, path.join(dir, rel));
      }
      await writeJsonAtomic(this.shelfFile(id), t);
      const { shelvedAt, file, at, ...item } = entry;
      item.path = rel;
      const m = await this.manifest(id);
      m.items.splice(Math.min(at ?? m.items.length, m.items.length), 0, item);
      await this.saveManifest(id, m);
      await this._marksShelve(id, [entry.id], false); // and its margin comes back with it
      return { restored: true, item };
    });
  }

  async unshelveAll(id) {
    const items = [];
    const memos = [];
    // ascending desk order: each sheet splices back behind the ones already placed
    const list = (await this.listShelf(id)).slice().sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    for (const e of list) {
      const r = await this.unshelve(id, e.id);
      if (r.item) items.push(r.item);
      if (r.memo) memos.push(r.memo);
    }
    return { items, memos };
  }

  // one sheet thrown away for good — the rest of the shelf stays put
  async throwAway(id, itemId) {
    const memoTurn = this.memoTurnOfShelfId(itemId);
    if (memoTurn !== null) return this.throwMemo(id, memoTurn);
    return this._tx(async () => {
      const t = await readJson(this.shelfFile(id), { items: [] });
      const idx = (t.items || []).findIndex((x) => x.id === itemId);
      if (idx === -1) return { thrown: false };
      const [e] = t.items.splice(idx, 1);
      await fs.rm(path.join(this.shelfDir(id), e.id), { recursive: true, force: true });
      await writeJsonAtomic(this.shelfFile(id), t);
      // the sheet is destroyed, so the sentences written in its margin go with it — a mark with no
      // paper is not a keepsake
      await this._marksDrop(id, (x) => !(x.sheetId === e.id && x.shelvedAt));
      return { thrown: true };
    });
  }

  async emptyShelf(id, { sweep = false } = {}) {
    return this._tx(async () => {
      const cleared = (await this.listShelf(id)).length;
      await fs.rm(this.shelfDir(id), { recursive: true, force: true });
      await writeJsonAtomic(this.shelfFile(id), { items: [] });
      const m = await this._memosRaw(id);
      m.memos = (m.memos || []).filter((x) => !x.shelvedAt); // memos waiting up here go too
      await writeJsonAtomic(this.memosFile(id), m);
      await this._marksDrop(id, (x) => !x.shelvedAt); // everything that was put away with its sheet
      const swept = sweep ? await this.sweepLeftovers(id) : [];
      return { cleared, swept };
    });
  }

  // ---- leftovers: papers the desk produced but never registered ----
  /* Anything the assistant put under findings/ or output/ by a route other than the write/edit
     tools — a bash redirect, a screenshot, a whole probe folder — never became a sheet, so no
     shelf action could ever reach it. "Empty the shelf for good" sweeps those too, inside
     findings/ and output/ and nowhere else. Symlink safety is the hard rule: lstat every entry,
     treat a link as one file to unlink (never follow it, never recurse into it), re-check every
     resolved path against inside(), and remove a directory only once it is empty. */
  paperDirs() {
    return ["findings", "output"];
  }

  async leftovers(id) {
    const dir = this.wsDir(id);
    const known = new Set();
    for (const it of (await this.manifest(id)).items) known.add(it.path);
    for (const it of (await readJson(this.shelfFile(id), { items: [] })).items || []) known.add(it.path);
    const files = [];
    let bytes = 0;
    const walk = async (rel, depth) => {
      if (depth > 10) return;
      let dh;
      try { dh = await fs.opendir(path.join(dir, rel)); } catch { return; }
      for await (const d of dh) {
        const r = `${rel}/${d.name}`;
        const abs = path.join(dir, r);
        if (!inside(dir, abs)) continue;
        let st; // lstat: a symlink is one entry — its own size, never its target's
        try { st = await fs.lstat(abs); } catch { continue; }
        if (st.isSymbolicLink()) { files.push({ rel: r, size: st.size, mtime: st.mtimeMs }); continue; }
        if (st.isDirectory()) { await walk(r, depth + 1); continue; }
        if (known.has(r)) continue;
        files.push({ rel: r, size: st.size, mtime: st.mtimeMs });
        bytes += st.size;
      }
    };
    for (const sub of this.paperDirs()) await walk(sub, 0);
    files.sort((a, b) => a.rel.localeCompare(b.rel));
    return { files, bytes };
  }

  async sweepLeftovers(id) {
    const dir = this.wsDir(id);
    const { files } = await this.leftovers(id);
    const removed = [];
    for (const f of files) {
      const abs = path.join(dir, f.rel);
      if (!inside(dir, abs)) continue; // belt and braces over the walk's own guard
      try {
        await fs.unlink(abs); // a symlink goes as a link; a directory never reaches here
        removed.push(f.rel);
      } catch (e) {
        if (e.code !== "ENOENT") console.error(`[deskwork] sweep skipped ${f.rel}: ${e.message}`);
      }
    }
    // prune what the sweep left hollow: deepest-first, rmdir only (an empty dir is the only
    // proof it needs), and only below findings/ or output/ — the roots themselves stay
    const dirs = [];
    const collect = async (rel, depth) => {
      if (depth > 10) return;
      let dh;
      try { dh = await fs.opendir(path.join(dir, rel)); } catch { return; }
      for await (const d of dh) {
        const r = `${rel}/${d.name}`;
        if (!inside(dir, path.join(dir, r))) continue;
        let st;
        try { st = await fs.lstat(path.join(dir, r)); } catch { continue; }
        if (st.isSymbolicLink()) continue; // not a directory to prune — the unlink pass owns it
        if (st.isDirectory()) { dirs.push(r); await collect(r, depth + 1); }
      }
    };
    for (const sub of this.paperDirs()) await collect(sub, 1);
    for (const rel of dirs.reverse()) {
      try { await fs.rmdir(path.join(dir, rel)); } catch { /* still holds something — leave it */ }
    }
    return removed.map((rel) => ({ rel }));
  }

  /* ---- firing: the desk's own scorch mark ---------------------------------------------
     "Fire this Assistant" is the one door in DeskWork that destroys the assistant's work instead of
     shelving it, which is why it is spelled out whole here and answered by exactly one route.

     What goes: every paper it wrote (registered or not), every turn memo including the ones put
     away, the shelf for good, and the Δ snapshot those memos were measured from. What stays is
     whatever the human placed — plus whatever the assistant changed inside the human's own folders,
     because DeskWork has never reverted a human's repo and does not begin here.

     The turn counter stays: numbers already spoken for in the human's memory of this desk must not
     be handed out twice, and an integer is the cheapest thing on the desk to keep.

     Every step is idempotent from disk, so a firing interrupted by a dead server is finished by
     firing again, and firing a clean desk answers zero rather than erroring. */
  async fireInventory(id) {
    const m = await this.manifest(id);
    const papers = m.items.filter(isAgentPaper);
    const { files, bytes } = await this.leftovers(id);
    return {
      papers: papers.length,
      paperBytes: papers.reduce((n, it) => n + (it.size || 0), 0),
      leftovers: files.length,
      leftoverBytes: bytes,
      memos: ((await this._memosRaw(id)).memos || []).length,
      shelf: ((await readJson(this.shelfFile(id), { items: [] })).items || []).length,
      kept: m.items.length - papers.length, // what survives, which is the whole point of the dialog
      // what the human wrote in the margin of the assistant's own papers goes with those papers, and
      // the dialog must say so before it asks — those sentences are the human's work too
      marks: await this._fireMarksCount(id),
    };
  }

  // how many marks a firing would take: the assistant's papers' marks, and every memo's
  async _fireMarksCount(id) {
    const m = await this.manifest(id);
    const goneSheets = new Set(m.items.filter(isAgentPaper).map((it) => it.id));
    const marks = (await this._marksRaw(id)).marks || [];
    return marks.filter((x) => goneSheets.has(x.sheetId) || String(x.sheetId || "").startsWith("memo:")).length;
  }

  async fireDesk(id) {
    return this._tx(async () => {
      const dir = this.wsDir(id);
      const gone = { papers: [], memoList: [], leftovers: 0, memos: 0, shelf: 0 };

      // 1 · the assistant's own sheets: off the manifest, and their files off the disk
      const m = await this.manifest(id);
      const mine = [];
      const theirs = [];
      for (const it of m.items) (isAgentPaper(it) ? theirs : mine).push(it);
      if (theirs.length) {
        for (const it of theirs) {
          const root = path.posix.dirname(it.path).split("/")[0];
          // a paper lives under the desk's paper folders and nowhere else: an entry pointing
          // elsewhere loses its place on the desk but keeps its bytes, because reaching outside
          // those two trees to delete is the one thing this must never do
          if (!this.paperDirs().includes(root)) continue;
          const abs = path.join(dir, it.path);
          if (!inside(dir, abs)) continue; // the path is our own manifest's; checked anyway
          try {
            const st = await fs.lstat(abs).catch(() => null);
            if (st?.isSymbolicLink()) await fs.unlink(abs); // a link goes as a link, never as its target
            else if (st) await fs.rm(abs, { recursive: true, force: true });
          } catch (e) {
            if (e.code !== "ENOENT") console.error(`[deskwork] fire left ${it.path} on disk: ${e.message}`);
          }
        }
        m.items = mine;
        await this.saveManifest(id, m);
        gone.papers = theirs;
      }

      // 2 · the papers that never announced themselves — a redirect, a screenshot, a probe folder
      gone.leftovers = (await this.sweepLeftovers(id)).length;

      // 3 · every memo, on the desk and put away alike; the counter outlives them
      const memos = await this._memosRaw(id);
      gone.memoList = memos.memos || [];
      gone.memos = gone.memoList.length;
      if (gone.memos) await writeJsonAtomic(this.memosFile(id), { memos: [], turn: memos.turn || 0 });

      /* 4 · the shelf, for good. emptyShelf's body is inlined rather than called because a firing
         is one transaction and _tx cannot nest — and because "empty the shelf" would also take the
         shelved memos, which are already accounted for above. */
      gone.shelf = ((await readJson(this.shelfFile(id), { items: [] })).items || []).length;
      await fs.rm(this.shelfDir(id), { recursive: true, force: true });
      await writeJsonAtomic(this.shelfFile(id), { items: [] });

      // 5 · the Δ snapshot the memos were measured from: a count with nothing left to explain it
      await writeJsonAtomic(this.touchedFile(id), { at: Date.now(), since: null, folders: [] });

      /* 6 · the margin on the paper that is going. A mark on one of the human's own sheets stays —
         that sheet survives, and so does what they wrote on it. A mark on one of the assistant's
         papers, or beside a memo, has nothing left to lie on, so it is destroyed with it and the
         inventory said how many beforehand. */
      const burned = new Set(gone.papers.map((it) => it.id));
      gone.marks = await this._marksDrop(id, (x) => !(burned.has(x.sheetId) || String(x.sheetId || "").startsWith("memo:")));

      return gone;
    });
  }

  /* ---- archiving a desk's work ---------------------------------------------------
     "Archive Work" packs the ENTIRE desk folder — sheets, the assistant's papers, memos,
     marks, the shelf, the trace, the side chat, the session pointer — into one gzipped tar
     inside the desk's own archive/ subfolder, and then clears the desk for a fresh session.
     Two things survive the clearing, both by the desk's own definition of furniture:
       · FOLDER REFERENCES — the symlinks under desk/folders/ and their sheets on the desk.
         A linked repo is an input to the desk, needed any time work happens here, not part
         of any one session's work.
       · .desk/settings.json — this desk's model & effort choice. Configuration, not work.
     The archive itself is written first and read back before anything is cleared, so a
     failure to pack (or to unpack, on restore) leaves the desk exactly as it stood.
     tar is spawned, not reimplemented: one archive format, every OS's own binary. The
     children of the desk root are passed to tar explicitly — archive/ can never pack itself
     into itself, whatever a listing quirk does with exclude patterns. */
  archivesDir(id) {
    return path.join(this.wsDir(id), "archive");
  }

  archivesFile(id) {
    return path.join(this.archivesDir(id), "index.json");
  }

  // the name a fresh archive starts from: the desk's own name + now, replaceable in the dialog
  async defaultArchiveName(id) {
    const r = await this.loadRegistry();
    const ws = r.workspaces.find((w) => w.id === id);
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`;
    return `${ws?.name || "desk"} ${stamp}`;
  }

  // one entry per packed session, newest first, each with the size read off its file now —
  // an index that drifted from the folder names the missing one honestly rather than lying
  async listArchives(id) {
    const idx = await readJson(this.archivesFile(id), { archives: [] });
    const dir = this.archivesDir(id);
    const out = [];
    for (const a of idx.archives || []) {
      const st = await fs.stat(path.join(dir, a.file)).catch(() => null);
      out.push({ ...a, size: st?.size ?? null, missing: !st });
    }
    return out.sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0));
  }

  /* Does this desk hold work an archive would take? Folder references alone are not work —
     they survive every archive — and neither is the desk's settings file. Loose files under
     desk/* that were never registered count too: a restore would clear them just as surely
     as it clears registered sheets, so the ask-before-restore flow must know they exist. */
  async deskHasWork(id) {
    const dir = this.wsDir(id);
    const m = await this.manifest(id);
    if (m.items.some((it) => it.kind !== "folder")) return true;
    const memos = await this._memosRaw(id);
    if ((memos.memos || []).length) return true;
    if (((await readJson(this.shelfFile(id), { items: [] })).items || []).length) return true;
    const trace = await fs.readFile(path.join(dir, ".desk/trace.jsonl"), "utf8").catch(() => "");
    if (trace.trim()) return true;
    if ((await this.leftovers(id)).files.length) return true;
    for (const sub of ["desk/specs", "desk/notes", "desk/files", "desk/images"]) {
      let dents = [];
      try { dents = await fs.readdir(path.join(dir, sub), { withFileTypes: true }); } catch { continue; }
      for (const d of dents) {
        if (d.name.startsWith(".")) continue;
        const rel = `${sub}/${d.name}`;
        if (!m.items.some((it) => it.path === rel || String(it.path || "").startsWith(`${rel}/`))) return true;
      }
    }
    return false;
  }

  async _tar(args, timeoutMs = 15 * 60_000) {
    return new Promise((resolve, reject) => {
      const child = spawn("tar", args, { stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      child.stderr.on("data", (c) => { if (err.length < 8000) err += c; });
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("tar ran out of time")); }, timeoutMs);
      child.on("error", (e) => { clearTimeout(timer); reject(e); });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve();
        reject(new Error(String(err || "").trim().split("\n").slice(-2).join("; ") || `tar exited ${code}`));
      });
    });
  }

  /* Clear the desk for a fresh session. Everything goes except archive/, the folder
     references (desk/folders/ and its symlinks — a shelved folder sheet comes home first so
     its link is not destroyed with the shelf) and the desk's settings file. The manifest is
     read BEFORE .desk is emptied, so the folder sheets can be kept on the desk. */
  async _clearDeskContents(id) {
    const dir = this.wsDir(id);
    const shelf = await readJson(this.shelfFile(id), { items: [] });
    for (const e of shelf.items || []) {
      if (!e.file || !String(e.path || "").startsWith("desk/folders/")) continue;
      const home = path.join(dir, e.path);
      const from = path.join(this.shelfDir(id), e.id);
      if ((await exists(home)) || !(await exists(from))) continue;
      try { await moveInto(from, home); } catch { /* the desk loses nothing but a link it already lost */ }
    }
    const m = await this.manifest(id);
    const keepItems = m.items.filter((it) => it.kind === "folder");
    for (const c of await fs.readdir(dir, { withFileTypes: true })) {
      if (c.name === "archive") continue; // the archive is the desk's long-term memory, never session work
      const abs = path.join(dir, c.name);
      if (!inside(dir, abs)) continue;
      if (c.name === "desk") {
        for (const s of await fs.readdir(abs, { withFileTypes: true })) {
          if (s.name === "folders") continue; // the folder references stay on the desk
          await fs.rm(path.join(abs, s.name), { recursive: true, force: true });
        }
      } else if (c.name === ".desk") {
        for (const s of await fs.readdir(abs, { withFileTypes: true })) {
          if (s.name === "settings.json") continue; // desk furniture, not session work
          await fs.rm(path.join(abs, s.name), { recursive: true, force: true });
        }
      } else if (c.name === "findings" || c.name === "output") {
        for (const s of await fs.readdir(abs, { withFileTypes: true })) {
          const p = path.join(abs, s.name);
          if (!inside(dir, p)) continue;
          let st;
          try { st = await fs.lstat(p); } catch { continue; }
          if (st.isSymbolicLink()) await fs.unlink(p); // a link goes as a link, never as its target
          else await fs.rm(p, { recursive: true, force: true });
        }
      } else {
        await fs.rm(abs, { recursive: true, force: true }); // strays at the desk root go with the session
      }
    }
    for (const sub of SUBDIRS) await fs.mkdir(path.join(dir, sub), { recursive: true });
    m.items = keepItems;
    await this.saveManifest(id, m);
    await writeJsonAtomic(path.join(dir, ".desk/plan.json"), { status: "", items: [] });
    await writeJsonAtomic(this.memosFile(id), { memos: [], turn: 0 }); // a fresh session numbers its turns from one
    await writeJsonAtomic(this.touchedFile(id), { at: Date.now(), since: null, folders: [] });
  }

  async _archiveDeskInner(id, name) {
    const dir = this.wsDir(id);
    await fs.mkdir(this.archivesDir(id), { recursive: true });
    const finalName = String(name || "").trim() || (await this.defaultArchiveName(id));
    // the file carries the name too: an index lost or hand-edited leaves the pack still named
    const fileBase = sanitizeName(finalName).replace(/:/g, "-").replace(/\.tar\.gz$/i, "") || "archive";
    const file = await uniqueInDir(this.archivesDir(id), `${fileBase}.tar.gz`);
    const target = path.join(this.archivesDir(id), file);
    const kids = (await fs.readdir(dir, { withFileTypes: true })).filter((c) => c.name !== "archive").map((c) => c.name);
    await this._tar(["-czf", target, "-C", dir, ...kids]);
    const st = await fs.stat(target);
    const [m, memos] = await Promise.all([this.manifest(id), this._memosRaw(id)]);
    const entry = {
      id: randomUUID().slice(0, 8),
      name: finalName,
      file,
      createdAt: Date.now(),
      size: st.size,
      sheets: m.items.length,
      memos: (memos.memos || []).length,
    };
    const idx = await readJson(this.archivesFile(id), { archives: [] });
    idx.archives ||= [];
    idx.archives.push(entry);
    await writeJsonAtomic(this.archivesFile(id), idx);
    await this._clearDeskContents(id);
    return entry;
  }

  async archiveDesk(id, name) {
    return this._tx(async () => this._archiveDeskInner(id, name));
  }

  /* Return the desk to a packed session. Order is the whole design, exactly as with firing:
     the chosen archive is unpacked to a staging folder under archive/ (the one place a clear
     never touches) and checked BEFORE the desk loses anything — a corrupt pack costs nothing.
     Only then is the current work archived-or-cleared, and the unpacked desk moved in. Folder
     symlinks already on the desk win over the pack's copies (they are the same links — refs
     were never cleared), and the current settings file wins over the packed one. */
  async restoreDesk(id, archiveId, archiveFirst, discard) {
    return this._tx(async () => {
      const dir = this.wsDir(id);
      const idx = await readJson(this.archivesFile(id), { archives: [] });
      const entry = (idx.archives || []).find((a) => a.id === archiveId);
      if (!entry) throw Object.assign(new Error("no such archive"), { status: 404 });
      const file = path.join(this.archivesDir(id), entry.file);
      if (!(await exists(file))) throw Object.assign(new Error("the archive file is gone from the desk folder"), { status: 410 });
      /* The guard is against ACCIDENTAL loss: a restore that never said what happens to the
         desk's work. An explicit discard — the human confirmed it out loud in the dialog — is
         not an accident, and refusing it here would only override a choice already made. */
      if (!archiveFirst && !discard && (await this.deskHasWork(id)))
        throw Object.assign(new Error("the desk still holds work — archive it first, or discard it deliberately"), { status: 409 });

      const tmp = path.join(this.archivesDir(id), `.restore-${randomUUID().slice(0, 8)}`);
      await fs.mkdir(tmp, { recursive: true });
      try {
        await this._tar(["-xzf", file, "-C", tmp]);
        const kids = await fs.readdir(tmp);
        // a desk pack holds at least one of the desk's own trees; anything else is not one
        if (!kids.some((k) => [".desk", "desk", "findings", "output"].includes(k)))
          throw Object.assign(new Error("that file is not a desk archive"), { status: 400 });

        const archived = archiveFirst ? await this._archiveDeskInner(id, archiveFirst.name) : await this._clearDeskContents(id) && null;

        for (const k of await fs.readdir(tmp, { withFileTypes: true })) {
          const from = path.join(tmp, k.name);
          const to = path.join(dir, k.name);
          if (k.name === "desk" && k.isDirectory()) {
            await fs.mkdir(to, { recursive: true });
            for (const s of await fs.readdir(from, { withFileTypes: true })) {
              if (s.name === "folders") {
                await fs.mkdir(path.join(to, "folders"), { recursive: true });
                for (const f of await fs.readdir(path.join(from, "folders"), { withFileTypes: true })) {
                  const fTo = path.join(to, "folders", f.name);
                  if (await exists(fTo)) continue; // the desk's own reference stands
                  await moveInto(path.join(from, "folders", f.name), fTo);
                }
              } else await moveInto(path.join(from, s.name), path.join(to, s.name));
            }
          } else if (k.isDirectory() && [".desk", "findings", "output"].includes(k.name)) {
            await fs.mkdir(to, { recursive: true });
            for (const s of await fs.readdir(from, { withFileTypes: true })) {
              if (k.name === ".desk" && s.name === "settings.json" && (await exists(path.join(to, s.name)))) continue;
              await moveInto(path.join(from, s.name), path.join(to, s.name));
            }
          } else {
            await fs.rm(to, { recursive: true, force: true });
            await moveInto(from, to);
          }
        }
        return { ok: true, restored: entry, archived };
      } finally {
        await fs.rm(tmp, { recursive: true, force: true }); // a staging folder never outlives its restore
      }
    });
  }

  async deleteArchive(id, archiveId) {
    return this._tx(async () => {
      const idx = await readJson(this.archivesFile(id), { archives: [] });
      const entry = (idx.archives || []).find((a) => a.id === archiveId);
      if (!entry) throw Object.assign(new Error("no such archive"), { status: 404 });
      idx.archives = (idx.archives || []).filter((a) => a.id !== archiveId);
      await fs.rm(path.join(this.archivesDir(id), entry.file), { force: true });
      await writeJsonAtomic(this.archivesFile(id), idx);
      return { ok: true };
    });
  }

  async reorder(id, stackKind, orderedIds) {
    return this._tx(async () => {
      const m = await this.manifest(id);
      const group = m.items.filter((it) => stackOf(it.kind) === stackKind);
      const byId = new Map(group.map((it) => [it.id, it]));
      const picked = orderedIds.map((x) => byId.get(x)).filter(Boolean);
      if (picked.length !== group.length || picked.length !== orderedIds.length)
        throw Object.assign(new Error("reorder mismatch"), { status: 400 });
      const firstPos = m.items.indexOf(group[0]);
      m.items = m.items.filter((it) => !byId.has(it.id));
      m.items.splice(firstPos, 0, ...picked);
      await this.saveManifest(id, m);
      return m.items;
    });
  }

  // ---- writing files into the workspace ----

  async writeTextItem(id, { kind, title, body, meta }) {
    const dir = this.wsDir(id);
    const subdir = kind === "spec" ? "desk/specs" : "desk/notes";
    const name = /\.md$/i.test(title) ? sanitizeName(title) : `${sanitizeName(title)}.md`;
    const rel = await uniqueInDir(path.join(dir, subdir), name);
    await fs.writeFile(path.join(dir, subdir, rel), body, "utf8");
    return this.addItem(id, {
      kind,
      title: rel,
      relPath: `${subdir}/${rel}`,
      size: Buffer.byteLength(body),
      mime: "text/markdown",
      meta,
    });
  }

  // Folders join the desk as a symlink — the workspace keeps only a path
  // reference; the human's folder itself stays exactly where it is.
  async addFolderRef(id, absPath) {
    const dir = this.wsDir(id);
    const links = path.join(dir, "desk/folders");
    await fs.mkdir(links, { recursive: true });
    const name = await uniqueInDir(links, sanitizeName(path.basename(absPath)));
    const link = path.join(links, name);
    await fs.symlink(absPath, link, "dir");
    let n = 0;
    const walk = async (d) => {
      if (n > 2000) return;
      try {
        for (const d2 of await fs.readdir(d, { withFileTypes: true })) {
          if (d2.isDirectory()) await walk(path.join(d, d2.name));
          else n++;
        }
      } catch { }
    };
    await walk(link);
    return this.addItem(id, {
      kind: "folder",
      title: path.basename(absPath),
      relPath: `desk/folders/${name}`,
      meta: { ref: absPath, files: n > 2000 ? `${n}+` : n },
    });
  }

  async writeFileItem(id, { kind, rel, data }) {
    const dir = this.wsDir(id);
    const subdir = kind === "image" ? "desk/images" : "desk/files";
    // relJoin sanitizes the client-supplied path but does NOT make it unique: a paste, a drop and a
    // picker can all hand us "image.png". Uniquify the basename against the target directory before
    // writing, the same way writeTextItem() and addFolderRef() already do — otherwise each later
    // upload overwrites the earlier file while every manifest entry keeps pointing at that one path.
    const clean = relJoin(rel);
    const relDir = path.dirname(clean);
    const baseDir = path.join(dir, subdir, relDir === "." ? "" : relDir);
    await fs.mkdir(baseDir, { recursive: true });
    const name = await uniqueInDir(baseDir, path.basename(clean));
    const targetRel = relDir === "." ? name : `${relDir}/${name}`;
    const abs = path.join(baseDir, name);
    await fs.writeFile(abs, data);
    return { subdir, targetRel, abs };
  }

  // ---- plan / trace / session ----

  async getPlan(id) {
    return readJson(path.join(this.wsDir(id), ".desk/plan.json"), { status: "", items: [] });
  }

  async savePlan(id, plan) {
    await writeJsonAtomic(path.join(this.wsDir(id), ".desk/plan.json"), plan);
  }

  async appendTrace(id, entry) {
    let line = JSON.stringify(entry);
    if (line.length > 60000) line = JSON.stringify({ t: entry.t, ts: entry.ts, text: "(entry truncated)" });
    await fs.appendFile(path.join(this.wsDir(id), ".desk/trace.jsonl"), line + "\n");
  }

  async getTrace(id, limit = 400) {
    let raw = "";
    try {
      raw = await fs.readFile(path.join(this.wsDir(id), ".desk/trace.jsonl"), "utf8");
    } catch {
      return [];
    }
    const lines = raw.split("\n").filter(Boolean);
    const tail = lines.slice(-limit);
    return tail.map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return { t: "raw", text: l.slice(0, 200) };
      }
    });
  }

  // ---- memos: one per finished turn ----
  // The memo is what the assistant leaves behind when it steps back: the outcome, the sheets
  // it produced, what it changed in the human's own folders, what it assumed, what is still
  // open. Written once at `agent_settled`; only ever edited again to mark it read.

  memosFile(id) {
    return path.join(this.wsDir(id), ".desk/memos.json");
  }

  async _memosRaw(id) {
    return readJson(this.memosFile(id), { memos: [] });
  }

  // the desk sees the memos that are on the desk; one put away waits on the shelf instead
  async getMemos(id, limit = 20) {
    const m = await this._memosRaw(id);
    return (m.memos || []).filter((x) => !x.shelvedAt).slice(-limit);
  }

  // every memo still on the desk, with no display limit: a clear must take all of them, or the
  // ones the desk was not showing would walk back in as soon as anything else went back
  async onDeskMemoTurns(id) {
    const m = await this._memosRaw(id);
    return (m.memos || []).filter((x) => !x.shelvedAt).map((x) => x.turn);
  }

  async getMemo(id, turn) {
    const m = await this._memosRaw(id);
    return (m.memos || []).find((x) => x.turn === turn) || null;
  }

  /* A memo is paper too: putting a turn away takes its memo with it. The memo record stays in
     memos.json — it is the log, and the turn counter lives there — it only wears a shelvedAt
     stamp while it waits on the shelf, and the shelf lists it as one more sheet. */
  memoShelfId(turn) {
    return `memo-${turn}`;
  }

  memoTurnOfShelfId(shelfId) {
    const mm = /^memo-(\d+)$/.exec(String(shelfId || ""));
    return mm ? Number(mm[1]) : null;
  }

  _memoShelfRow(m) {
    return {
      id: this.memoShelfId(m.turn),
      kind: "memo", // not an item: no file moved, nothing in trash.json
      title: `memo — turn ${m.turn}: ${m.headline || "the turn ended"}`,
      path: `${ASSISTANT_NAME}'s memo for that turn`,
      file: true,
      shelvedAt: m.shelvedAt,
      at: m.at ?? -1,
    };
  }

  // returns the memos that actually moved
  async shelveMemos(id, turns) {
    return this._tx(async () => {
      const m = await this._memosRaw(id);
      m.memos ||= [];
      const manifest = await this.manifest(id);
      const shelf = await readJson(this.shelfFile(id), { items: [] });
      // sit next to the papers it came with, whether they are still on the desk or already up
      const slotOf = (sid) => {
        const live = manifest.items.findIndex((x) => x.id === sid);
        if (live >= 0) return live;
        const e = (shelf.items || []).find((x) => x.id === sid);
        return e ? (e.at ?? -1) : -1;
      };
      const shelved = [];
      for (const turn of turns) {
        const memo = m.memos.find((x) => x.turn === Number(turn));
        if (!memo || memo.shelvedAt) continue;
        memo.unread = false; // putting it away counts as seeing it
        memo.shelvedAt = Date.now();
        const slots = (memo.sheets || []).map((s) => slotOf(s.id));
        memo.at = slots.length ? Math.min(...slots) : -1;
        shelved.push(memo);
      }
      if (!shelved.length) return { shelved };
      await writeJsonAtomic(this.memosFile(id), m);
      await this._marksShelve(id, shelved.map((x) => `memo:${x.turn}`), true);
      return { shelved };
    });
  }

  async unshelveMemo(id, turn) {
    return this._tx(async () => {
      const m = await this._memosRaw(id);
      const memo = (m.memos || []).find((x) => x.turn === Number(turn));
      if (!memo || !memo.shelvedAt) return { restored: false };
      delete memo.shelvedAt;
      delete memo.at;
      await writeJsonAtomic(this.memosFile(id), m);
      await this._marksShelve(id, [`memo:${turn}`], false);
      return { restored: true, memo };
    });
  }

  // thrown for good: the memo leaves the log, but the turn counter stays, so its number is
  // never handed out twice
  async throwMemo(id, turn) {
    return this._tx(async () => {
      const m = await this._memosRaw(id);
      const before = (m.memos || []).length;
      m.memos = (m.memos || []).filter((x) => x.turn !== Number(turn));
      if (m.memos.length === before) return { thrown: false };
      await writeJsonAtomic(this.memosFile(id), m);
      await this._marksDrop(id, (x) => x.sheetId !== `memo:${turn}`);
      return { thrown: true };
    });
  }

  async addMemo(id, memo) {
    return this._tx(async () => {
      const m = await readJson(this.memosFile(id), { memos: [] });
      m.memos ||= [];
      const at = m.memos.findIndex((x) => x.turn === memo.turn);
      if (at > -1) m.memos[at] = memo;
      else m.memos.push(memo);
      m.turn = Math.max(m.turn || 0, memo.turn || 0); // the counter outlives the process
      await writeJsonAtomic(this.memosFile(id), m);
      return memo;
    });
  }

  async markMemoRead(id, turn) {
    return this._tx(async () => {
      const m = await readJson(this.memosFile(id), { memos: [] });
      const memo = (m.memos || []).find((x) => x.turn === turn);
      if (!memo) return null;
      memo.unread = false;
      memo.openedAt = Date.now();
      await writeJsonAtomic(this.memosFile(id), m);
      return memo;
    });
  }

  /* "mark all read", which the Out-Tray offers at one desk and across every desk. Memos only: a mark
     is a work item and a question wants an answer, so neither is ever swept by a button whose verb is
     "read". Paper on the shelf is not unread paper — it waits up there with its unread flag already
     off — so the sweep sees only what is on the desk. Answers with the memos that actually moved,
     because the caller must say so per memo and the client must be able to undo exactly these. */
  async markAllMemosRead(id) {
    return this._memosSweep(id, false);
  }

  // the undo of that sweep: these turns go back to wearing their dot, nothing else moves
  async markMemosUnread(id, turns) {
    const want = new Set((turns || []).map(Number).filter(Number.isFinite));
    return this._memosSweep(id, true, want);
  }

  _memosSweep(id, unread, only) {
    return this._tx(async () => {
      const m = await this._memosRaw(id);
      const moved = [];
      for (const memo of m.memos || []) {
        if (memo.shelvedAt) continue;
        if (only && !only.has(memo.turn)) continue;
        if (!!memo.unread === unread) continue;
        memo.unread = unread;
        if (unread) delete memo.openedAt; // a memo that has been read again was not read this time
        else memo.openedAt = Date.now();
        moved.push(memo);
      }
      if (moved.length) await writeJsonAtomic(this.memosFile(id), m);
      return moved;
    });
  }

  /* The other half of the Out-Tray's sweep — and the desk keeps ONE truth for it, so this half invents no
     state of its own. "I have read this" is already a word the margin carries: `seen`, one of the closed
     statuses, which is exactly "looked at, no longer owed to the human". The tray reads `isOpen` and nothing
     else, so setting `seen` is what takes the row away; a second flag would be a second truth to drift.
     The one thing this button must never do is invent an answer, so the closing line is written by the DESK
     (`resolution.by: "desk"`), not by the human: `awaitAgent` stays false, the summoning brief claims no
     sentence the human never wrote, and the margin says "seen — read in the out-tray", which is what
     actually happened. Marks on paper that is on the shelf are not the tray's to sweep either way. */
  _marksSweep(id, settle, only) {
    return this._tx(async () => {
      const m = await this._marksRaw(id);
      const want = only ? new Set([...only].map(String)) : null;
      const moved = [];
      for (const mark of m.marks || []) {
        if (mark.shelvedAt) continue;
        if (want && !want.has(String(mark.id))) continue;
        if (settle) {
          if (!isOpen(mark)) continue; // only what the tray lists, which is exactly what `isOpen` says
          mark.status = "seen";
          mark.workedAt = Date.now();
          mark.resolution = { by: "desk", turn: null, note: "read in the out-tray", at: Date.now(), via: "out-tray" };
          delete mark.orphanedAt;
        } else {
          // undo reopens exactly what THIS button closed; anything another hand settled stays settled
          if (mark.status !== "seen" || mark.resolution?.via !== "out-tray") continue;
          mark.status = "open";
          mark.workedAt = null;
          delete mark.resolution;
          delete mark.orphanedAt;
          if (mark.anchor?.type === "span") mark.anchor.rev = null;
        }
        moved.push(mark);
      }
      if (moved.length) await this._saveMarks(id, m);
      return moved;
    });
  }

  async settleAllWaitingMarks(id) {
    return this._marksSweep(id, true);
  }

  // the undo: these rows wait in the tray again, exactly as they were written before the sweep
  async reopenMarksSetByTray(id, ids) {
    return this._marksSweep(id, false, ids);
  }

  // The turn counter is persisted the moment a turn starts, so a turn that dies halfway
  // (pi exits, server restarts) never has its number handed out twice.
  async saveTurnCounter(id, turn) {
    return this._tx(async () => {
      const m = await readJson(this.memosFile(id), { memos: [] });
      m.turn = Math.max(m.turn || 0, turn || 0);
      await writeJsonAtomic(this.memosFile(id), m);
      return m.turn;
    });
  }

  // Turn numbers live on disk — in memos and on the sheets they stamped — so numbering
  // continues after a server restart and after a desk reopened days later.
  async lastTurn(id) {
    const [m, m2] = await Promise.all([readJson(this.memosFile(id), { memos: [] }), this.manifest(id)]);
    let max = m.turn || 0;
    for (const x of m.memos || []) max = Math.max(max, x.turn || 0);
    for (const it of m2.items) max = Math.max(max, it.turn || 0);
    return max;
  }

  /* ---- Marginalia: marks on the paper, kept in the desk's margin ------------------------------
     A mark is one anchored sentence about one span of one sheet. The margin lives in `.desk/` and
     NEVER inside the paper, for three reasons that matter more than the aesthetics: the assistant
     rewrites whole files and a marked-up file invites it to rewrite the markup too; a sheet inside a
     linked folder must never put the human's reaction into their repo or their git diff; and a mark
     can then shelve, come back and die with its sheet exactly like every other sheet, because the
     desk already knows how to do that. See server/marks.js for how a span survives a rewrite. */
  marksFile(id) {
    return path.join(this.wsDir(id), ".desk/marks.json");
  }

  /* Do two doubts point at the same clause? The quote decides when it still reads the same — folded, so a
     re-flowed line does not hide a duplicate — and when the words differ, the SPANS decide: the older mark is
     re-found in the current text and two clauses overlapping by half are one clause, whichever way the paper
     was rearranged. Nothing is refused on a span that could not be found at all. */
  sameClause(text, mark, anchor) {
    const mine = String(anchor?.quote || "").trim().toLowerCase();
    const theirs = String(mark?.anchor?.quote || "").trim().toLowerCase();
    if (!mine || !theirs) return false;
    if (mine === theirs) return true;
    // containment counts only for a quote long enough to be a clause; a three-letter word inside the older
    // quote is not the same claim, and refusing that would teach the assistant to stop doubting
    const shorter = Math.min(mine.length, theirs.length);
    if (shorter >= 12 && (mine.includes(theirs) || theirs.includes(mine))) return true;
    if (!text || mark.anchor?.type !== "span") return false;
    const other = resolveAnchor(text, mark.anchor);
    if (other.how === "orphaned") return false;
    const overlap = Math.min(anchor.end, other.end) - Math.max(anchor.start, other.start);
    const shortest = Math.max(1, Math.min(anchor.end - anchor.start, other.end - other.start));
    return overlap / shortest >= 0.5;
  }

  async _marksRaw(id) {
    return readJson(this.marksFile(id), { marks: [] });
  }

  async _saveMarks(id, m) {
    await writeJsonAtomic(this.marksFile(id), m);
  }

  // marks on the desk; `shelved: true` asks for the ones waiting on the shelf with their sheet
  async getMarks(id, { sheetId = null, shelved = false } = {}) {
    const m = await this._marksRaw(id);
    let list = m.marks || [];
    if (sheetId) list = list.filter((x) => x.sheetId === sheetId);
    if (!shelved) list = list.filter((x) => !x.shelvedAt);
    /* `awaiting` is derived, never stored: the human's answer, in their own words, that the assistant has
       not acknowledged by closing the mark itself. Clients (the CLI, the margin column) read this instead
       of re-implementing the rule and drifting from the desk's own. */
    return list.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      .map((x) => ({ ...x, awaiting: awaitsAgent(x) }));
  }

  /* What a mark may attach to: a text sheet on the desk, or a turn memo by `memo:<turn>`. A folder,
     a picture or a binary is refused here rather than at the client, because a mark that cannot be
     anchored is a note with nowhere to go — and `voice` is markdown like any other note, so it is
     markable. */
  async markTarget(id, sheetId) {
    const turn = this.memoTurnOfShelfId(String(sheetId || "").replace(/^memo:/, "memo-"));
    if (turn !== null) {
      const memo = await this.getMemo(id, turn);
      return memo ? { kind: "memo", turn, sheetId: `memo:${turn}` } : null;
    }
    const item = await this.findItem(id, sheetId);
    if (!item) return null;
    if (item.kind === "folder" || item.kind === "image") return null;
    const abs = path.join(this.wsDir(id), item.path);
    const st = await fs.stat(abs).catch(() => null);
    if (!st || st.size > 2_000_000) return null;
    if (IMAGE_MIME.has(path.extname(item.path).toLowerCase())) return null;
    const buf = await fs.readFile(abs).catch(() => null);
    if (buf === null) return null;
    if (!TEXT_EXT.has(path.extname(item.path).toLowerCase()) && buf.includes(0)) return null;
    return { kind: "item", item, sheetId: item.id, text: buf.toString("utf8") };
  }

  async addMark(id, { sheetId, kind = "query", author = "human", body, anchor, turn = null }) {
    return this._tx(async () => {
      const t = await this.markTarget(id, sheetId);
      if (!t) throw Object.assign(new Error("nothing here to mark — a mark needs a sheet of text"), { status: 404 });
      if (!MARK_KINDS.includes(kind))
        throw Object.assign(new Error(`unknown mark kind "${kind}"`), { status: 400 });
      const agentPen = AGENT_KINDS.includes(kind);
      if (agentPen && author !== "agent")
        throw Object.assign(new Error("only the pencil writes doubts — that mark is the assistant's to make"), { status: 400 });
      if (!agentPen && author === "agent")
        throw Object.assign(new Error("the assistant holds the pencil: it may mark doubts, not judgments"), { status: 400 });
      const words = String(body ?? "").replace(/\s+$/, "").trim();
      if (!words) throw Object.assign(new Error("a mark with no words in it is a blank page"), { status: 400 });

      let a;
      if (t.kind === "memo") {
        if (anchor?.type !== "field" || anchor.field == null)
          throw Object.assign(new Error("a mark on a memo names the field it lies beside"), { status: 400 });
        const memo = await this.getMemo(id, t.turn);
        const r = resolveFieldAnchor(memo, anchor);
        if (r.how === "orphaned")
          throw Object.assign(new Error("that part of the memo is not there — it may have been rewritten"), { status: 409 });
        a = { type: "field", turn: t.turn, field: String(anchor.field), index: Number.isInteger(anchor.index) ? anchor.index : null, text: r.text.slice(0, 400) };
      } else {
        a = makeSpanAnchor(t.text, {
          quote: anchor?.quote ?? "",
          before: anchor?.before,
          after: anchor?.after,
          start: Number.isInteger(anchor?.start) ? anchor.start : null,
          end: Number.isInteger(anchor?.end) ? anchor.end : null,
          block: anchor?.block,
        });
      }

      // the pencil stays a signal: a paper with twelve doubts has no doubts
      if (agentPen) {
        const prior = ((await this._marksRaw(id)).marks || []).filter(
          (x) => x.sheetId === t.sheetId && x.author === "agent" && x.kind === "doubt",
        );
        /* The one refusal with a reward, checked FIRST: re-doubting a clause the human already answered is the
           failure this feature exists to prevent, and the answer is exactly the thing the assistant was missing
           — so the refusal must be the one that carries it, not the generic count of a full margin. */
        const dup = t.kind === "item" ? prior.find((x) => awaitsAgent(x) && this.sameClause(t.text, x, a)) : null;
        if (dup)
          throw Object.assign(
            new Error(
              `the human already answered that clause in the margin: “${humanAnswers(dup).slice(-1)[0]?.note || answerNote(dup)}” — build on the answer instead of re-marking the doubt, and close it so the desk knows you read it: desk.mjs resolve ${dup.id} --status worked --note "used your answer"`,
            ),
            { status: 409 },
          );
        /* An answer the assistant has not acknowledged yet still HOLDS its slot on the paper. Counting only
           `isOpen` here is what let one clause be doubted three times over: the human settles the doubt, the
           slot frees, and the next turn re-asks a question that was already answered. The refusal says which
           ones are owed back, so a full margin reads as a short list of closings rather than a wall. */
        const held = prior.filter((x) => isOpen(x) || awaitsAgent(x));
        if (held.length >= MAX_DOUBTS_PER_SHEET) {
          const owed = held.filter(awaitsAgent).slice(0, MAX_DOUBTS_PER_SHEET).map((x) => `${x.id}: “${ledgerLine(answerNote(x), 60)}”`);
          throw Object.assign(
            new Error(
              `this sheet already carries ${held.length} doubts still standing — say the rest in the memo instead` +
              (owed.length
                ? `. ${prior.filter(awaitsAgent).length} of them are answers the human gave you that you have not acknowledged; close them and the slots come back: ${owed.join("; ")} — each with: desk.mjs resolve <id> --status worked --note "used your answer"`
                : ""),
            ),
            { status: 409 },
          );
        }
      }

      const m = await this._marksRaw(id);
      m.marks ||= [];
      const mark = {
        id: randomUUID().slice(0, 8),
        sheetId: t.sheetId,
        // a sheet's title travels with the mark: the tray and the brief must name the paper even
        // after the sheet itself has gone to the shelf
        sheet: t.kind === "memo" ? `memo — turn ${t.turn}` : t.item.title,
        kind,
        author,
        body: words,
        anchor: a,
        status: a.unresolved ? "orphaned" : "open",
        resolution: null,
        turn: turn ?? null, // the summoning this mark was made against, when there was one
        createdAt: Date.now(),
        workedAt: null,
      };
      if (a.unresolved) a.rev = null; // no revision to compare against: the next sweep must re-search
      m.marks.push(mark);
      await this._saveMarks(id, m);
      return mark;
    });
  }

  async editMark(id, markId, { body, author = "human" } = {}) {
    return this._tx(async () => {
      const m = await this._marksRaw(id);
      const mark = (m.marks || []).find((x) => x.id === markId);
      if (!mark) throw Object.assign(new Error("mark not found"), { status: 404 });
      /* The one guard that matters most: an assistant that can reword the reviewer's sentence can make
         the review say anything. The pencil may fix its own mark; the red pen is not its to hold. */
      if (author === "agent" && mark.author === "human")
        throw Object.assign(new Error("the red pen is the human's — you may work their mark, not rewrite their sentence"), { status: 403 });
      const words = String(body ?? "").replace(/\s+$/, "").trim();
      if (!words) throw Object.assign(new Error("a mark with no words in it is a blank page"), { status: 400 });
      mark.body = words;
      mark.editedAt = Date.now();
      await this._saveMarks(id, m);
      return mark;
    });
  }

  /* Closing a mark is the part with a duty in it. `answered` carries the answer and `declined` carries
     the reason — an objection waved away without a word is the silence Marginalia exists to end.

     Two things ride on WHO closed it, which is why `resolution.by` is recorded and the human's sentences are
     appended to `mark.answers` rather than overwritten: the desk must tell "the human answered my doubt" apart
     from "the assistant filed its own paperwork", and the red pen's words must survive the pencil editing the
     same field afterwards. */
  async setMarkStatus(id, markId, { status, note = "", turn = null, author = "human" }) {
    return this._tx(async () => {
      if (!MARK_STATUS.includes(status))
        throw Object.assign(new Error(`unknown mark status "${status}"`), { status: 400 });
      /* Reopening a mark, or declaring it lost, is the human's judgement about whether their own review
         is satisfied — the assistant's door closes marks, it does not un-close them. (The sweep sets
         `orphaned` internally, not through here, so the desk can still report an honest loss.) */
      if (author === "agent" && (status === "open" || status === "orphaned"))
        throw Object.assign(new Error(`only the human can ${status === "open" ? "reopen a mark" : "declare one lost"}; you may work it, or say why not`), { status: 403 });
      const words = String(note ?? "").replace(/\s+$/, "").trim();
      if ((status === "declined" || status === "answered") && !words)
        throw Object.assign(new Error(`a mark that is ${status} owes a line saying so`), { status: 400 });
      const m = await this._marksRaw(id);
      const mark = (m.marks || []).find((x) => x.id === markId);
      if (!mark) throw Object.assign(new Error("mark not found"), { status: 404 });
      /* Settling a doubt is the one closing the HUMAN owes words to. That sentence is the whole product — it is
         what the pencil asked for and what the next turn will build on. A doubt marked settled with nothing
         written in the margin is the silence this feature was built to end, and it reaches the assistant as an
         empty answer, which is worse than none: it reads as "nobody objected". */
      if (author === "human" && mark.kind === "doubt" && status !== "open" && !words)
        throw Object.assign(new Error("settling a doubt costs one line — write the answer the assistant should build on"), { status: 400 });
      if (status === "open") {
        mark.status = "open"; // reopened: the answer that closed it stays visible, the clock starts again
        mark.workedAt = null;
        // a mark the Out-Tray swept away and the human now reopens was never settled by anybody: the desk's
        // own closing line goes with it, or the margin would read "done" on a mark that is open again
        if (mark.resolution?.via === "out-tray") delete mark.resolution;
        if (mark.anchor?.type === "span") mark.anchor.rev = null; // and re-read against the current paper
      } else {
        mark.status = status;
        mark.workedAt = Date.now();
        mark.resolution = { by: author, turn: turn ?? null, note: words, at: Date.now() };
        if (author === "human" && words) {
          const log = (mark.answers ||= []);
          if (!log.some((x) => x?.by === "human" && x.note === words))
            log.push({ by: "human", note: words, at: Date.now(), turn: turn ?? null });
        }
      }
      delete mark.orphanedAt;
      await this._saveMarks(id, m);
      return mark;
    });
  }

  async removeMark(id, markId) {
    return this._tx(async () => {
      const m = await this._marksRaw(id);
      const before = (m.marks || []).length;
      m.marks = (m.marks || []).filter((x) => x.id !== markId);
      if (m.marks.length === before) return { thrown: false };
      await this._saveMarks(id, m);
      return { thrown: true };
    });
  }

  /* Every sheet with what its margin still owes, in one read: what a card's badge, the margin and the brief
     all ask for. Keyed by sheetId so brief() can look a sheet up as it walks the manifest.
     `openMarksBySheet` keeps its old, honest meaning — marks owed TO the human, which is what a badge counts.
     The brief needs both directions of the margin, so it asks for `briefMarksBySheet`, which additionally
     carries the marks the human answered and the assistant has not acknowledged. */
  async openMarksBySheet(id) {
    const m = await this._marksRaw(id);
    const bySheet = new Map();
    for (const mark of m.marks || []) {
      if (!isOpen(mark)) continue;
      if (!bySheet.has(mark.sheetId)) bySheet.set(mark.sheetId, []);
      bySheet.get(mark.sheetId).push(mark);
    }
    return bySheet;
  }

  async briefMarksBySheet(id) {
    const m = await this._marksRaw(id);
    const bySheet = new Map();
    for (const mark of m.marks || []) {
      if (!isOpen(mark) && !awaitsAgent(mark) && !answersAway(mark)) continue;
      if (!bySheet.has(mark.sheetId)) bySheet.set(mark.sheetId, []);
      bySheet.get(mark.sheetId).push(mark);
    }
    return bySheet;
  }

  // the desk's own count, for the state payload and the topbar
  async markCounts(id) {
    const m = await this._marksRaw(id);
    const bySheet = {};
    let open = 0;
    let orphaned = 0;
    let awaiting = 0;
    for (const mark of m.marks || []) {
      if (awaitsAgent(mark)) awaiting++;
      if (!isOpen(mark)) continue;
      open++;
      bySheet[mark.sheetId] = (bySheet[mark.sheetId] || 0) + 1;
      if (mark.status === "orphaned") orphaned++;
    }
    return { open, orphaned, awaiting, bySheet };
  }

  /* Re-anchor the marks on sheets whose bytes moved. Called at the end of a turn, which is the one
     moment the desk knows the papers changed. A sheet whose stored `rev` still matches its hash is
     not searched at all, so an unchanged desk costs a hash per marked sheet and nothing else. */
  async reanchorMarks(id) {
    return this._tx(async () => {
      const m = await this._marksRaw(id);
      const marks = m.marks || [];
      if (!marks.length) return { moved: [], kept: [], sheets: 0 };
      const bySheet = new Map();
      for (const mark of marks) {
        if (mark.shelvedAt || mark.anchor?.type !== "span") continue;
        if (!bySheet.has(mark.sheetId)) bySheet.set(mark.sheetId, []);
        bySheet.get(mark.sheetId).push(mark);
      }
      const moved = [];
      const kept = [];
      let sheets = 0;
      for (const [sheetId, list] of bySheet) {
        const t = await this.markTarget(id, sheetId);
        // the sheet is gone (shelved by another tab, deleted, replaced by a picture): every mark on
        // it is orphaned rather than dropped, because the human's sentence is still worth keeping
        const text = t?.kind === "item" ? t.text : null;
        if (text === null) {
          for (const mark of list) {
            // a mark that was already dealt with stays dealt with: losing the sheet does not un-answer it
            if (isOpen(mark) && mark.status !== "orphaned") { mark.status = "orphaned"; mark.orphanedAt = Date.now(); }
            moved.push({ id: mark.id, sheetId, how: "orphaned", sheet: mark.sheet });
          }
          continue;
        }
        sheets++;
        const rev = textRev(text);
        const changed = list.some((x) => x.anchor.rev !== rev);
        if (!changed) continue;
        const before = new Map(list.filter((x) => x.kind === "keep").map((x) => [x.id, x.anchor.how]));
        const ms = reanchorSheet(text, list);
        for (const one of ms) moved.push({ ...one, sheetId, sheet: list.find((x) => x.id === one.id)?.sheet });
        for (const mark of list) {
          if (mark.kind !== "keep") continue;
          const was = before.get(mark.id);
          const now = mark.anchor.how;
          if (was === undefined || was !== now) kept.push({ sheet: mark.sheet, sheetId, mark: mark.id, status: now === "exact" ? "kept" : now === "rewritten" ? "rewritten" : "gone" });
        }
      }
      if (moved.length || kept.length) await this._saveMarks(id, m);
      return { moved, kept, sheets };
    });
  }

  // ---- marks travel with their sheet: shelf, throw, fire ----
  // These run INSIDE an existing _tx body — _tx cannot nest — so they take no lock of their own.
  async _marksShelve(id, sheetIds, on) {
    const m = await this._marksRaw(id);
    let touched = false;
    for (const mark of m.marks || []) {
      if (!sheetIds.includes(mark.sheetId)) continue;
      if (!!mark.shelvedAt === !!on) continue;
      if (on) mark.shelvedAt = Date.now();
      else delete mark.shelvedAt;
      touched = true;
    }
    if (touched) await this._saveMarks(id, m);
    return touched;
  }

  async _marksDrop(id, keep) {
    const m = await this._marksRaw(id);
    const before = (m.marks || []).length;
    m.marks = (m.marks || []).filter(keep);
    const dropped = before - m.marks.length;
    if (dropped) await this._saveMarks(id, m);
    return dropped;
  }

  /* What the Out-Tray answers with: every desk, and on each one what is owed to the human — and the desk
     keeps ONE truth for that, which is `isOpen` plus the memo's unread flag plus the attention ledger. A mark
     the tray swept is `seen` and so is not open; a memo that was read is not unread; nothing in this list is
     stored for the tray's eyes only, and nothing the tray took is lost — the margin holds settled marks where
     the desk has always held them, under the sheet they were written on. */
  async tray() {
    const r = await this.loadRegistry();
    const out = [];
    for (const w of r.workspaces) {
      const rows = [];
      const [marks, memos, attention] = await Promise.all([
        this.getMarks(w.id),
        this.getMemos(w.id, 50),
        this.attentionFor(w.id),
      ]);
      const unread = memos.filter((x) => x.unread).sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
      for (const memo of unread)
        rows.push({ kind: "memo", ws: w.id, turn: memo.turn, label: memo.headline || "the assistant finished a turn", at: memo.endedAt });
      for (const mark of marks.filter(isOpen))
        rows.push({
          kind: mark.status === "orphaned" ? "orphaned" : "mark",
          ws: w.id,
          sheetId: mark.sheetId,
          mark: mark.id,
          markKind: mark.kind,
          label: `${mark.sheet || "a sheet"}: ${mark.body}`.replace(/\s+/g, " ").slice(0, 120),
          at: mark.createdAt,
        });
      if (attention?.need === "question" && !rows.some((x) => x.kind === "question"))
        rows.push({
          kind: "question",
          review: !!attention.review,
          ws: w.id,
          questionId: attention.questionId,
          label: attention.headline || "the assistant has a question",
          at: attention.at,
        });
      if (!rows.length) continue;
      rows.sort((a, b) => (a.at || 0) - (b.at || 0)); // oldest first: what has waited longest is what you most nearly missed
      out.push({ id: w.id, name: w.name, rows });
    }
    return out;
  }

  /* ---- the attention ledger: the desk remembers that it needed somebody ----
     A notification that flies past a sleeping tab is gone; a need written here is not. This one
     small file is derived state — rebuildable from the memos on the desk and the questions the
     seated assistant is holding — and it is the only thing the notification layer reads.
     `seq` moves whenever the need or its wording moves, and that is what every claim is keyed on:
     one banner per need, however many tabs or workers saw the frame that carried it.
     Priority is error > question > unread memo, and the *oldest* unmet need is the one reported:
     what has waited longest is what the human most nearly missed. Nothing outside the two methods
     below writes this file. */
  attentionFile(id) {
    return path.join(this.wsDir(id), ".desk/attention.json");
  }

  // the need standing right now, or null when the desk wants nothing
  async attentionFor(id) {
    try {
      const a = await readJson(this.attentionFile(id), null);
      return a && a.need ? a : null;
    } catch {
      return null; // a desk folder that is gone cannot be waiting for anyone
    }
  }

  // every desk with its ledger, in one read: what /api/attention answers with, and what a worker
  // that just woke up re-arms its reminders from
  async allAttention() {
    const r = await this.loadRegistry();
    const out = [];
    for (const w of r.workspaces) out.push({ id: w.id, name: w.name, attention: await this.attentionFor(w.id) });
    return out;
  }

  /* The ledger's only two writers. `want` is the highest-priority need as best the caller knows it
     ({need, headline, turn, questionId}) or null for "nothing is outstanding"; a need that has not
     moved does not bump `seq`, so a recompute that changes nothing never re-notifies anybody. */
  async _commitAttention(id, cur, want) {
    const same = (a, b) => String(a ?? "") === String(b ?? "");
    const identity = (r) => `${r.need}|${r.turn ?? ""}|${r.questionId ?? ""}|${r.headline ?? ""}`;
    const high = Math.max(Number(cur?.seq || 0), Number(cur?.high || 0));
    if (!want || !want.need) {
      if (!cur || !cur.need) return { changed: false, rec: cur || null, id }; // already quiet: say nothing, again and again
      const rec = {
        seq: high + 1, high: high + 1, need: null, at: cur.at ?? null, turn: null, questionId: null,
        headline: "", clearedAt: Date.now(), was: cur.need, byNeed: cur.byNeed || null,
      };
      await writeJsonAtomic(this.attentionFile(id), rec);
      return { changed: true, rec, id };
    }
    if (cur && cur.need === want.need && identity(cur) === identity(want))
      return { changed: false, rec: cur, id }; // the same need, unchanged wording: nobody needs to hear it twice
    /* The seq a need was first announced at is remembered per need (`byNeed`), so a need that comes
       *back* — the question got answered and the unread memo is what remains — arrives on the wire
       with the seq the human already saw. The claim keyed on it holds: the desk's headline moves,
       and the banner is not raised a second time for news that was never new. `high` keeps the
       counter moving forward even while a reused seq travels backwards along it. */
    const prior = (cur?.byNeed || {})[want.need];
    const reused = prior && identity(prior) === identity(want) ? Number(prior.seq) : null;
    const seq = reused ?? high + 1;
    const byNeed = { ...(cur?.byNeed || {}) };
    /* `review` rides along because it is the only thing that tells a question with a list in it from a
       question with a sentence in it — the notification's own wording, carried to the lock screen. */
    const extra = want.review ? { review: true } : {};
    if (reused === null)
      byNeed[want.need] = { need: want.need, seq, headline: String(want.headline || ""), turn: want.turn ?? null, questionId: want.questionId ?? null, ...extra };
    const rec = {
      seq,
      high: high + 1,
      need: want.need,
      at: want.at ?? Date.now(),
      turn: want.turn ?? null,
      questionId: want.questionId ?? null,
      headline: String(want.headline || ""),
      clearedAt: null,
      byNeed,
      ...extra,
    };
    await writeJsonAtomic(this.attentionFile(id), rec);
    return { changed: true, rec, id };
  }


  /* Reduce a desk to the one thing it is waiting on, and write it. `openQuestions` are the ones the
     seated assistant is holding (oldest first); `extra` is how the agent layer reports what memos
     cannot describe — an {need:"error", headline} to open one, `false` to close an open error,
     omitted to carry an existing error forward. */
  async recomputeAttention(id, openQuestions = [], extra) {
    return this._tx(async () => {
      const cur = await readJson(this.attentionFile(id), null);
      let want = null;
      if (extra && extra.need) want = { ...extra };
      else if (extra !== false && cur?.need === "error" && !cur.clearedAt)
        want = { need: "error", headline: cur.headline, at: cur.at }; // still the worst news on the desk
      if (!want) {
        const q = (openQuestions || []).find((x) => x && (x.title || x.id));
        /* A review is a question in the ledger's eyes — the same rail, the same ladder, the same click —
           with one extra mark so the tray and the notification can say what is actually being asked. */
        if (q) want = { need: "question", questionId: q.id, review: !!q.review, headline: ledgerLine(q.title || "the assistant has a question") };
      }
      if (!want) {
        const unread = ((await this._memosRaw(id)).memos || [])
          .filter((m) => !m.shelvedAt && m.unread)
          .sort((a, b) => (a.endedAt || a.turn || 0) - (b.endedAt || b.turn || 0));
        if (unread.length)
          want = { need: "turn", turn: unread[0].turn, at: unread[0].endedAt ?? null, headline: ledgerLine(unread[0].headline || "the assistant finished a turn") };
      }
      return this._commitAttention(id, cur, want);
    });
  }

  // for the one need memos and questions cannot describe: the assistant's process died mid-turn
  async setAttention(id, want) {
    return this._tx(async () => {
      const cur = await readJson(this.attentionFile(id), null);
      return this._commitAttention(id, cur, want);
    });
  }

  // ---- what changed in the human's own folders ----
  // Measured on disk at the end of a turn, never narrated by the assistant: the tool log
  // cannot see a file rewritten by `bash`, and a claim is not a fact.

  touchedFile(id) {
    return path.join(this.wsDir(id), ".desk/touched.json");
  }

  async getTouched(id) {
    return readJson(this.touchedFile(id), { at: null, since: null, folders: [] });
  }

  async saveTouched(id, snapshot) {
    return this._tx(async () => {
      await writeJsonAtomic(this.touchedFile(id), snapshot);
      return snapshot;
    });
  }

  // One row per folder linked on the desk. git when the folder is in a repo (honest file
  // list + +/- totals), an mtime sweep otherwise.
  async touchedFiles(id, sinceMs) {
    const dir = this.wsDir(id);
    const m = await this.manifest(id);
    const folders = [];
    for (const it of m.items) {
      if (it.kind !== "folder") continue;
      const link = path.join(dir, it.path);
      const target = await fs.realpath(link).catch(() => null);
      if (!target) {
        folders.push({ id: it.id, folder: it.title, ref: it.meta?.ref || link, missing: true });
        continue;
      }
      folders.push((await gitTouched(it, target, dir)) || (await mtimeTouched(it, target, sinceMs, dir)));
    }
    return { at: Date.now(), since: sinceMs ?? null, folders };
  }

  async getOrCreateSessionId(id) {
    const p = path.join(this.wsDir(id), ".desk/session.json");
    let s = await readJson(p, null);
    if (!s || !s.sessionId) {
      s = { sessionId: randomUUID() };
      await writeJsonAtomic(p, s);
    }
    return s.sessionId;
  }

  // "Forget this desk" is a rotation, not an edit: pi is launched with --session-id, so handing
  // it an id it has never seen is what makes the next summoning start with an empty context.
  // The old session file — the conversation itself — is pi's to keep; agent.js sets it aside.
  async rotateSessionId(id) {
    const p = path.join(this.wsDir(id), ".desk/session.json");
    const previous = (await readJson(p, null))?.sessionId || null;
    const next = { sessionId: randomUUID(), clearedAt: Date.now(), clearedFrom: previous };
    await writeJsonAtomic(p, next);
    return { previous, sessionId: next.sessionId };
  }

  // the activity trace is the human's log of the turn, and it is the one record DeskWork is
  // happy to lose: the memos and every sheet on the desk carry the outcome
  async clearTrace(id) {
    await fs.rm(path.join(this.wsDir(id), ".desk/trace.jsonl"), { force: true });
  }

  // the clipboard is the assistant's own scratch pad — what it pinned for itself belongs to the
  // memory being forgotten, so it goes with it. getPlan() reads a missing file as "nothing pinned".
  async clearPlan(id) {
    await fs.rm(path.join(this.wsDir(id), ".desk/plan.json"), { force: true });
  }

  /* ---- the side chat: a conversation with its own memory and no part in the desk ----
     Three files, all under `.desk/chat/`: the session id pi is seated with, pi's own session tree,
     and the log the chat panel paints. The log is the human's view of the conversation and nothing
     more — it is never read back into a prompt, never listed by brief(), and never swept as a
     leftover, because leftovers are only ever counted under findings/ and output/. */
  chatDir(id) {
    return path.join(this.wsDir(id), ".desk/chat");
  }

  chatSessionsDir(id) {
    return path.join(this.chatDir(id), "sessions");
  }

  chatLogFile(id) {
    return path.join(this.chatDir(id), "log.jsonl");
  }

  async appendChatLine(id, rec) {
    let line = "";
    try {
      line = JSON.stringify(rec);
      if (line.length > 60000) line = JSON.stringify({ ts: rec.ts, role: rec.role, text: "(long line truncated)" });
    } catch {
      return;
    }
    await fs.mkdir(this.chatDir(id), { recursive: true }); // desks older than the feature have no such folder
    await fs.appendFile(this.chatLogFile(id), line + "\n");
  }

  async getChatLog(id, limit = 400) {
    let raw = "";
    try {
      raw = await fs.readFile(this.chatLogFile(id), "utf8");
    } catch {
      return [];
    }
    return raw.split("\n").filter(Boolean).slice(-limit).map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return { ts: Date.now(), role: "raw", text: l.slice(0, 200) };
      }
    });
  }

  async chatCount(id) {
    try {
      return (await fs.readFile(this.chatLogFile(id), "utf8")).split("\n").filter(Boolean).length;
    } catch {
      return 0;
    }
  }

  async clearChatLog(id) {
    await fs.mkdir(this.chatDir(id), { recursive: true });
    await fs.writeFile(this.chatLogFile(id), "");
  }

  async getOrCreateChatSessionId(id) {
    const p = path.join(this.chatDir(id), "session.json");
    let s = await readJson(p, null);
    if (!s || !s.sessionId) {
      await fs.mkdir(this.chatDir(id), { recursive: true });
      s = { sessionId: randomUUID() };
      await writeJsonAtomic(p, s);
    }
    return s.sessionId;
  }

  // "clear" in a side chat is the same rotation the desk's clear-traces does: pi is launched with
  // --session-id, so a new id is what makes the next message start with nothing behind it.
  async rotateChatSessionId(id) {
    const p = path.join(this.chatDir(id), "session.json");
    const previous = (await readJson(p, null))?.sessionId || null;
    await fs.mkdir(this.chatDir(id), { recursive: true });
    const next = { sessionId: randomUUID(), clearedAt: Date.now(), clearedFrom: previous };
    await writeJsonAtomic(p, next);
    return { previous, sessionId: next.sessionId };
  }

  // ---- content previews ----

  async itemContent(id, item) {
    const abs = path.join(this.wsDir(id), item.path);
    if (item.kind === "folder") {
      const lstat = await fs.lstat(abs).catch(() => null);
      const ref = lstat?.isSymbolicLink() ? path.resolve(await fs.readlink(abs)) : null;
      if (!(await fs.stat(abs).catch(() => null))) {
        return { kind: "folder", entries: [], total: 0, ref, missing: true };
      }
      const entries = [];
      let count = 0;
      const walk = async (dir, depth) => {
        if (entries.length >= 400) return;
        let dents = [];
        try {
          dents = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        dents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
        for (const d of dents) {
          count++;
          if (entries.length < 400) entries.push(`${"\u00A0\u00A0".repeat(depth)}${d.name}${d.isDirectory() ? "/" : ""}`);
          if (d.isDirectory()) await walk(path.join(dir, d.name), depth + 1);
        }
      };
      await walk(abs, 0);
      return { kind: "folder", entries, total: count, ref };
    }
    const ext = path.extname(item.path).toLowerCase();
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat) return { kind: "text", text: "(missing — this sheet is no longer on the desk)" };
    // A picture is a picture whoever wrote it — see IMAGE_MIME. Never size-capped: the viewer hands
    // the bytes to the browser, and a 6 MB screenshot is still worth looking at.
    if (item.kind === "image" || IMAGE_MIME.has(ext)) {
      return { kind: "image", url: `/api/items/${item.id}/raw`, mime: item.mime || imageMime(item.path), size: stat.size };
    }
    if (stat.size > 2_000_000) return { kind: "binary", size: stat.size };
    const buf = await fs.readFile(abs).catch(() => null);
    if (buf === null) return { kind: "binary", size: 0 };
    if (!TEXT_EXT.has(ext) && buf.includes(0)) return { kind: "binary", size: stat.size };
    return { kind: "text", text: buf.toString("utf8"), ext };
  }

  async readRaw(id, item) {
    return fs.readFile(path.join(this.wsDir(id), item.path));
  }

  // ---- desk briefing for summoning ----

  async brief(id) {
    const m = await this.manifest(id);
    const dir = this.wsDir(id);
    // a sheet with marks on it is a sheet with work owed on it, in either direction, and the assistant must
    // not have to read the paper to find that out
    const marks = await this.briefMarksBySheet(id);
    /* An answer on a paper that is not on the desk — put away with its sheet, or fired — is the human's words
       lost twice: once unread, once silently. Name the paper and say it is away, rather than let a summoning
       go ahead as though the margin were empty. */
    const onDesk = new Set(m.items.map((x) => x.id));
    const owed = (x) => awaitsAgent(x) || answersAway(x);
    const offDesk = [...marks.entries()].filter(([k, list]) => !String(k).startsWith("memo:") && !onDesk.has(k) && list.some(owed));
    const offLine = offDesk.length
      ? `\n- [ANSWERS OFF THE DESK] ${offDesk.reduce((n, [, l]) => n + l.filter(owed).length, 0)} answer(s) the assistant owes lie on papers that are not on the desk (${offDesk.slice(0, 3).map(([, l]) => `in “${l[0]?.sheet || "a sheet"}”: ${l.filter(owed).slice(0, 2).map((x) => `the human wrote “${ledgerLine(answerNote(x), 70)}”`).join("; ")}`).join("; ")}) — bring those sheets back off the shelf before implementing what they settle`
      : "";
    if (!m.items.length) return "(The desk is completely empty — no context was prepared.)" + offLine;
    const lines = [];
    const kindNames = {
      spec: "SPEC", note: "NOTE", voice: "VOICE NOTE", file: "FILE",
      image: "IMAGE", folder: "FOLDER", artifact: "AGENT PAPER (earlier session)",
    };
    for (const it of m.items) {
      let extra = "";
      if (it.kind === "folder") {
        const abs = path.join(dir, it.path);
        if (!(await fs.stat(abs).catch(() => null))) {
          extra = ` — LINK BROKEN: ${it.meta?.ref || "its target folder"} isn't there right now (renamed, moved, or unmounted)`;
        } else {
          let n = 0;
          const walk = async (d) => {
            if (n > 2000) return;
            try {
              for (const d2 of await fs.readdir(d, { withFileTypes: true })) {
                if (d2.isDirectory()) await walk(path.join(d, d2.name));
                else n++;
              }
            } catch { }
          };
          await walk(abs);
          extra = ` (~${n} files)`;
          if (it.meta?.ref) extra += ` — a LINK to ${it.meta.ref}, the real folder lives there`;
        }
      } else if (it.size != null) {
        extra = ` (${Math.max(1, Math.round(it.size / 1024))} KB)`;
      }
      if (it.meta && it.meta.speechSeconds) extra += ` [~${it.meta.speechSeconds}s of speech]`;
      lines.push(`- [${kindNames[it.kind] || it.kind}] ${it.path} — "${it.title}"${extra}${briefLine(marks.get(it.id) || [])}`);
    }
    const memoMarks = [...marks.keys()].filter((k) => String(k).startsWith("memo:"));
    if (memoMarks.length) {
      const list = memoMarks.flatMap((k) => marks.get(k) || []);
      const open = list.filter(isOpen).length;
      const answered = list.filter((x) => !isOpen(x) && awaitsAgent(x)).length;
      const said = [open ? `${open} open mark(s)` : "", answered ? `${answered} answer(s) of yours the assistant has not acknowledged` : ""].filter(Boolean).join(", ");
      lines.push(`- [MEMO MARKS] ${said} lie beside turn memos (answers the assistant asked and nobody gave, mostly). Desk API: desk.mjs marks.`);
    }
    return lines.join("\n") + offLine;
  }
}
