// DeskWork <-> pi RPC bridge.
// One `pi --mode rpc` child per desk that has work in flight — several desks
// can be seated at the same time. Protocol: JSONL over stdin/stdout
// (docs/rpc.md). Extension UI dialogs (our ask_user tool) are relayed to the
// browser as "question" SSE events — tagged with the desk they belong to —
// and answered back to that desk's process.
import { execFile } from "node:child_process";
import path from "node:path";
import { promises as fs } from "node:fs";
import { promisify } from "node:util";
/* Seating pi, framing its stdout and putting a session file out of reach are shared with the side
   chat — see server/pi.js for why they live in one place. */
import {
  EXT, PROMPT, PI_HOME, FORGOTTEN, SKILL, BROWSER_SKILL, COMPUTER_SKILL,
  ENV_ALLOW, ensurePiHome, hasDir, piEnv, piRuntime, piStatus, seatMessage, spawnRpc, onRpcLines, killRpc, setSessionAside,
} from "./pi.js";
/* The margin's own reasoning, shared with the desk: who owes what to whom is decided in ONE place
   (server/marks.js) and read by the brief, the CLI and the memo alike. A second copy of the rule here
   would be a second answer to the same question. */
import { awaitsAgent, answerNote } from "./marks.js";

const execFileP = promisify(execFile);

const TOOLS = "read,bash,edit,write,grep,find,ls,ask_user,update_plan,review_assumptions";
/* The team tools, appended to the seated tool list ONLY when this desk has a team on (see ensure()).
   The extension registers them under the same gate (DESKWORK_TEAM=on), so the list and the registry
   always agree: a desk without a team is seated with neither the tools nor the clause. */
const TEAM_TOOLS = "team_list,team_save,team_delete,team_spawn,team_status,team_message,team_abort,team_trace";
/* The seated tool list, and the one place the team gate is decided for it. Exported so the off-state
   promise can be proven without seating anyone: a desk without a team is handed a list with no team
   tool on it, full stop. */
export function seatToolsFor(teamEnabled) {
  return teamEnabled ? `${TOOLS},${TEAM_TOOLS}` : TOOLS;
}

/* The clause the assistant reads when this turn asked to have its assumptions checked. Three things
   are spelled out because each one is a way the feature fails otherwise: the review happens ONCE for
   the turn after surveying (not per step, which turns work into an interview); a correction is an
   instruction and not a suggestion (so the assistant cannot quietly keep its own version); and an
   assumption found later is asked about on its own with the old sentences left alone (so the human
   is never re-reading what they already settled). The tool itself is gated server-side
   (`/api/assumptions/open` refuses when nobody asked), so this clause is what keeps it from being
   called speculatively on the turns where it is not wanted. */
const REVIEW_CLAUSE =
  "\n\n*Check the assumptions:* the human asked to see what you are taking for granted BEFORE you build on it. " +
  "Once you have surveyed the desk and understood the task — and before you start the work — call " +
  "`review_assumptions` with every assumption you are about to depend on: what the task actually means, " +
  "what \"done\" looks like, and every choice you had to make where the brief was silent. List them all " +
  "in that one call; do not ask one at a time. The tool holds the turn until the human has gone through " +
  "the list. Their confirmations are permission; their corrections and notes are INSTRUCTIONS that " +
  "replace your assumption — never build on the version they corrected. Do the review once per turn. " +
  "If you later find yourself depending on something that was not on the list, call `review_assumptions` " +
  "again with just the new ones (`kind: \"new\"`) — never re-ask about a sentence already reviewed. If " +
  "you genuinely assume nothing, do not call the tool at all, and say so in your memo.\n";

function base(p) {
  return String(p || "").split(/[\\/]/).filter(Boolean).pop() || String(p || "");
}
const SHOW_FILES = 12; // files named on a memo row; past that it is a count, and a click

// deliverables first, notes second, anything else last — the order a human reads in
function deliverableRank(p) {
  const s = String(p || "");
  return s.startsWith("output/") ? 0 : s.startsWith("findings/") ? 1 : 2;
}

