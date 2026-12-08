#!/usr/bin/env node
/*
 * deskwork-desk — one command-line door onto the DeskWork desk you are sitting at.
 *
 * Scope on purpose: PLACE, EDIT, READ — and WORK THE MARKS.
 *   place  a spec / note / voice note / file / image / folder reference on the desk
 *   edit   a sheet's title or body
 *   read   what is on the desk, a sheet's content, the clipboard plan, the memos
 *   marks  the margin: what the human wrote on the desk's sheets, what is still open, and the answers
 *          they wrote to your doubts that you have not acknowledged yet
 *   doubt  the pencil: record a claim you assumed, anchored to the clause you doubt
 *   resolve say what you did with a mark — worked, answered, declined with a reason, or seen
 *
 * The shelf (shelve / clear / reorder / empty-for-good), settings and the agent routes
 * belong to the human sitting across from you. This script does not offer them, and the
 * desk has no other door: nothing here can take a sheet away or seat another assistant.
 *
 * Zero dependencies: node 20+ with global fetch. Run it from the desk folder (your cwd).
 *
 *   node scripts/desk.mjs whoami
 *   node scripts/desk.mjs state
 *   node scripts/desk.mjs items --kind spec
 *   node scripts/desk.mjs read desk/specs/api-spec.md
 *   node scripts/desk.mjs spec  --title "API spec" --file output/draft.md
 *   node scripts/desk.mjs note  --body "the repo has no tests"
 *   node scripts/desk.mjs add   output/report.csv ~/Downloads/data.json
 *   node scripts/desk.mjs folder ~/code/my-app
 *   node scripts/desk.mjs edit  a1b2c3d4 --file output/revised.md
 *   node scripts/desk.mjs marks                      # what is owed: open marks + the human's answers
 *   node scripts/desk.mjs marks --answers            # only the answers waiting to be built on
 *   node scripts/desk.mjs doubt --sheet output/report.md --quote "grows 12% a month" \
 *        --body "inferred from two quarters" --resolve-with "check the source CSV"
 *   node scripts/desk.mjs resolve 3f9a1c22 --status worked --note "picked §1's wording"
 */

import { readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

const DEFAULT_BASE = "http://127.0.0.1:8787";
const TIMEOUT = Number(process.env.DESKWORK_TIMEOUT_MS || 20000);
const UPLOAD_TIMEOUT = 120000;
const UPLOAD_MAX = 24 * 1024 * 1024; // the server's own per-file cap

// ---------------------------------------------------------------- usage

const USAGE = `deskwork-desk — place, edit and read sheets on the DeskWork desk.

  desk.mjs whoami                         which desk am I, is the app listening
  desk.mjs state [--json]                 the whole desk: sheets, clipboard, memos, shelf count
  desk.mjs items [--kind K] [--stack S] [--json]
                                          the sheets on the desk, with their ids
  desk.mjs read <id|path> [--raw out.bin] a sheet's content (or its metadata, if not text)
  desk.mjs spec   [--title T] [--body TXT | --file F | --stdin]   put a spec on the desk
  desk.mjs note   [--title T] [--body TXT | --file F | --stdin] [--voice]
                                          put a note on the desk (--voice marks it a voice-note transcript)
  desk.mjs add <path...> [--as rel/path]  put files/images on the desk (extension decides which)
  desk.mjs folder <path>                  link a real folder elsewhere on the machine
  desk.mjs edit <id|path> [--title T] [--body TXT | --file F | --stdin]
                                          rewrite a sheet the human can see change
  desk.mjs marks [--open|--answers|--all] [--sheet K] [--json]
                                          the margin, by sheet (K = id, path, or "memo:<turn>").
                                          Default: what is owed — the open marks AND the human's answers to
                                          your doubts that you have not acknowledged. --answers shows only
                                          those answers; --all adds closed marks that are already settled.
  desk.mjs doubt --sheet K --quote "…" --body TXT [--resolve-with TXT]
                                          the PENCIL: your own uncertainty, anchored to a clause.
                                          five a sheet is the limit, and the memo counts them. Re-marking a
                                          clause the human already answered is refused — the answer comes
                                          back in the error instead.
  desk.mjs resolve <mark-id> --status worked|answered|declined|seen [--note WHY]
                                          what you did with a mark. answered and declined REQUIRE the
                                          note — an objection waved away without a word is the silence
                                          marks exist to end. Closing a mark the human answered is also how
                                          the desk learns you READ their answer: do it, with the note.
                                          No delete here: that one is the human's.

Long text: prefer --file over --body (no shell quoting, and the desk stores exactly your paper).
Add at most one --body source. --stdin takes a heredoc or a pipe.

Not offered here, because they belong to the human: the RED PEN (objection / query / keep /
attention — the desk refuses those kinds from the assistant, and your pen is the pencil),
shelving, clearing a stack, reordering, emptying the shelf for good, deleting a mark,
settings, and every /api/agent/* route (that is the human's
summon/stop button — calling it on your own desk ends your own turn).

Env: DESKWORK_API (server base URL), DESKWORK_API_TOKEN (the server's per-boot token),
DESKWORK_DESK (this desk's id). All three are set for you when
DeskWork seats you; the script falls back to workspaces/.server.lock and the folder name.`;

// ---------------------------------------------------------------- argument parsing

function parseArgs(argv) {
  const cmd = argv[0];
  const rest = argv.slice(1);
  const pos = [];
  const opt = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const key = a.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith("--")) opt[key] = true;
    else {
      opt[key] = next;
      i++;
    }
  }
  return { cmd, pos, opt };
}

function die(msg, code = 2) {
  process.stderr.write(`desk: ${msg}\n`);
  process.exit(code);
}

async function readStdin() {
  let body = "";
  for await (const chunk of process.stdin) body += chunk;
  return body;
}

/* Where the body text comes from. --file is the honest default for anything you wrote
   as a paper: the desk then holds your file, not a shell-mangled copy of it. */
async function bodyFrom(opt) {
  const sources = ["body", "file", "stdin"].filter((k) => opt[k] !== undefined && opt[k] !== false);
  if (sources.length > 1) die(`pick one body source, not several (${sources.join(", ")})`);
  if (!sources.length) return null;
  const k = sources[0];
  if (k === "body") {
    const v = String(opt.body);
    return v === "-" ? readStdin() : v;
  }
  if (k === "stdin") return readStdin();
  const p = expand(String(opt.file));
  try {
    return await readFile(p, "utf8");
  } catch (e) {
    die(`can't read --file ${p}: ${e.code || e.message}`);
  }
}

function expand(p) {
  const s = String(p || "");
  if (s === "~") return os.homedir();
  if (s.startsWith("~/")) return path.join(os.homedir(), s.slice(2));
  return path.isAbsolute(s) ? s : path.resolve(process.cwd(), s);
}

// ---------------------------------------------------------------- where the app is

/* Three ways to find the server, best evidence first: the env DeskWork seats you with,
   the lock file the running server wrote one level above this desk, then the default port.
   The desk id is resolved the same way, then CHECKED against /api/boot — silently acting on
   the wrong desk would mean rearranging someone else's papers. */
async function endpoint() {
  const desk = process.env.DESKWORK_DESK || path.basename(process.cwd());
  const base = await baseUrl();
  return { base, desk };
}

async function baseUrl() {
  const env = process.env.DESKWORK_API || process.env.DESKWORK_API_BASE;
  if (env) return env.replace(/\/+$/, "");
  try {
    const lock = JSON.parse(await readFile(path.resolve(process.cwd(), "..", ".server.lock"), "utf8"));
    if (lock?.port) return `http://127.0.0.1:${lock.port}`;
  } catch {
    /* no lock to read — fall through to the default port */
  }
  return DEFAULT_BASE;
}

/* The server mints a token at boot and refuses /api without it. An agent is handed the token in its
   environment; a human running this by hand gets it from the lock file beside the desks. No token and
   no lock (an older app) is not fatal — the call simply goes without the header, as it did before. */
async function apiToken() {
  if (process.env.DESKWORK_API_TOKEN) return process.env.DESKWORK_API_TOKEN;
  try {
    const lock = JSON.parse(await readFile(path.resolve(process.cwd(), "..", ".server.lock"), "utf8"));
    return lock?.token || "";
  } catch {
    return "";
  }
}