function oneLine(s, n = 120) {
  s = String(s || "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n) + "…" : s;
}

// strip the marks a reply carries, without turning the headline into a paragraph
function plain(s, n = 140) {
  return oneLine(
    String(s || "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[*_`>#]/g, "")
      .replace(/^\s*[-•]\s*/, ""),
    n,
  );
}

// The headline is the plan's own status line if the assistant posted one; otherwise the
// first sentence of what it just said. Never a second model call — that would bill the
// human for a summary of work they already paid for.
function firstSentence(text) {
  const flat = plain(text, 400);
  if (!flat) return "";
  const cut = flat.match(/(.{6,160}?)(?:[.!?…](?=\s|$)|\s—\s)/);
  return cut ? cut[1].trim() : oneLine(flat, 120);
}

// Only assumptions the assistant actually named. An empty section is honest; an invented
// one is a lie about the work. Two shapes are recognised, and nothing else is guessed at:
//   Assumed: no spec on the desk, no browser run
//   ## Assumptions
//   - no spec on the desk
function extractAssumptions(text) {
  const lines = String(text || "").split("\n");
  const out = [];
  const inline = /^\s*>?\s*[-*]?\s*\**\s*(?:assum(?:e|ed|ption)s?)\s*\**\s*[:\u2014-]\s*(.+)\s*$/i;
  for (const l of lines) {
    const m = l.match(inline);
    if (m) out.push(plain(m[1], 120));
    if (out.length >= 4) break;
  }
  if (out.length) return out.filter(Boolean);
  for (let k = 0; k < lines.length; k++) {
    if (!/^\s{0,3}(#{1,6}\s*)?[*_]{0,2}(?:assum(?:e|ed|ption)s?)[*_]{0,2}\s*[:\-—]?\s*$/i.test(lines[k])) continue;
    for (let j = k + 1; j < lines.length && out.length < 4; j++) {
      const l = lines[j];
      if (!l.trim()) { if (out.length) break; continue; }
      if (/^\s{0,3}#{1,6}\s/.test(l)) break;
      out.push(plain(l, 120));
    }
    break;
  }
  return out.filter(Boolean);
}

function briefArgs(name, args) {
  args = args || {};
  switch (name) {
    case "read": return oneLine(args.path);
    case "grep": return `/"${oneLine(args.pattern, 60)}"` + (args.path ? ` in ${oneLine(args.path, 60)}` : "");
    case "find": return oneLine(args.pattern);
    case "ls": return oneLine(args.path || ".");
    case "bash": return oneLine(args.command, 160);
    case "write": case "edit": return oneLine(args.path);
    default: return oneLine(JSON.stringify(args), 140);
  }
}

function humanize(name, args) {
  args = args || {};
  switch (name) {
    case "read": return `reading ${base(args.path)}`;
    case "grep": return `searching the desk for “${oneLine(args.pattern, 40)}”`;
    case "find": return `looking for files like ${oneLine(args.pattern, 40)}`;
    case "ls": return `glancing at ${oneLine(args.path || "the desk")}`;
    case "bash": return `running: ${oneLine(args.command, 60)}`;
    case "write": return `writing ${base(args.path)}`;
    case "edit": return `reworking ${base(args.path)}`;
    case "ask_user": return "asking you a question";
    case "review_assumptions": return "putting its assumptions in front of you";
    case "update_plan": return "updating the clipboard";
    default: return name;
  }
}

// One desk's assistant: its own pi process, question queue, plan and trace.
// Every event it emits carries `w: wsId` so the browser can route it.
class AgentSession {
  constructor(manager, wsId) {
    this.manager = manager;
    this.store = manager.store;
    this.wsId = wsId;
    this.emit = (ev) => manager.emit({ ...ev, w: wsId });
    this.proc = null;
    this.spawnedWith = null; // effective settings this process was seated with
    this.state = "off"; // off | idle | working
    this.stderrTail = "";
    this.questions = new Map(); // pi request id -> {title,options}
    this.plan = { status: "", items: [] };
    this.planLoaded = false;
    this.pendingWrites = new Map(); // toolCallId -> args for write/edit (registered on tool end)
    this.pendingArtifacts = new Set(); // artifact registrations in flight; a memo waits for them
    // ---- the wrap-up memo: everything below is about one turn at a time ----
    this.turn = 0; // restored from disk in ensure(); a turn never gets two numbers
    this.turnStartedAt = null;
    this.lastSay = ""; // the reply this turn ended with, for the headline and assumptions
    /* The ink still wet. Delta frames reach only the tabs watching at the moment each character
       flies past; a tab that joins mid-turn (desk switched away and back, reloaded, opened fresh,
       stream resynced) has no other source for what was written before it looked. This is the
       message's not-yet-settled blocks — the moment message_end files the block in the trace,
       it leaves this list, so a snapshot never carries text the disk trace already serves. */
    this.live = []; // { k: "text"|"think", i, g, ph: "open"|"end", text } for the current message
    this.activityText = ""; // the pill's line, so a rehydrating tab knows what the desk is doing
    this.turnAsks = []; // questions asked this turn, paired with their answers
    /* Marginalia. The memo's marks column is derived at the end of the turn from the marks file and
       this turn's start time — which marks closed during it, which were owed before it and are still
       open, which doubts the pencil added. Nothing is reconstructed from what the assistant said it
       did, and a snapshot taken at the start could only ever be stale. */
    this.turnDoubtsRequested = false; // the pad clause was on for this summoning
    /* *Check the assumptions* — whether THIS turn asked the assistant to put its assumptions in front
       of the human before building. It is what the review routes gate on, so an assistant that calls
       the tool on a turn nobody asked for gets a plain "not this time" instead of a modal. */
    this.turnReviewAssumptions = false;
  }

  log(text, extra) {
    this.trace({ t: "status", ts: Date.now(), text, ...extra });
  }

  snapshot() {
    return {
      state: this.state,
      streaming: this.state === "working",
      /* The reply this turn ended with, kept until the next turn starts (startTurn clears it). The
         browser's bubble is the human's to read: a desk switch or a tab reload must bring their words
         back, not replace them with only the memo's line. */
      lastSay: this.lastSay,
      /* The half-written reply and reasoning of the turn in flight, for the same reason: a tab that
         joins mid-turn paints from here what the live deltas would have given it. */
      live: this.live.map((b) => ({ ...b })),
      activity: this.activityText,
      questions: this.openQuestions(),
      plan: this.plan,
    };
  }

  // Oldest first, and with the id attached: the ledger names the question it is waiting on, so a
  // clicked banner can land on that card rather than merely on the desk.
  openQuestions() {
    return [...this.questions.entries()].map(([id, q]) => ({ id, ...q }));
  }

  async ensure() {
    if (this.proc) return;
    const sid = await this.store.getOrCreateSessionId(this.wsId);
    const wsDir = this.store.wsDir(this.wsId);
    if (!this.planLoaded) {
      this.plan = await this.store.getPlan(this.wsId);
      this.planLoaded = true;
    }
    // turn numbers live on disk (memos + the sheets they stamped), so they keep counting up
    // across restarts and across a desk reopened a week later
    if (!this.turnRestored) {
      this.turn = await this.store.lastTurn(this.wsId);
      this.turnRestored = true;
    }
    // this desk's own override of the model, or the global default; and this desk's identity, so
    // the desk skill can only ever reach the desk the human is looking at
    const settings = await this.store.effectiveSettings(this.wsId);
    // whether this human is letting an assistant drive their real windows at all — the machine's
    // switch (Settings ▸ Computer Use), read once per spawn, deciding the skill, the guard's env and
    // (in server/computer.js) whether the driver may be installed or started for this desk
    const computerUse = settings.computerUse === true;
    /* The team toggle IS the opt-in: a desk has teams only when it is enabled AND a team is chosen.
       This one boolean decides the env, the tool list and the prompt clause — the whole of §3 of the
       spec — so it is computed here, once per spawn, and recorded in spawnedWith so a toggle change
       reads as stale settings and re-seats the desk. */
    /* "On" means the feature exists for this desk — it does NOT require a team to exist yet. A desk
       can be switched on with an empty library: that is the bootstrap the interview needs, so Waka is
       seated with the team tools and can define the first team by conversation (team_save assigns it).
       The assigned team id is recorded but deliberately not part of this gate, and not part of
       staleSettings below — the tools read the assignment live from the API, so switching which team
       is at the desk must not re-seat (and so interrupt) an assistant mid-conversation. */
    const teamOn = settings.team?.enabled === true;
    this.spawnedWith = { model: settings.model, thinking: settings.thinking, computerUse, team: teamOn, teamId: settings.team?.id || null }; // what a settings change has to beat
    /* Before seating: is there an assistant runtime, and is it one this app speaks to? A missing or
       too-new pi is a plain fact with one action behind it, not an ENOENT trace. */
    const pi = await piStatus();
    if (!pi.ready) {
      this.state = "off";
      this.emit({ t: "agent", state: "off" });
      this.emit({ t: "toast", kind: "error", text: `the assistant could not take a seat — ${seatMessage(pi)}`, code: pi.reason || "assistant_missing" });
      return;
    }
    const env = await piEnv({ apiBase: this.manager.apiBase, apiToken: this.manager.apiToken, desk: this.wsId, computerUse });
    env.DESKWORK_TEAM = teamOn ? "on" : "off"; // the extension reads this to register the tools and the clause
    const args = [
      "--mode", "rpc",
      "--session-id", sid,
      "--name", "deskwork",
      "--no-extensions",
      "-e", EXT,
      "-nc",
      "-na",
      "--tools", seatToolsFor(teamOn),
      ...(await hasDir(SKILL) ? ["--skill", SKILL] : []),
      ...(await hasDir(BROWSER_SKILL) ? ["--skill", BROWSER_SKILL] : []),
      ...(computerUse && (await hasDir(COMPUTER_SKILL)) ? ["--skill", COMPUTER_SKILL] : []), // not seated while the switch is off: an assistant that was not given the capability is not told about it
      "--append-system-prompt", PROMPT,
      ...(settings.model ? ["--model", String(settings.model)] : []),
      ...(settings.thinking ? ["--thinking", String(settings.thinking)] : []),
    ];
    const proc = spawnRpc({ args, cwd: wsDir, env });
    this.proc = proc;
    this.state = "idle";
    this.stderrTail = "";
    /* spawnRpc's net keeps the server alive when pi cannot be started at all; this is the
       desk-facing version of the same fact — a toast in the UI beats a silent dead chair. */
    proc.on("error", (err) => {
      if (this.proc !== proc) return; // replaced meanwhile — the new seat owns the news
      this.proc = null;
      this.state = "off";
      this.emit({ t: "agent", state: "off" });
      const hint = String(err.message).includes("ENOENT") ? " — is the pi CLI installed and on this app's PATH?" : "";
      this.emit({ t: "toast", kind: "error", text: `the assistant could not take a seat: ${err.message}${hint}` });
      this.trace({ t: "status", ts: Date.now(), text: `seating failed: ${err.message}` });
    });
    proc.stderr.on("data", (c) => {
      this.stderrTail = (this.stderrTail + c.toString("utf8")).slice(-6000);
    });
    onRpcLines(proc, (ev) => this.handle(ev));
    proc.on("exit", (code, sig) => {
      if (this.proc !== proc) return; // intentionally killed/replaced — stay silent
      const wasWorking = this.state === "working";
      this.proc = null;
      this.state = "off";
      this.questions.clear();
      this.emit({ t: "agent", state: "off" });
      this.emit({ t: "toast", kind: wasWorking ? "error" : "info", text: `the assistant stepped away${wasWorking ? ` (pi exited ${code ?? sig})` : ""}` });
      /* Mid-task and unannounced is the one thing the human must not miss — an error need outranks an
         unanswered question in the ledger, and stays there until the next turn or a dismiss. A quiet
         exit (idle, or sent away on purpose) is no news: close any error still open. */
      this.manager.touchAttention(
        this.wsId,
        [],
        wasWorking ? { need: "error", headline: `the assistant stepped away mid-task (pi exited ${code ?? sig})` } : false,
      );
      /* A review cannot outlive the process that opened it: nothing is holding the turn, and a modal
         over a dead turn is the worst kind of stale. */
      this.store
        .expireAssumptions(this.wsId, "the assistant's process exited")
        .then((gone) => { for (const r of gone || []) this.emit({ t: "assumptions", review: r }); })
        .catch(() => {});
      if (this.stderrTail) console.error("[pi stderr]", this.stderrTail.slice(-2000));
    });
    this.send({ type: "get_state" }, true);
    this.log(`the assistant took a seat at the desk${settings.model ? ` (model ${settings.model}${settings.from.model === "global" ? ", the global default" : ""})` : ""}${settings.thinking ? `, thinking ${settings.thinking}${settings.from.thinking === "global" ? " (global)" : ""}` : ""}`);
    console.log(`[deskwork] seated ${proc.pid} at ${this.wsId}${settings.model ? ` model=${settings.model}` : ""}${settings.thinking ? ` thinking=${settings.thinking}` : ""}`);
  }

  send(cmd, quiet) {
    if (!this.proc) return false;
    this.proc.stdin.write(JSON.stringify(cmd) + "\n");
    if (!quiet) { /* responses arrive as events */ }
    return true;
  }

  async summon(instructions, { markDoubts, reviewAssumptions } = {}) {
    await this.ensure();
    const brief = await this.store.brief(this.wsId);
    const body = (instructions || "").trim();
    /* The two opt-ins the pad carries are read once, from the same place: this summoning's tick if it
       has one, otherwise the desk's setting over the global default (store.effectiveSettings). */
    const settings = await this.store.effectiveSettings(this.wsId);
    /* *Mark your doubts* — opt-in per the desk's setting, overridable per summoning from the pad.
       It is spelled to the assistant as a rule about the paper, not a request for a confession: a
       doubt that cannot point at the clause it doubts is a note, and belongs in the memo. */
    const want = markDoubts === true || (markDoubts == null && settings.markDoubts === true);
    this.turnDoubtsRequested = !!want;
    const review = reviewAssumptions === true || (reviewAssumptions == null && settings.reviewAssumptions === true);
    this.turnReviewAssumptions = !!review;
    const pencil = want
      ? "\n\n*Mark your doubts:* as you write a paper, put a pencil mark in its margin for every claim in it that you assumed, guessed or could not check — via `desk.mjs doubt`. A doubt must quote the clause it doubts and name what would settle it; if you cannot point at the clause, it is not a doubt, it is a note, and it belongs in your memo instead. Five a paper is the limit; beyond that you are hedging, not flagging. Writing no marks at all is a legitimate answer, and the memo will report that you wrote none.\n" +
        "\nA doubt is a QUESTION you left on the paper, and the human may have answered the ones from an earlier turn. Those answers are instructions, not decoration: the brief names the sheets whose margin carries one, `desk.mjs marks` quotes it, and where the human has answered, their answer REPLACES your guess — do not re-mark that clause (the desk refuses it and hands you the answer) and close the mark with `desk.mjs resolve <id> --status worked --note \"used your answer\"` so the desk can say you read it. An answer you never acknowledged is counted on the memo against you.\n"
      : "";
    const text =
      `The human has just pressed the summon button and taken a seat across from you.\n\n` +
      `## The desk — context the human arranged for you\n${brief}\n\n` +
      `## Their instructions\n${body || "(none typed — survey the desk, infer what the papers are for, and use ask_user if the goal is genuinely unclear.)"}` +
      (review ? REVIEW_CLAUSE : "") +
      pencil;
    this.trace({ t: "you", ts: Date.now(), text: body || "(summoned with no extra instructions)" });
    this.emit({ t: "you", text: body || "(summoned)" });
    this.send({ type: "prompt", message: text });
  }

  async message(text) {
    await this.ensure();
    const streaming = this.state === "working";
    this.trace({ t: streaming ? "steer" : "you", ts: Date.now(), text });
    this.emit({ t: streaming ? "steer" : "you", text });
    this.send(streaming ? { type: "steer", message: text } : { type: "prompt", message: text });
  }

  /* Deliver a subagent's report — the "wake Waka" half of the team feature. Steer if Waka is mid-turn
     (the news joins the running turn, no new cost), prompt if seated-idle (the news starts a turn),
     and seat first if off (the news is worth a seat). Returns false only when Waka could not be seated
     at all — the caller then puts the news in the attention ledger instead of dropping it. */
  async wake(text) {
    if (!this.proc) await this.ensure();
    if (!this.proc) return false;
    const streaming = this.state === "working";
    this.trace({ t: streaming ? "steer" : "you", ts: Date.now(), text, teamWake: true });
    this.emit({ t: streaming ? "steer" : "you", text });
    this.send(streaming ? { type: "steer", message: text } : { type: "prompt", message: text });
    return true;
  }

  answer({ id, value, cancelled }) {
    const q = this.questions.get(id);
    this.questions.delete(id);
    if (!q) return false;
    const resp = cancelled ? { type: "extension_ui_response", id, cancelled: true } : { type: "extension_ui_response", id, value: String(value ?? "") };
    this.send(resp);
    this.emit({ t: "question-answered", id, value: cancelled ? "(dismissed)" : String(value ?? "") });
    const said = cancelled ? "(dismissed)" : String(value ?? "");
    const asked = this.turnAsks.find((a) => a.answered === null && a.asked === q.title);
    if (asked) asked.answered = said;
    else this.turnAsks.push({ asked: q.title, answered: said });
    this.trace({ t: "answer", ts: Date.now(), question: q.title, text: said });
    // the question is off the ledger; whatever else this desk still waits on becomes the need
    this.manager.touchAttention(this.wsId, this.openQuestions());
    return true;
  }

  abort() {
    if (this.proc) this.send({ type: "abort" });
    /* Stepping back ends the turn, and a review is only real while a turn is waiting on it — so it
       is expired here rather than left standing. The extension's poll reads "expired" at once and
       hands the assistant the one instruction that fits: stop where you are. */
    this.store
      .expireAssumptions(this.wsId, "the human stepped the turn back")
      .then((gone) => {
        if (!gone?.length) return;
        /* The modal is the only place this review exists for the human, and an expired review that
           nothing announces is a card that outlives the turn it was holding — so every tab watching
           this desk is told, and closes it. */
        for (const r of gone) this.emit({ t: "assumptions", review: r });
        this.manager.noteAssumptions(this.wsId);
      })
      .catch(() => {});
  }

  /* Prune tool call results from the assistant's context, keeping only the most recent N (7).
     The gentle cousin of clearTraces: the conversation survives, the bulky tool outputs do not.
     The work belongs to the seated extension (server/deskwork.ts, /prune-tool-results) because only
     pi itself may append to its session — the literal command line runs as an extension command,
     which is handled immediately and never reaches the model. Seating the assistant first is the
     same move a summon makes: an off-duty process is seated, pruning speaks to whoever is at the
     desk. Mid-turn is refused — pruning under a running turn would pull results out from under it. */
  async pruneToolCalls(keep = 7) {
    if (this.state === "working") {
      this.emit({ t: "toast", kind: "warning", text: "the assistant is mid-turn — wait for it to step back, then prune" });
      return { ok: false, working: true };
    }
    await this.ensure();
    this.send({ type: "prompt", message: `/prune-tool-results ${keep}` });
    this.trace({ t: "status", ts: Date.now(), text: `pruning tool call results from context (keeping the ${keep} most recent)` });
    return { ok: true, keep };
  }

  kill() {
    const p = this.proc;
    if (!p) return;
    this.proc = null; // prevent exit handler noise
    killRpc(p);
    this.state = "off";
    this.questions.clear();
  }

  // Step away, and wait until the process has really gone: pi holds the session file open, and
  // setting it aside while pi is still writing invites a second copy of the memory.
  async dismiss() {
    const p = this.proc;
    if (!p) return;
    this.kill();
    if (p.exitCode !== null || p.signalCode !== null) return;
    await new Promise((res) => {
      const t = setTimeout(res, 4000); // never leave the request hanging on a process that won't die
      p.once("exit", () => { clearTimeout(t); res(); });
    });
  }

  // ---------- event translation ----------

  trace(entry) {
    entry.turn = entry.turn ?? this.turn; // which turn did this happen in
    this.store.appendTrace(this.wsId, entry).catch(() => {});
  }

  /* A paper is a file the human can read at the desk. A dependency tree or the VCS's own
     plumbing is not a paper by any reading: an `npm install` or a `git init` under output/ once
     swept three thousand of them onto one desk as sheets, and both the desk and the window
     drawing it drowned. Both doors that mint sheets refuse them here. */
  static isJunkSegment(name) {
    return name === "node_modules" || name === ".git";
  }

  artifactPath(p) {
    if (!p || typeof p !== "string") return null;
    const wsDir = this.store.wsDir(this.wsId);
    let rel = p;
    if (path.isAbsolute(p)) {
      rel = path.relative(wsDir, p).split(path.sep).join("/");
      if (rel.startsWith("..")) return null;
    }
    rel = rel.replace(/^\.\//, "");
    if (rel.split("/").some((seg) => AgentSession.isJunkSegment(seg))) return null;
    return rel.startsWith("findings/") || rel.startsWith("output/") ? rel : null;
  }

  async handleArtifact(name, args, isError) {
    // A fresh sheet from the assistant: register it on the desk when it writes
    // under findings/ or output/.
    const rel = this.artifactPath(args.path);
    if (!rel) return;
    const m = await this.store.manifest(this.wsId);
    let item = m.items.find((it) => it.kind === "artifact" && it.path === rel);
    const title = base(rel);
    const size = name === "write" && typeof args.content === "string" ? Buffer.byteLength(args.content) : null;
    if (!item) {
      if (isError || name === "edit") return; // an errored edit shouldn't mint a sheet
      item = await this.store.addItem(this.wsId, { kind: "artifact", title, relPath: rel, size, source: "agent", meta: { fresh: true }, turn: this.turn });
      this.emit({ t: "artifact", phase: "add", item });
      this.trace({ t: "artifact", ts: Date.now(), path: rel, title });
    } else if (size != null) {
      item = await this.store.updateItem(this.wsId, item.id, { meta: { fresh: true, size } });
      this.emit({ t: "artifact", phase: "update", item });
    } else if (name === "edit") {
      this.emit({ t: "artifact", phase: "update", item });
    }
  }

  /* The write/edit tools report their own papers; a bash redirect, a screenshot, or a whole
     probe folder built under findings//output/ never passes handleArtifact, so it never becomes
     a sheet — invisible to the desk and unreachable from the shelf, forever. At turn end,
     whatever is still unregistered in those two folders becomes the sheet it would have been. */
  async registerUntrackedPapers() {
    const dir = this.store.wsDir(this.wsId);
    const known = new Set(
      (await this.store.manifest(this.wsId)).items.filter((it) => it.kind === "artifact").map((it) => it.path),
    );
    let n = 0;
    const walk = async (rel, depth) => {
      if (depth > 10 || n > 300) return;
      let dh;
      try { dh = await fs.opendir(path.join(dir, rel)); } catch { return; }
      for await (const d of dh) {
        const r = `${rel}/${d.name}`;
        if (d.isSymbolicLink()) continue; // a link under the paper folders is not a paper
        if (d.isDirectory()) {
          // never even walk into a dependency tree or a .git — these are not papers waiting to
          // be found, and walking them is how the sweep once cost more than the turn it closed
          if (AgentSession.isJunkSegment(d.name)) continue;
          await walk(r, depth + 1);
          continue;
        }
        if (known.has(r)) continue;
        known.add(r);
        n++;
        let st;
        try { st = await fs.stat(path.join(dir, r)); } catch { continue; }
        const item = await this.store.addItem(this.wsId, {
          kind: "artifact", title: base(r), relPath: r, size: st.size, source: "agent", meta: { fresh: true }, turn: this.turn,
        });
        this.emit({ t: "artifact", phase: "add", item });
        this.trace({ t: "artifact", ts: Date.now(), path: r, title: base(r) });
      }
    };
    for (const sub of ["findings", "output"]) await walk(sub, 0);
    return n;
  }

  // ---- the wrap-up memo -------------------------------
  // One memo per turn. Where measurement is possible it is measured (the human's own files,
  // read from disk); where it is not, only what the assistant itself said is repeated. A
  // second model call to write a prettier headline would bill the human for work they have
  // already paid for, so the headline is the plan's own status line or the first sentence.

  startTurn() {
    this.turn += 1;
    this.turnStartedAt = Date.now();
    this.lastSay = "";
    this.turnAsks = [];
    this.turnStatus = "";
    this.store.saveTurnCounter(this.wsId, this.turn).catch(() => {});
    this.trace({ t: "turn", ts: this.turnStartedAt, turn: this.turn, text: `turn ${this.turn} started` });
    // the human is talking to this desk again: "the assistant stepped away" stops being the news
    this.manager.touchAttention(this.wsId, this.openQuestions(), false);
  }

  /* A turn begins by wiping the clipboard. Last turn's plan is history — the assistant is about
     to pin a new one, and a board still wearing the old task is the desk lying about what it is
     doing. This is the fact (plan.json rewritten, every tab watching the desk told), not the
     animation; app.js draws the eraser when it sees the turn start. */
  clearClipboard() {
    const had = (this.plan?.items || []).length || this.plan?.status;
    this.plan = { status: "", items: [] };
    this.planLoaded = true;
    if (!had) return;
    this.store.savePlan(this.wsId, this.plan).catch(() => {});
    this.emit({ t: "plan", plan: this.plan });
    this.trace({ t: "status", ts: Date.now(), text: "wiped the clipboard — new turn, clean board" });
  }

  async finishTurn() {
    const started = this.turnStartedAt || Date.now();
    // a write that finished a heartbeat before the settle still belongs to this turn
    if (this.pendingArtifacts.size) await Promise.allSettled([...this.pendingArtifacts]);
    // the papers that arrived without a write/edit to announce them become sheets now,
    // so this turn's memo counts them and the desk can see them at all
    await this.registerUntrackedPapers().catch((e) => console.error("[deskwork] paper sweep failed:", e.message));
    const m = await this.store.manifest(this.wsId);
    const sheets = m.items
      .filter((it) => it.turn === this.turn && it.kind === "artifact")
      .map((it) => ({ id: it.id, path: it.path, title: it.title, size: it.size }))
      .sort((a, b) => deliverableRank(a.path) - deliverableRank(b.path) || a.path.localeCompare(b.path));

    const touched = await this.store.touchedFiles(this.wsId, started);
    await this.store.saveTouched(this.wsId, touched);
    /* Marginalia. The papers moved during this turn, so every mark on them is re-read against the new
       text BEFORE anything is reported about them: a `keep` whose clause was dropped is found by
       re-anchoring it, not by asking the assistant whether it kept it. */
    const anchoring = await this.store.reanchorMarks(this.wsId).catch((e) => {
      console.error("[deskwork] re-anchor failed:", e.message);
      return { moved: [], kept: [], sheets: 0 };
    });
    const marks = await this.marksAccounting(started, anchoring);
    const files = touched.folders
      .filter((f) => (f.changedCount || 0) > 0)
      .map((f) => ({ ...f, changed: (f.changed || []).slice(0, SHOW_FILES) }));

    /* If the turn is ending with a review still open, nobody is waiting on it any more — not the
       assistant (its turn is over) and not the human (there is no turn to hold). Expire it before the
       memo reads the record, so the review cannot outlive the turn that opened it. */
    const stale = await this.store.expireAssumptions(this.wsId, "the turn ended while it was open").catch(() => []);
    for (const r of stale || []) this.emit({ t: "assumptions", review: r });
    const plan = this.plan || { status: "", items: [] };
    /* The assumption review, counted from the desk's own record and only when this turn actually had
       one: rounds asked, sentences settled, and how many of them the human corrected. A turn that
       never asked has no column here rather than a zero pretending to be an answer. */
    const review = await this.store.reviewSummaryForTurn(this.wsId, this.turn).catch(() => null);
    const memo = {
      turn: this.turn,
      startedAt: started,
      endedAt: Date.now(),
      headline: this.turnStatus || firstSentence(this.lastSay) || "the turn ended",
      sheets,
      files,
      assumptions: extractAssumptions(this.lastSay),
      review,
      questions: this.turnAsks.slice(0, 4),
      openItems: (plan.items || [])
        .filter((i) => i.status !== "done")
        .map((i) => oneLine(i.label, 120))
        .slice(0, 6),
      marks,
      unread: true,
    };
    await this.store.addMemo(this.wsId, memo);
    this.emit({ t: "memo", phase: "add", memo });
    // the hand-over note nobody has read is now what this desk is waiting on (and any older
    // "stepped away" news is behind us — a turn that settled is not an error)
    await this.manager.touchAttention(this.wsId, this.openQuestions(), false);
    /* The desk's facts about a human's repo changed on disk during this turn — so say so, once, and
       let every tab re-ask. This is the only invalidation the git count has: no polling, no
       fs.watch on a network mount, and it matches the stance the app already takes, that the end of
       a turn is when the desk's facts move. */
    this.emit({ t: "git", w: this.wsId, at: Date.now() });
    // the margin, the card badges and the tray all read the marks file: say once that it moved
    if (marks?.open || marks?.worked || marks?.moved || marks?.answersRead) this.emit({ t: "marks", w: this.wsId, at: Date.now() });
    this.trace({ t: "memo", ts: memo.endedAt, text: `memo ${memo.turn}: ${memo.headline}` });
    return memo;
  }

  /* What the desk can PROVE about this turn's review, counted from .desk/marks.json and this turn's
     start time. `left` is the honest column: marks the human wrote before this turn and that are
     still open when it ends. `declined` is the one closing that costs the assistant a sentence.
     Everything here is measured — a claim in prose would be the thing Marginalia replaced. */
  async marksAccounting(since, anchoring = { moved: [], kept: [] }) {
    let all = [];
    try {
      all = await this.store.getMarks(this.wsId, { shelved: true });
    } catch {
      return null; // no marks at all is not a column on the memo
    }
    const live = all.filter((m) => !m.shelvedAt);
    if (!live.length && !this.turnDoubtsRequested) return null;
    const closed = (s) => ["worked", "answered", "declined", "seen"].includes(s);
    /* `worked` is the assistant's own record of what IT did with the margin, so a mark the human settled
       themselves during the turn is not credited to it. Rows with no recorded author (older desks) still
       count — the desk will not accuse an assistant of a closing it cannot prove was somebody else's. */
    const done = live.filter((m) => closed(m.status) && (m.workedAt || 0) >= since && m.resolution?.by !== "human");
    const left = live.filter((m) => !closed(m.status) && (m.createdAt || 0) < since);
    const out = {
      open: live.filter((m) => !closed(m.status)).length,
      worked: done.length,
      answered: done.filter((m) => m.status === "answered").length,
      declined: done.filter((m) => m.status === "declined").length,
      left: left.length,
      orphaned: live.filter((m) => m.status === "orphaned").length,
      added: live.filter((m) => m.author === "human" && (m.createdAt || 0) >= since).length,
      leftMarks: left.slice(0, 4).map((m) => `${m.sheet}: ${oneLine(m.body, 60)}`),
      doubtsRequested: !!this.turnDoubtsRequested,
      doubtsMarked: live.filter((m) => m.author === "agent" && (m.createdAt || 0) >= since).length,
      /* The column that was missing, and the reason answers went unread with impunity: a mark the human
         settled is CLOSED, so it counted as neither `worked` (the assistant did not close it) nor `left`
         (it was not open). An assistant could ignore every answer in the margin and end the turn with a
         clean sheet. These two are measured from the same file: answers it acknowledged by closing the mark
         itself, and answers it did not. */
      answersRead: live.filter(
        (m) => m.resolution?.by === "agent" && (m.workedAt || 0) >= since && (m.answers || []).some((a) => a?.by === "human"),
      ).length,
      answersAwaiting: live.filter(awaitsAgent).length,
      answersAwaitingLines: live.filter(awaitsAgent).slice(0, 3).map((m) => `${m.sheet}: ${oneLine(answerNote(m), 90)}`),
      moved: anchoring.moved.length,
      orphanedThisTurn: anchoring.moved.filter((m) => m.how === "orphaned").length,
      kept: anchoring.kept.slice(0, 8),
    };
    // an empty everything is not a column; the pad clause is the one exception, because "requested —
    // none marked" is news precisely when nothing else is
    if (!out.open && !out.worked && !out.added && !out.moved && !out.doubtsRequested && !out.answersAwaiting && !out.answersRead) return null;
    return out;
  }

  /* ---- the wet ink: the live copy every snapshot serves to a tab that joined mid-turn ----
     Head-capped at LIVE_INK_CAP per block: the browser paints at most that much of a live row
     anyway (LIVE_CAP in app.js), so a longer block's tail is not missing from anything the human
     can see — and a runaway block cannot bloat every state fetch. */
  static LIVE_INK_CAP = 20000;
  liveOpen(k, i) {
    if (this.live.some((b) => b.k === k && b.i === i)) return;
    this.live.push({ k, i, g: this.msgGen, ph: "open", text: "" });
    if (this.live.length > 12) this.live.shift();
  }
  liveInk(k, i, delta) {
    let b = this.live.find((x) => x.k === k && x.i === i);
    if (!b) { this.liveOpen(k, i); b = this.live.find((x) => x.k === k && x.i === i); }
    if (b.text.length < AgentSession.LIVE_INK_CAP) b.text += delta.slice(0, AgentSession.LIVE_INK_CAP - b.text.length);
  }
  liveEnd(k, i, finalText) {
    const b = this.live.find((x) => x.k === k && x.i === i);
    if (!b) return;
    b.ph = "end";
    if (finalText) b.text = finalText.slice(0, AgentSession.LIVE_INK_CAP);
  }

  handle(ev) {
    switch (ev.type) {
      case "session":
        return;
      case "agent_start": {
        const freshTurn = this.state !== "working"; // a steer mid-task is not a new turn
        if (freshTurn) this.startTurn();
        this.state = "working";
        this.live = []; // a fresh turn writes on blank paper
        this.activityText = "settling in at the desk…";
        this.emit({ t: "agent", state: "working" });
        this.emit({ t: "activity", text: this.activityText });
        // the agent event first, the empty clipboard right after: a tab wipes its board on the
        // first and the second only confirms it, so the erase is seen instead of a bare repaint
        if (freshTurn) this.clearClipboard();
        return;
      }
      case "turn_start":
        return;
      case "message_start":
        // pi restarts its contentIndex with every message of a turn, so the tab needs to be told
        // a new message began to keep two blocks in the same slot apart
        this.msgGen = (this.msgGen || 0) + 1;
        this.live = []; // the previous message's blocks settled into the trace with its message_end
        return;
      case "message_update": {
        /* The ink itself, as it is written. A tab renders the assistant's writing from these —
           the reasoning exactly as much as the answer — so a long think is watched rather than
           waited for. open/end are relayed too: a block needs a beginning for its row to appear
           and an end for the caret to leave it. `e` on an end event is that block's own final
           text (rpc.md); message_end below stays the authoritative copy of the whole message.
           Nothing here is written to the trace file: a token is not an event worth a line on
           disk, the finished block is, and that is what message_end traces. */
        const ae = ev.assistantMessageEvent || {};
        const i = typeof ae.contentIndex === "number" ? ae.contentIndex : 0;
        const done = typeof ae.content === "string" ? ae.content.slice(0, 12000) : "";
        if (ae.type === "text_delta" && ae.delta) {
          this.liveInk("text", i, ae.delta);
          this.emit({ t: "delta", k: "text", d: ae.delta, i, g: this.msgGen });
        } else if (ae.type === "thinking_delta" && ae.delta) {
          this.liveInk("think", i, ae.delta);
          this.emit({ t: "delta", k: "think", d: ae.delta, i, g: this.msgGen });
        } else if (ae.type === "text_start") {
          this.liveOpen("text", i);
          this.emit({ t: "delta", k: "text", ph: "open", i, g: this.msgGen });
        } else if (ae.type === "thinking_start") {
          this.liveOpen("think", i);
          this.emit({ t: "delta", k: "think", ph: "open", i, g: this.msgGen });
        } else if (ae.type === "text_end") {
          this.liveEnd("text", i, done);
          this.emit({ t: "delta", k: "text", ph: "end", i, g: this.msgGen, e: done });
        } else if (ae.type === "thinking_end") {
          this.liveEnd("think", i, done);
          this.emit({ t: "delta", k: "think", ph: "end", i, g: this.msgGen, e: done });
        }
        return;
      }
      case "message_end": {
        const msg = ev.message;
        this.live = []; // everything streamed now sits in the trace below; the wet ink is dry
        if (!msg || msg.role !== "assistant") return;
        const text = (msg.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
        const thinking = (msg.content || []).filter((c) => c.type === "thinking").map((c) => c.thinking).join("\n").trim();
        if (thinking) {
          this.trace({ t: "think", ts: msg.timestamp || Date.now(), text: thinking.slice(0, 12000) });
          this.emit({ t: "think", text: thinking.slice(0, 6000) });
        }
        if (text) {
          this.lastSay = text; // the memo's headline falls back to this
          this.trace({ t: "say", ts: msg.timestamp || Date.now(), text });
          this.emit({ t: "sayEnd", text });
        }
        if (msg.stopReason === "error") {
          const err = oneLine(msg.errorMessage || text || "assistant error", 300);
          this.emit({ t: "toast", kind: "error", text: err });
          this.trace({ t: "status", ts: Date.now(), text: `error: ${err}` });
        }
        return;
      }
      case "tool_execution_start": {
        const { toolName, toolCallId, args } = ev;
        if (toolName === "update_plan") {
          this.plan = { status: oneLine(args.status || "", 160) || this.plan.status, items: Array.isArray(args.items) ? args.items : [] };
          if (args.status) this.turnStatus = oneLine(args.status, 140); // the memo headline, if the assistant posted one
          this.store.savePlan(this.wsId, this.plan).catch(() => {});
          this.emit({ t: "plan", plan: this.plan });
          this.trace({ t: "plan", ts: Date.now(), status: this.plan.status, items: this.plan.items });
          return;
        }
        if (toolName === "ask_user") return; // question event covers this
        /* The assumption review is the other tool that stops the turn to talk to the human: the modal
           is the record, and the trace gets one plain line so the activity drawer is not silent for
           however long the human takes. */
        if (toolName === "review_assumptions") {
          const n = Array.isArray(args?.items) ? args.items.length : 0;
          this.activityText = `waiting for you to check ${n} assumption${n === 1 ? "" : "s"}`;
          this.emit({ t: "activity", text: this.activityText });
          this.trace({ t: "status", ts: Date.now(), text: `assumption review: ${n} assumption${n === 1 ? "" : "s"} put in front of the human` });
          return;
        }
        this.emit({ t: "tool", phase: "start", id: toolCallId, name: toolName, args: briefArgs(toolName, args) });
        this.activityText = humanize(toolName, args);
        this.emit({ t: "activity", text: this.activityText });
        this.trace({ t: "tool", phase: "start", ts: Date.now(), id: toolCallId, name: toolName, args: briefArgs(toolName, args), raw: args });
        if (toolName === "write" || toolName === "edit") this.pendingWrites.set(toolCallId, args || {});
        return;
      }
      case "tool_execution_end": {
        const texts = (ev.result?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
        const preview = oneLine(texts, 400);
        this.emit({ t: "tool", phase: "end", id: ev.toolCallId, name: ev.toolName, isError: !!ev.isError, preview });
        this.trace({ t: "tool", phase: "end", ts: Date.now(), id: ev.toolCallId, name: ev.toolName, isError: !!ev.isError, preview });
        if (ev.toolName === "write" || ev.toolName === "edit") {
          const a = this.pendingWrites.get(ev.toolCallId) || ev.args || {};
          this.pendingWrites.delete(ev.toolCallId);
          // finishTurn waits on these: a sheet still being registered must not miss its memo
          const p = this.handleArtifact(ev.toolName, a, !!ev.isError)
            .catch((e) => console.error("[deskwork] artifact failed:", e.message))
            .finally(() => this.pendingArtifacts.delete(p));
          this.pendingArtifacts.add(p);
        }
        return;
      }
      case "tool_execution_update":
        return;
      case "extension_ui_request": {
        const method = ev.method;
        if (method === "select" || method === "input" || method === "confirm") {
          const options = method === "confirm" ? ["Yes", "No"] : Array.isArray(ev.options) ? ev.options : [];
          const title = ev.title || ev.message || "The assistant has a question";
          this.questions.set(ev.id, { title, options });
          this.turnAsks.push({ asked: oneLine(title, 160), answered: null });
          this.emit({ t: "question", id: ev.id, title, options });
          this.trace({ t: "ask", ts: Date.now(), title, options });
          this.activityText = "waiting for your answer";
          this.emit({ t: "activity", text: this.activityText });
          // the ledger is what reaches a human who is not looking at this desk right now
          this.manager.touchAttention(this.wsId, this.openQuestions());
        } else if (method === "notify") {
          this.emit({ t: "toast", kind: ev.notifyType || "info", text: ev.message || "" });
        }
        return;
      }
      case "queue_update":
        return;
      case "compaction_start":
        this.emit({ t: "toast", kind: "info", text: "the assistant is archiving older notes (compaction)" });
        return;
      case "auto_retry_start":
        this.emit({ t: "toast", kind: "warning", text: `provider hiccup — retrying (${ev.attempt}/${ev.maxAttempts})` });
        return;
      case "auto_retry_end":
        if (!ev.success) this.emit({ t: "toast", kind: "error", text: `retry failed: ${oneLine(ev.finalError, 200)}` });
        return;
      case "agent_end":
        return;
      case "agent_settled": {
        const was = this.state;
        this.state = "idle";
        this.live = []; // the turn is over: nothing is being written anymore
        this.activityText = "stepped back from the desk";
        this.emit({ t: "agent", state: "idle" });
        this.emit({ t: "activity", text: this.activityText });
        this.trace({ t: "status", ts: Date.now(), text: "idle" });
        // hand the work back: one memo per turn that actually worked
        if (was === "working") this.finishTurn().catch((e) => console.error("[deskwork] memo failed:", e.message));
        return;
      }
      case "response": {
        if (ev.success === false && ev.command !== "get_state") {
          this.emit({ t: "toast", kind: "error", text: `${ev.command}: ${oneLine(ev.error, 240)}` });
        }
        return;
      }
      case "extension_error":
        this.emit({ t: "toast", kind: "error", text: `extension error: ${oneLine(ev.error, 200)}` });
        return;
      default:
        return;
    }
  }
}

/* When a need that stays open is said again, as moments counted from the need itself: another minute,
   five, fifteen, then hourly, three times more, and nothing after that until the ledger moves. They
   are armed here rather than in the service worker because Chrome reclaims a worker on its own
   schedule — a reminder whose timer can be taken away by the browser at any moment is a reminder that
   silently stops happening, and the server is the one process that is by definition up whenever a desk
   can need the human. The worker still decides *whether* a nudge is worth a sound (is anybody looking
   at that desk?) and posts it.

   These are moments, not gaps, and deliberately spaced: read as gaps the "hourly ×3" tail would arm
   three timers at the same instant — three banners in one second, the very storm this file exists to
   prevent, over a need that only asked to be remembered once an hour. */
const ATTENTION_RUNGS = [60e3, 5 * 60e3, 15 * 60e3, 60 * 60e3, 120 * 60e3, 180 * 60e3];
export const ATTENTION_LADDER = (() => {
  // DESKWORK_ATTENTION_LADDER=3000,12000,30000 lets a probe watch a whole ladder in seconds, in the same
  // terms: the moments it fires. Whatever is supplied must arrive in order and apart from each other.
  const fast = (process.env.DESKWORK_ATTENTION_LADDER || "").split(",").map((x) => Number(x.trim())).filter((n) => n > 0);
  const rungs = (fast.length ? fast : ATTENTION_RUNGS).slice().sort((a, b) => a - b);
  return rungs.filter((ms, i) => i === 0 || ms > rungs[i - 1]);
})();
export class AgentManager {
  constructor(store, emit, opts = {}) {
    this.store = store;
    this.emit = emit; // (event) -> void, fan-out to SSE
    this.sessions = new Map(); // wsId -> AgentSession (one per desk with work in flight)
    this.ladder = new Map(); // wsId -> [{ at, rung, timer }] for the need open on that desk, right now
    // where the assistant reaches this server from — see AgentSession.ensure (env.DESKWORK_API)
    this.apiBase = opts.apiBase || `http://127.0.0.1:${process.env.PORT || 8787}`;
    this.apiToken = opts.apiToken || "";
  }

  // Lazily seat a session for the desk. Unknown desks throw 404.
  session(id) {
    this.store.wsDir(id); // throws 404 for unknown desks
    let s = this.sessions.get(id);
    if (!s) {
      s = new AgentSession(this, id);
      this.sessions.set(id, s);
    }
    return s;
  }

  peek(id) {
    return this.sessions.get(id) || null;
  }

  /* ---- the attention ledger, written and announced in one place ----
     The store owns the file; this owns the wire next to it. A need that did not move is not
     emitted at all, so a recompute that changes nothing cannot produce a second banner. */
  async touchAttention(id, openQuestions = [], extra) {
    let out;
    try {
      out = await this.store.recomputeAttention(id, openQuestions, extra);
    } catch (e) {
      if (e.status !== 404) console.error("[deskwork] attention ledger:", e.message || e);
      return null;
    }
    if (!out?.changed) return out;
    const rec = out.rec;
    if (rec.need)
      this.emit({ t: "attention", w: id, seq: rec.seq, need: rec.need, turn: rec.turn, questionId: rec.questionId, headline: rec.headline, at: rec.at });
    else this.emit({ t: "attention-clear", w: id, seq: rec.seq, need: rec.was || null });
    this.armLadder(id, rec.need ? rec : null);
    return out;
  }

  /* The ladder for one desk. Re-armed from scratch on every change to the need, so a desk cannot
     accumulate reminders for news it has already been given; cancelled outright by a clear. */
  armLadder(id, rec) {
    this.clearLadder(id);
    if (!rec || !rec.need) return;
    const now = Date.now();
    const armed = ATTENTION_LADDER.map((ms, rung) => ({ at: now + ms, rung, timer: 0 }));
    armed.forEach((row) => {
      row.timer = setTimeout(() => {
        this.emit({ t: "attention-nudge", w: id, seq: rec.seq, need: rec.need, turn: rec.turn, questionId: rec.questionId, headline: rec.headline, at: rec.at, rung: row.rung });
      }, row.at - now);
    });
    this.ladder.set(id, armed);
  }

  clearLadder(id) {
    for (const row of this.ladder.get(id) || []) clearTimeout(row.timer);
    this.ladder.delete(id);
  }

  /* What is still owing, per desk, in ms from now — a rung whose moment has passed is not owing, it
     was paid. What /api/attention answers with, and what a probe reads to see whether an answer
     really did stop the reminders. */
  armedLadder() {
    const now = Date.now();
    const out = {};
    for (const [id, rows] of this.ladder) {
      const due = rows.filter((r) => r.at > now).map((r) => r.at - now).sort((a, b) => a - b);
      if (due.length) out[id] = due;
    }
    return out;
  }

  /* After a restart: every need the ledger still holds gets its ladder back. A rung that passed
     while the server was down is not chased — the catch-up banner covers the gap — so the first
     nudge after a boot is 60 s away, whoever the need is for. */
  async armLaddersFromLedger() {
    try {
      for (const d of await this.store.allAttention()) {
        if (d.attention?.need) this.armLadder(d.id, d.attention);
      }
    } catch (e) {
      console.error("[deskwork] ladders not armed:", e.message || e);
    }
  }

  // after anything that adds, reads or removes a memo: the questions this desk is holding still count
  touchMemos(id) {
    const s = this.peek(id);
    return this.touchAttention(id, s ? s.openQuestions() : []);
  }

  /* ---- the assumption review, from the manager's side ----
     `wantsAssumptions` is what the open endpoint gates on. A review is not a question the assistant
     may ask whenever it likes: it is a thing this summoning asked for, so the flag lives on the turn
     (set in summon) and dies with it. `noteAssumptions` re-reads the ledger after a review opens or
     settles, and it speaks through the same "question" need the ask_user rail uses — which is what
     makes the knocks, the tray row and a clicked banner land on this modal with no new plumbing. */
  wantsAssumptions(id) {
    return this.peek(id)?.turnReviewAssumptions === true;
  }

  turnOf(id) {
    return this.peek(id)?.turn || 0;
  }

  async noteAssumptions(id) {
    const s = this.peek(id);
    const waiting = s ? s.openQuestions() : [];
    const review = await this.store.openAssumptionReview(id).catch(() => null);
    return this.touchAttention(
      id,
      review ? [...waiting, { id: `review:${review.id}`, title: this.store.reviewLine(review), review: true }] : waiting,
    );
  }

  async summon(id, instructions, opts) {
    await this.session(id).summon(instructions, opts);
  }

  // slim the context, not the memory: only the most recent 7 tool results stay in context
  // (see AgentSession.pruneToolCalls and the /prune-tool-results extension command)
  async pruneToolCalls(id) {
    this.store.wsDir(id); // 404 for unknown desks
    return this.session(id).pruneToolCalls();
  }

  async message(id, text) {
    await this.session(id).message(text);
  }

  answer(id, q) {
    const s = this.peek(id);
    return s ? s.answer(q) : false;
  }

  abort(id) {
    this.peek(id)?.abort();
  }

  /* The team feature's door into a desk's assistant: deliver a subagent's report to Waka. Returns
     whether it was delivered — false means Waka could not be seated, and the caller falls back to the
     attention ledger so the news is never simply lost. */
  async wakeFromTeam(wsId, text) {
    try {
      const s = this.session(wsId);
      return await s.wake(text);
    } catch {
      return false;
    }
  }

  // send this desk's assistant away; the desk itself stays usable
  stop(id) {
    const s = this.peek(id);
    if (!s) return;
    s.kill();
    this.emit({ t: "agent", state: "off", w: id });
    this.touchAttention(id, []); // questions died with the process — they cannot be a need any more
  }

  /* The desk's work was archived or a session restored into it: whatever this session object
     still holds in RAM is about yesterday's desk, and it outlives the killed process. The
     cached reply is the one the bubble repaints from — left standing, the assistant's last
     words outlive the archive that took the turn away. The pinned plan and the turn counter
     are the same story: the desk's own files are the truth now, so the cache goes empty and
     the next summon re-reads it from disk (the same reset clearTraces and fire do, plus the
     turn re-read, because archiving resets the counter and restoring brings another one back). */
  resetSessionCache(id) {
    const s = this.peek(id);
    if (!s) return;
    s.lastSay = "";
    s.turnAsks = [];
    s.turnStatus = "";
    s.turnStartedAt = null;
    s.turn = 0;
    s.turnRestored = false; // ensure() re-reads the counter from the desk's files
    s.plan = { status: "", items: [] };
    s.planLoaded = false;
  }

  // the desk is gone: drop its session and process entirely
  remove(id) {
    const s = this.peek(id);
    this.sessions.delete(id);
    s?.kill();
  }

  // Forget this desk: the seated assistant goes away (a live process holds the whole conversation
  // in RAM, so stopping it is not optional), its session file is set aside, the session id is
  // rotated, the activity trace is emptied and the clipboard it pinned to is wiped. The desk itself
  // is untouched — sheets, findings, papers and memos stay exactly where they are; only the
  // assistant forgets.
  async clearTraces(id) {
    this.store.wsDir(id); // 404 for unknown desks
    const s = this.peek(id);
    const wasSeated = !!s?.proc;
    const working = s?.state === "working";
    if (s) await s.dismiss();
    const { previous, sessionId } = await this.store.rotateSessionId(id);
    const forgotten = await setSessionAside(previous, path.join(FORGOTTEN, id));
    await this.store.clearTrace(id);
    await this.store.clearPlan(id);
    await this.store.clearAssumptions(id); // the assumptions of a forgotten conversation are forgotten too
    if (s) { s.plan = { status: "", items: [] }; s.planLoaded = true; s.lastSay = ""; s.turnReviewAssumptions = false; } // the cached plan and the last reply are the one the next snapshot serves
    if (wasSeated) this.emit({ t: "agent", state: "off", w: id });
    this.emit({ t: "plan", w: id, plan: { status: "", items: [] } }); // tabs watching this desk empty their clipboard
    this.emit({ t: "trace-cleared", w: id, forgotten: forgotten.length });
    this.touchAttention(id, []); // whatever it was asking is forgotten too — the ledger must not keep knocking
    console.log(`[deskwork] cleared traces at ${id} (session ${previous || "none"} → ${sessionId}, ${forgotten.length} file(s) set aside${working ? ", mid-turn" : ""})`);
    return { ok: true, sessionId, forgotten: forgotten.length, wasSeated, working };
  }

  /* Fire this desk's assistant: destroy everything it produced and make it forget the desk, so the
     next summoning finds only what the human placed. `clearTraces` above is the gentle half of this
     and is reused whole here — what firing adds is the destruction, which is why it is a separate
     action with its own confirm and not a checkbox on that one.

     The order is the whole design. The process goes first, because pi holds its session file open
     and an assistant mid-`write` would mint papers into a folder being emptied. The paper goes
     before the memory: if the server dies in the middle, the desk is bare and the assistant still
     remembers what it did — the honest direction to be wrong in, since a human can read a bare desk
     and fire again, but cannot un-ring a fresh amnesia. The side chat is not touched: that is a
     different session which was never seated here, and it was not this assistant that got fired. */
  async fire(id) {
    this.store.wsDir(id); // 404 before anything is destroyed
    const s = this.peek(id);
    const wasSeated = !!s?.proc;
    const working = s?.state === "working";
    if (s) await s.dismiss();
    const gone = await this.store.fireDesk(id);
    const { previous, sessionId } = await this.store.rotateSessionId(id);
    const forgotten = await setSessionAside(previous, path.join(FORGOTTEN, id));
    await this.store.clearTrace(id);
    await this.store.clearPlan(id);
    await this.store.clearAssumptions(id); // a review of a turn that no longer exists is not a record, it is a ghost
    if (s) { s.plan = { status: "", items: [] }; s.planLoaded = true; s.lastSay = ""; } // the cached plan and the last reply are what the next snapshot serves
    // every view that was showing the destroyed work, told in the order a tab should empty in
    for (const it of gone.papers) this.emit({ t: "item", phase: "remove", item: it, w: id });
    for (const memo of gone.memoList) this.emit({ t: "memo", phase: "remove", memo, w: id });
    this.emit({ t: "shelf", w: id, items: [] });
    this.emit({ t: "plan", w: id, plan: { status: "", items: [] } });
    this.emit({ t: "trace-cleared", w: id, forgotten: forgotten.length });
    const counts = { papers: gone.papers.length, leftovers: gone.leftovers, memos: gone.memos, shelf: gone.shelf };
    this.emit({ t: "fired", w: id, counts, forgotten: forgotten.length });
    if (wasSeated) this.emit({ t: "agent", state: "off", w: id });
    await this.touchAttention(id, [], false); // a fired desk is outstanding about nothing
    console.log(
      `[deskwork] fired ${id}: ${counts.papers} paper(s) + ${counts.leftovers} leftover file(s) destroyed, ` +
      `${counts.memos} memo(s) and ${counts.shelf} shelf sheet(s) gone, session ${previous || "none"} → ${sessionId} ` +
      `(${forgotten.length} file(s) set aside${working ? ", mid-turn" : ""})`,
    );
    return { ok: true, counts, sessionId, forgotten: forgotten.length, wasSeated, working };
  }

  stopAll() {
    for (const s of this.sessions.values()) s.kill();
  }

  /* Desks whose seated assistant is running with settings that no longer match what the desk
     resolves to now — a change to the global default lands on every desk that inherits it, and
     pi can only take new settings at spawn, so each of these needs re-seating. */
  async staleSettings() {
    const out = [];
    for (const [id, s] of this.sessions) {
      if (!s.proc || !s.spawnedWith) continue;
      const now = await this.store.effectiveSettings(id);
      const teamNow = now.team?.enabled === true;
      if (s.spawnedWith.model !== now.model || s.spawnedWith.thinking !== now.thinking || s.spawnedWith.computerUse !== now.computerUse ||
          s.spawnedWith.team !== teamNow) {
        out.push({ id, was: s.spawnedWith, now: { model: now.model, thinking: now.thinking, computerUse: now.computerUse, team: teamNow, teamId: now.team?.id || null }, state: s.state });
      }
    }
    return out;
  }

  // send these desks' assistants away so they sit back down with the settings on disk
  reseat(ids) {
    const done = [];
    for (const id of ids) {
      const s = this.peek(id);
      if (!s?.proc) continue;
      s.kill();
      this.emit({ t: "agent", state: "off", w: id });
      done.push(id);
    }
    return done;
  }

  snapshot(id) {
    const s = this.peek(id);
    return s
      ? s.snapshot()
      : { state: "off", streaming: false, lastSay: "", live: [], activity: "", questions: [], plan: { status: "", items: [] } };
  }
}

let modelsCache = { at: 0, models: [] };

/* What pi's own config falls back to when neither settings layer chose — the isolated
   PI_CODING_AGENT_DIR we spawn with has its own settings.json. The settings dialog names these
   values next to the "assistant's default" option so the choice is not a mystery. */
export async function piDefaults() {
  let s = null;
  try { s = JSON.parse(await fs.readFile(path.join(PI_HOME, "settings.json"), "utf8")); } catch {}
  return {
    model: s?.defaultModel ? `${s.defaultProvider || "?"}/${s.defaultModel}` : null,
    thinking: s?.defaultThinkingLevel || null,
  };
}
export function invalidateModelsCache() {
  modelsCache = { at: 0, models: [] }; // setup has just changed what pi can see
}

/** Model catalog, cached for a minute — a settings screen must not spawn pi on every keystroke. */
export async function listModels() {
  // provider/model catalog for the settings dialog (cached 60 s)
  if (Date.now() - modelsCache.at < 60000) return modelsCache.models;
  const home = await ensurePiHome();
  const env = { PI_CODING_AGENT_DIR: home, PI_OFFLINE: "1" };
  for (const k of ENV_ALLOW) if (process.env[k]) env[k] = process.env[k];
  const rt = piRuntime();
  const { stdout } = await execFileP(rt.cmd, [...rt.baseArgs, "--list-models"], { env: { ...env, ...rt.env }, timeout: 20000 });
  const models = [];
  for (const line of stdout.split("\n").slice(1)) {
    const c = line.trim().split(/\s{2,}/);
    if (c.length >= 5 && c[0] && c[0] !== "provider") {
      models.push({ provider: c[0], model: c[1], thinking: c[4] === "yes", images: c[5] === "yes" });
    }
  }
  if (models.length) modelsCache = { at: Date.now(), models };
  return models;
}