async function call({ base, desk }, method, route, body, { timeout = TIMEOUT, raw = false } = {}) {
  const url = new URL(route, base);
  if (desk && url.pathname.startsWith("/api/")) url.searchParams.set("ws", desk);
  const token = await apiToken();
  const init = { method, signal: AbortSignal.timeout(timeout), headers: {} };
  if (token) init.headers["x-deskwork-token"] = token;
  if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    const why = e.name === "TimeoutError" ? "timed out" : e.cause?.code || e.message;
    die(
      `DeskWork is not answering at ${base} (${why}).\n` +
        `       the desk app has to be running for the desk to see anything: start it with \`npm start\`, ` +
        `or tell the human the app is down rather than writing into desk/ by hand.`,
    );
  }
  if (raw) {
    if (!res.ok) die(`${method} ${url.pathname} → HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* an html error page, most likely */
  }
  if (!res.ok) {
    const detail = json?.error || text.slice(0, 300) || `HTTP ${res.status}`;
    if (res.status === 404 && /workspace not found/i.test(detail)) {
      const b = await boot({ base, desk: null }).catch(() => null);
      const known = (b?.workspaces || []).map((w) => w.id).join(", ") || "none";
      die(
        `the app has no desk called "${desk}" — it is not a desk on ${base}.\n` +
          `       desks here: ${known}\n` +
          `       run the command from inside the desk folder, or pass --ws <desk-id>.`,
      );
    }
    if (res.status === 401) {
      die(
        `the app refused this request: it needs the token the server minted at boot.\n` +
          `       when DeskWork seats you it is in DESKWORK_API_TOKEN; a shell can read it from\n` +
          `       workspaces/.server.lock (next to the desks) or export DESKWORK_API_TOKEN.`,
      );
    }
    die(`${method} ${url.pathname} → ${res.status}: ${detail}`, 1);
  }
  return json;
}

async function boot(ep) {
  return call(ep, "GET", "/api/boot");
}

/* Confirm this desk is the one the app knows, and name it. Every write below carries ?ws=,
   so this check is what stands between a wrong cwd and editing another desk's sheets. */
async function confirmDesk(ep) {
  const b = await boot(ep);
  const ws = (b.workspaces || []).find((w) => w.id === ep.desk);
  if (!ws) {
    const known = (b.workspaces || []).map((w) => w.id).join(", ") || "none";
    die(
      `the app has no desk called "${ep.desk}".\n` +
        `       desks on this server: ${known}\n` +
        `       run the command from inside the desk folder, or pass --ws <desk-id>.`,
    );
  }
  return ws;
}

function wsFlag(argv) {
  const i = argv.indexOf("--ws");
  if (i >= 0 && argv[i + 1]) {
    process.env.DESKWORK_DESK = argv[i + 1];
    argv.splice(i, 2);
  }
  return argv;
}

// ---------------------------------------------------------------- commands

async function whoami(ep) {
  const ws = await confirmDesk(ep);
  const s = await call(ep, "GET", "/api/state");
  process.stdout.write(
    [
      `desk      ${ws.id}  ("${ws.name}")`,
      `folder    ${path.resolve(process.cwd())}`,
      `server    ${ep.base}  (${(s.workspace && s.workspace.id) === ws.id ? "answering for this desk" : "answered"})`,
      `assistant ${s.agent?.state || "?"}${s.agent?.streaming ? " (working)" : ""}`,
      `sheets    ${(s.items || []).length} on the desk, ${(s.shelf || []).length} on the shelf`,
      `plan      ${s.plan?.status || "(nothing pinned)"}`,
    ].join("\n") + "\n",
  );
}

const STACK_OF = {
  note: "notes", voice: "notes", artifact: "agent", memo: "agent",
  spec: "specs", file: "files", image: "images", folder: "folders",
};

function sheetRow(it) {
  const turn = it.turn == null ? "" : ` turn:${it.turn}`;
  const src = it.source === "agent" ? " (assistant)" : "";
  return `  ${it.id}  ${it.kind.padEnd(8)} ${it.path}${src}${turn}`;
}

async function items(ep, opt) {
  const s = await call(ep, "GET", "/api/state");
  let list = s.items || [];
  if (opt.kind) list = list.filter((it) => it.kind === opt.kind);
  if (opt.stack) list = list.filter((it) => STACK_OF[it.kind] === opt.stack);
  if (opt.json) return process.stdout.write(JSON.stringify(list, null, 2) + "\n");
  if (!list.length) return process.stdout.write("(no sheets match)\n");
  const byStack = new Map();
  for (const it of list) {
    const k = STACK_OF[it.kind] || "other";
    if (!byStack.has(k)) byStack.set(k, []);
    byStack.get(k).push(it);
  }
  const out = [];
  for (const [stack, rows] of byStack) {
    out.push(`${stack}:`);
    out.push(...rows.map(sheetRow));
  }
  process.stdout.write(out.join("\n") + "\n");
}

async function state(ep, opt) {
  const s = await call(ep, "GET", "/api/state");
  if (opt.json) return process.stdout.write(JSON.stringify(s, null, 2) + "\n");
  const ws = await confirmDesk(ep);
  const out = [`desk ${ws.id} ("${ws.name}")`, `sheets ${(s.items || []).length}`, ""];
  const byStack = new Map();
  for (const it of s.items || []) {
    const k = STACK_OF[it.kind] || "other";
    byStack.set(k, [...(byStack.get(k) || []), it]);
  }
  for (const stack of ["specs", "notes", "files", "images", "folders", "agent"]) {
    const rows = byStack.get(stack);
    if (!rows?.length) continue;
    out.push(`${stack}:`);
    out.push(...rows.map(sheetRow));
    byStack.delete(stack);
  }
  for (const [stack, rows] of byStack) out.push(`${stack}:`, ...rows.map(sheetRow));
  out.push("", `clipboard: ${s.plan?.status || "(nothing pinned)"}`);
  for (const i of s.plan?.items || []) out.push(`  [${i.status}] ${i.label}`);
  const memos = (s.memos || []).slice(-3);
  if (memos.length) {
    out.push("", "memos (the last turns):");
    for (const m of memos)
      out.push(`  turn ${m.turn}: ${m.headline || "(no headline)"}${m.unread ? " — unread" : ""}${(m.sheets || []).length ? ` — ${m.sheets.length} sheet(s)` : ""}`);
  }
  out.push("", `shelf: ${(s.shelf || []).length} sheet(s) waiting (${s.agent?.state || "assistant off"})`);
  /* The margin belongs in the summary too: a sheet with an open mark on it is a sheet with work owed
     on it, and an answered doubt the assistant never acknowledged is a sentence it walked past. Both are
     visible when you look at the desk, not only when you read the paper. */
  const mc = s.markCounts || {};
  const awaiting = mc.awaiting ?? 0;
  if (mc.open || awaiting) {
    const marked = Object.entries(mc.bySheet || {}).sort((a, b) => b[1] - a[1]);
    out.push(
      `margin: ${mc.open || 0} open mark(s)${mc.orphaned ? `, ${mc.orphaned} orphaned` : ""}${awaiting ? `, ${awaiting} ANSWERED and unread by the assistant` : ""} across ${marked.length || awaiting} sheet(s) — \`desk.mjs marks\` quotes them`,
    );
    for (const [sheetId, n] of marked.slice(0, 6)) out.push(`  ${n} open on ${sheetId}`);
  }
  process.stdout.write(out.join("\n") + "\n");
}

/* A sheet addressed by path instead of id — the desk brief and your own papers speak in
   paths, the API speaks in ids. Match on the path as given, or on its tail. */
function findSheet(items, key) {
  const exact = items.find((it) => it.id === key);
  if (exact) return exact;
  const norm = String(key).replace(/^\.\//, "");
  const byPath = items.find((it) => it.path === norm);
  if (byPath) return byPath;
  const tail = items.filter((it) => it.path === norm || it.path.endsWith(`/${norm}`) || it.title === norm);
  if (tail.length === 1) return tail[0];
  if (tail.length > 1) die(`"${key}" matches several sheets: ${tail.map((t) => t.path).join(", ")} — name the full path`);
  die(`no sheet "${key}" on this desk. Run \`desk.mjs items\` to see what is here.`);
}

async function read(ep, pos, opt) {
  const key = pos[0] || die("read <id|path>");
  const s = await call(ep, "GET", "/api/state");
  const item = findSheet(s.items || [], key);
  if (opt.raw) {
    const buf = await call(ep, "GET", `/api/items/${item.id}/raw`, undefined, { raw: true, timeout: UPLOAD_TIMEOUT });
    await writeFile(expand(String(opt.raw)), buf);
    return process.stdout.write(`${item.id} ${item.path} → ${String(opt.raw)} (${buf.length} B)\n`);
  }
  const r = await call(ep, "GET", `/api/items/${item.id}/content`);
  const c = r.content || {};
  const k = c.kind;
  if (k === "text") return process.stdout.write((c.text ?? "") + "\n");
  if (k === "image") return process.stdout.write(`${item.path} is an image — pass --raw <file> to pull the bytes, or read it straight from ${item.path}\n`);
  if (k === "folder") {
    const head = `folder ${c.ref || item.path} — ${c.total} entr(ies)${c.missing ? " (LINK BROKEN: its folder is not there right now)" : ""}`;
    return process.stdout.write([head, ...(c.entries || []).map((e) => e.replace(/\u00a0\u00a0/g, "  "))].join("\n") + "\n");
  }
  return process.stdout.write(`${item.path} is not text (${k}, ${c.size ?? "?"} B) — use --raw <file>\n`);
}

async function placeText(ep, kind, pos, opt) {
  const body = await bodyFrom(opt);
  if (body === null) die(`no body: pass --body "…", --file <paper>, or --stdin`);
  if (!body.trim()) die("an empty sheet would be a blank page on the human's desk — refusing");
  const route = kind === "spec" ? "/api/items/spec" : "/api/items/note";
  const payload = { body, title: typeof opt.title === "string" ? opt.title : undefined };
  if (kind === "voice") payload.kind = "voice";
  const item = await call(ep, "POST", route, payload);
  process.stdout.write(`placed ${item.kind}: ${item.path}  (id ${item.id})\n`);
}

async function addFiles(ep, pos, opt) {
  const paths = pos.map(expand);
  if (!paths.length) die("add <path...> — name at least one file");
  if (typeof opt.as === "string" && paths.length > 1) die("--as names one sheet; add files one call at a time");
  const files = [];
  for (const p of paths) {
    let buf;
    try {
      buf = await readFile(p);
    } catch (e) {
      die(`can't read ${p}: ${e.code || e.message}`);
    }
    if (buf.length > UPLOAD_MAX) die(`${p} is ${Math.round(buf.length / 1048576)} MB — the desk takes files up to 24 MB`);
    const rel = typeof opt.as === "string" ? String(opt.as) : path.basename(p);
    const isImage = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(rel);
    files.push({ rel, mime: isImage ? mimeFor(rel) : null, data: buf.toString("base64") });
  }
  const firstImage = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(files[0].rel);
  const r = await call(ep, "POST", "/api/items/upload", { kind: firstImage ? "image" : "file", files }, { timeout: UPLOAD_TIMEOUT });
  for (const it of r.items || []) process.stdout.write(`placed ${it.kind}: ${it.path}  (id ${it.id})\n`);
}

function mimeFor(p) {
  const ext = path.extname(p).toLowerCase();
  return { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".bmp": "image/bmp", ".avif": "image/avif" }[ext] || null;
}

async function addFolder(ep, pos, opt) {
  const p = typeof opt.path === "string" ? opt.path : pos[0];
  if (!p) die("folder <path> — which folder should join the desk? (~/… and relative paths resolve from here)");
  const abs = expand(p); // the server wants an absolute path; ~ and relative paths resolve here
  const item = await call(ep, "POST", "/api/items/folder", { path: abs });
  const n = item.meta?.files;
  process.stdout.write(`linked ${item.title}: desk/folders → ${item.meta?.ref || abs}${n != null ? ` (~${n} files)` : ""}  (id ${item.id})\n`);
}

async function editSheet(ep, pos, opt) {
  const key = pos[0] || die("edit <id|path> …");
  const s = await call(ep, "GET", "/api/state");
  const item = findSheet(s.items || [], key);
  const body = await bodyFrom(opt);
  const title = typeof opt.title === "string" ? opt.title : undefined;
  if (body === null && title === undefined) die("nothing to change: pass --title and/or --body/--file/--stdin");
  if (body !== null && !["spec", "note", "voice", "artifact"].includes(item.kind))
    die(`${item.kind} sheets have no editable body (only spec, note, voice and your own papers do)`);
  const out = await call(ep, "PUT", `/api/items/${item.id}`, { title, body: body ?? undefined });
  process.stdout.write(`edited ${out.path}  (id ${out.id})\n`);
}

// ---------------------------------------------------------------- the margin (Marginalia)

/* A mark's address is a sheet id, or `memo:<turn>` for a turn memo. Resolve paths to ids here so the
   brief you read ("desk/specs/api.md") and the API's vocabulary agree, and so a typo fails loudly
   instead of writing a sentence onto the wrong paper. */
async function sheetAddress(ep, key) {
  if (!key) die("--sheet — name the sheet (an id, a path, or memo:<turn>)");
  const k = String(key);
  if (/^memo:\d+$/.test(k)) return k;
  const s = await call(ep, "GET", "/api/state");
  return findSheet(s.items || [], k).id;
}

const MARK_LABEL = {
  objection: "✗ object", query: "? ask", keep: "★ keep", attention: "☞ look here", doubt: "⌗ doubt (pencil)",
};

/* A closed mark is not automatically history. The desk marks each one it hands back with a derived
   `awaiting`: the human's answer, in their own words, that the assistant has not acknowledged by closing the
   mark itself (the rule lives in server/marks.js; this is only the fallback for an older server). Those come
   out WITH the open ones by default — an answer is the reason the human wrote in the margin, and the whole
   point of reading the margin is to be told what to build. `--answers` narrows to them, `--all` adds the rest. */
const awaitingAnswer = (m) =>
  m.awaiting ??
  (["worked", "answered", "declined", "seen", "orphaned"].includes(m.status) &&
    !!String(m.resolution?.note || "").trim() &&
    (m.resolution?.by === "human" ||
      (m.resolution?.by == null && m.author === "agent" && m.kind === "doubt" && m.status === "answered")));

// every answer the human wrote on this mark, oldest first, in their own words
function humanAnswers(m) {
  const log = (Array.isArray(m.answers) ? m.answers : []).filter((a) => a?.by === "human" && String(a.note || "").trim());
  const note = String(m.resolution?.note || "").trim();
  if (note && awaitingAnswer(m) && !log.some((a) => a.note === note)) log.push({ note });
  return log;
}

async function listMarks(ep, pos, opt) {
  const qs = opt.sheet ? `?sheet=${encodeURIComponent(await sheetAddress(ep, String(opt.sheet)))}` : "";
  const r = await call(ep, "GET", `/api/marks${qs}`);
  const all = (r.marks || []).map((m) => ({ ...m, awaiting: awaitingAnswer(m) }));
  let marks = all;
  if (opt.answers) marks = all.filter((m) => m.awaiting);
  else if (opt.open) marks = all.filter((m) => ["open", "orphaned"].includes(m.status));
  else if (!opt.all) marks = all.filter((m) => ["open", "orphaned"].includes(m.status) || m.awaiting);
  if (opt.json) return process.stdout.write(JSON.stringify(marks, null, 2) + "\n");
  if (!marks.length)
    return process.stdout.write(
      opt.answers ? "(no answered mark is waiting on you on that sheet)\n"
        : opt.sheet ? "(no open marks on that sheet)\n" : "(nothing is written in the margin of this desk)\n",
    );
  const bySheet = new Map();
  for (const m of marks) bySheet.set(m.sheetId, [...(bySheet.get(m.sheetId) || []), m]);
  const out = [];
  for (const [sheetId, rows] of bySheet) {
    out.push(`${rows[0].sheet || sheetId}  (${sheetId})`);
    for (const m of rows) {
      out.push(`  ${m.id}  ${m.status.padEnd(9)} ${(MARK_LABEL[m.kind] || m.kind).padEnd(16)} “${(m.anchor?.quote || m.anchor?.text || "").slice(0, 70)}”`);
      out.push(`         ${String(m.body).replace(/\s+/g, " ")}`);
      const answers = humanAnswers(m);
      for (const a of answers) out.push(`         ↳ the human wrote: “${String(a.note).replace(/\s+/g, " ")}”`);
      if (m.awaiting)
        out.push(`         their answer settles it: build on it, do not re-mark the clause, and close it — desk.mjs resolve ${m.id} --status worked --note "used your answer"`);
      else {
        const resNote = String(m.resolution?.note || "").trim();
        if (resNote) out.push(`         → ${m.status}: ${resNote}`);
      }
      if (m.status === "orphaned") out.push(`         the paper changed where this was marked — its words are kept; work it anyway, or tell the human it lost its place`);
    }
  }
  const awaiting = all.filter((m) => m.awaiting).length;
  const counts = r.counts || {};
  out.push("", `${counts.open ?? all.filter((m) => ["open", "orphaned"].includes(m.status)).length} open mark(s), ${awaiting} answered and not yet acknowledged, on this desk.`);
  process.stdout.write(out.join("\n") + "\n");
}


/* The pencil. Kind and author are fixed here rather than taken as flags: an assistant holding the red
   pen would be a desk that lets the worker grade the work, and the server refuses it anyway. */
async function addDoubt(ep, pos, opt) {
  const sheetId = await sheetAddress(ep, opt.sheet);
  const quote = typeof opt.quote === "string" ? String(opt.quote) : "";
  if (!quote.trim()) die("--quote — a doubt must point at the clause it doubts. No clause, no doubt: put it in the memo instead.");
  const body = await bodyFrom(opt);
  const text = (body ?? "").toString().trim();
  if (!text) die("--body — say what you doubt about it");
  const settles = typeof opt["resolve-with"] === "string" ? String(opt["resolve-with"]).trim() : "";
  if (!settles) die("--resolve-with — name what would settle it (check the schema · ask the human · run the test). An unresolvable doubt is decoration.");
  const placed = await call(ep, "POST", "/api/marks/add", {
    sheetId,
    kind: "doubt",
    author: "agent",
    body: `${text} — what would settle it: ${settles}`,
    anchor: { quote },
  });
  const mark = placed.mark || {}; // the route answers { mark: {...} }; reading the envelope as the mark printed "undefined on undefined"
  if (!mark.id) die(`the desk refused it: ${placed.error || JSON.stringify(placed).slice(0, 160)}`);
  process.stdout.write(
    mark.anchor?.confidence < 1 && mark.anchor?.how !== "orphaned"
      ? `pencil mark placed at ${Math.round((mark.anchor.confidence || 0) * 100)}% confidence: ${mark.id} on ${mark.sheet}\n`
      : mark.status === "orphaned"
        ? `pencil mark placed but UNANCHORED (${mark.id}) — the words you quoted are not in that sheet as it stands\n`
        : `pencil mark placed: ${mark.id} on ${mark.sheet}\n`,
  );
}

const WORKED = ["worked", "answered", "declined", "seen"];

async function resolveMark(ep, pos, opt) {
  const id = pos[0] || die("resolve <mark-id> --status worked|answered|declined|seen [--note WHY]");
  const status = String(opt.status || "");
  if (!WORKED.includes(status)) die(`--status must be one of ${WORKED.join(", ")}`);
  const note = typeof opt.note === "string" ? String(opt.note) : "";
  if ((status === "answered" || status === "declined") && !note.trim())
    die(`a mark that is ${status} owes a line saying so — that is the whole point of ${status === "declined" ? "declining" : "answering"} it`);
  const r = await call(ep, "POST", "/api/marks/status", { id, status, note, author: "agent" });
  process.stdout.write(`mark ${id}: ${r.mark.status}${note ? ` — ${note}` : ""}\n`);
}

// ---------------------------------------------------------------- main

const { cmd, pos, opt } = parseArgs(wsFlag(process.argv.slice(2)));
if (!cmd || ["help", "--help", "-h"].includes(cmd)) {
  process.stdout.write(USAGE + "\n");
  process.exit(0);
}
const ep = await endpoint();
try {
  switch (cmd) {
    case "whoami": await whoami(ep); break;
    case "state": await state(ep, opt); break;
    case "items": case "ls": await items(ep, opt); break;
    case "read": case "cat": await read(ep, pos, opt); break;
    case "spec": await placeText(ep, "spec", pos, opt); break;
    case "note": await placeText(ep, "note", pos, opt); break;
    case "add": case "upload": await addFiles(ep, pos, opt); break;
    case "folder": case "link": await addFolder(ep, pos, opt); break;
    case "edit": await editSheet(ep, pos, opt); break;
    case "marks": case "margin": await listMarks(ep, pos, opt); break;
    case "doubt": case "pencil": await addDoubt(ep, pos, opt); break;
    case "resolve": case "unmark": await resolveMark(ep, pos, opt); break;
    default:
      process.stderr.write(USAGE + "\n");
      die(`unknown command "${cmd}" — the desk offers: whoami, state, items, read, spec, note, add, folder, edit, marks, doubt, resolve`);
  }
} catch (e) {
  die(e.stack || e.message);
}
