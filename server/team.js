/* ---- the Team: a desk's subagents, employed by Waka ----
   One module owns everything team-shaped, the way marks.js owns the margin's reasoning. A team is a
   library entry (workspaces/teams/<id>/team.json); a desk turns one on with its own toggle, and then
   Waka — always the PM — may spawn subagents from it. Each subagent is a fresh `pi --mode rpc` child,
   seated the way the side chat is (server/chat.js): its own session dir, its own prompt, a restricted
   toolset, and no desk skill. They work in the background, and when one finishes or fails the server
   wakes Waka with its report (server/agent.js AgentSession.wake).

   The promise this module keeps is the one in the spec's §3: when a desk has no team on, none of this
   exists for that desk's assistant. The gating lives in server/agent.js (the env and the --tools list)
   and server/deskwork.ts (the tools and the clause); this module is only ever reached when the desk
   has a team, and every entry point re-checks that here so a stray API call cannot spawn a subagent on
   a desk that never asked for one.

   Runs are recorded under .desk/team/runs/<runId>/ — meta.json (the record), trace.jsonl (what Waka
   reads), sessions/ (the subagent's memory), system-prompt.md (the contract + role, for the spawn).
   Processes do not survive a server restart: reconcileOnBoot marks any run still "running" as
   "interrupted", and nothing is woken on boot — a wake storm after a crash is worse than a status row. */

import path from "node:path";
import { promises as fs } from "node:fs";
import { randomBytes } from "node:crypto";

import { EXT, TEAM_PROMPT, hasDir, piEnv, piStatus, seatMessage, spawnRpc, onRpcLines, killRpc } from "./pi.js";
import { TEAMS_DIR } from "./store.js";
import { repoAt, removeWorktree, pruneWorktrees } from "./worktree.js";

const TEAM_TOOLS = "read,write,edit,bash,grep,find,ls"; // no ask_user, no update_plan, no desk skill
const MAX_CONCURRENT = Math.max(1, Number(process.env.DESKWORK_TEAM_MAX || 5));
const IDLE_KILL_MS = 30 * 60 * 1000; // the side chat's timer: an abandoned worker should not hold a pi process for a day
const THINKING_LEVELS = ["low", "medium", "high"];
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const REPORT_CAP = 600; // characters of a subagent's final message carried into the wake

function oneLine(s, n = 120) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
}

/* The instruction block a worktree run's task carries. The server never runs `git worktree add` —
   creating the worktree is the subagent's own act (it has bash, and it is inside the repo); the
   server's job is to hand it the exact branch and absolute path so every run's isolation lands in a
   known place, and to make the report name where the changes are. HEAD-only semantics are stated
   because a worktree cut from HEAD does not carry the main checkout's uncommitted changes, and a
   subagent that does not know that will go looking for them. */
export function worktreeBlock(plan) {
  return [
    "",
    "",
    "## Work in an isolated git worktree",
    "",
    "Waka hired you to work in a dedicated git worktree, not in the main checkout. Create it yourself, exactly like this:",
    "",
    `    git -C ${plan.repo} worktree add -b ${plan.branch} ${plan.path} HEAD`,
    "",
    `- You start from the repository's current HEAD; uncommitted changes in the main checkout are NOT part of your worktree.`,
    `- Work only inside ${plan.path}, and commit your changes there on branch ${plan.branch}.`,
    `- Never touch the main checkout, never switch its branch, never push.`,
    `- If the worktree command fails, say so in your report — do not improvise another location.`,
    `- End your report by naming the worktree path and the branch, so Waka can review or merge the changes.`,
  ].join("\n");
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

const runKey = (wsId, runId) => `${wsId}/${runId}`;

/* ---- validation: the one place a team is judged ----
   Whole-team save (not per-role patches): the interview produces the whole team, and validating the
   whole thing in one place is the only way a half-edited team cannot land on disk. */
export function validateTeam(input) {
  if (!input || typeof input !== "object") return { ok: false, error: "a team object is required" };
  const id = String(input.id || "").trim();
  if (!SLUG.test(id)) return { ok: false, error: "team id must be a slug: lowercase letters, numbers and dashes" };
  const name = String(input.name || "").trim();
  if (!name) return { ok: false, error: "a team needs a name" };
  if (name.length > 120) return { ok: false, error: "team name is too long" };
  const description = String(input.description || "").trim();
  const roles = Array.isArray(input.roles) ? input.roles : [];
  if (!roles.length) return { ok: false, error: "a team needs at least one role" };
  if (roles.length > 12) return { ok: false, error: "at most 12 roles per team" };
  const seen = new Set();
  for (const r of roles) {
    const rid = String(r?.id || "").trim();
    if (!SLUG.test(rid)) return { ok: false, error: `role id "${rid || "(empty)"}" must be a slug` };
    if (seen.has(rid)) return { ok: false, error: `duplicate role id "${rid}"` };
    seen.add(rid);
    if (!String(r?.name || "").trim()) return { ok: false, error: `role "${rid}" needs a name` };
    if (!String(r?.prompt || "").trim()) return { ok: false, error: `role "${rid}" needs a prompt` };
    if (r?.model != null && r.model !== "" && !/^[^/\s]+\/\S+$/.test(String(r.model)))
      return { ok: false, error: `role "${rid}" model must be provider/modelId, or empty to inherit the desk's` };
    if (r?.thinking != null && r.thinking !== "" && !THINKING_LEVELS.includes(r.thinking))
      return { ok: false, error: `role "${rid}" thinking must be low, medium or high, or empty to inherit` };
  }
  return {
    ok: true,
    team: {
      id,
      name,
      description,
      roles: roles.map((r) => ({
        id: String(r.id).trim(),
        name: String(r.name).trim(),
        responsibilities: String(r.responsibilities || "").trim(),
        prompt: String(r.prompt),
        model: r.model ? String(r.model) : null,
        thinking: r.thinking || null,
      })),
    },
  };
}

/* ---- one subagent ---- */
class TeamRun {
  constructor(mgr, wsId, meta) {
    this.mgr = mgr;
    this.store = mgr.store;
    this.wsId = wsId;
    this.meta = meta; // the record: runId, teamId, roleId, roleName, task, cwd, model, thinking, status…
    this.emit = (ev) => mgr.emit({ ...ev, w: wsId });
    this.proc = null;
    this.state = "off"; // off | idle | working
    this.stderrTail = "";
    this.lastSay = "";
    this.lastStopReason = null; // the last assistant message's stopReason: "error" makes the run failed, not done
    this.lastError = "";
    this.idle = null;
    this.pendingArgs = new Map(); // toolCallId -> args, so a write/edit's paper can be registered on its end
  }

  dir() { return this.mgr.runDir(this.wsId, this.meta.runId); }
  tracePath() { return path.join(this.dir(), "trace.jsonl"); }

  async trace(entry) {
    entry.ts = entry.ts ?? Date.now();
    try { await fs.appendFile(this.tracePath(), JSON.stringify(entry) + "\n"); } catch { /* a trace is a record, not a lifeline */ }
  }

  async saveMeta() {
    try { await fs.writeFile(path.join(this.dir(), "meta.json"), JSON.stringify(this.meta, null, 2)); } catch { /* best effort */ }
  }

  publicRun() {
    const m = this.meta;
    return {
      runId: m.runId, teamId: m.teamId, roleId: m.roleId, roleName: m.roleName,
      task: oneLine(m.task, 140), cwd: m.cwd, model: m.model || null, thinking: m.thinking || null,
      worktree: m.worktree ? { branch: m.worktree.branch, path: m.worktree.path } : null,
      state: this.state, status: m.status, startedAt: m.startedAt || null, endedAt: m.endedAt || null,
      lastReport: m.lastReport ? oneLine(m.lastReport, 240) : null,
      error: m.error || null, idleKilled: !!m.idleKilled,
    };
  }

  armIdle() {
    clearTimeout(this.idle);
    if (this.state !== "idle" || this.meta.status !== "running") return;
    this.idle = setTimeout(() => {
      if (this.state !== "idle" || this.meta.status !== "running") return;
      this.meta.status = "done";
      this.meta.endedAt = Date.now();
      this.meta.idleKilled = true;
      this.saveMeta();
      this.trace({ t: "status", text: "idle for 30 minutes — stepping away (no wake: nothing happened)" });
      this.kill();
      this.emit({ t: "team", phase: "update", run: this.publicRun() });
    }, IDLE_KILL_MS);
    this.idle.unref?.(); // an abandoned worker must not keep the server alive
  }

  async spawn() {
    const pi = await piStatus();
    if (!pi.ready) {
      this.meta.status = "failed";
      this.meta.endedAt = Date.now();
      this.meta.error = seatMessage(pi);
      await this.saveMeta();
      await this.trace({ t: "status", text: `could not take a seat: ${this.meta.error}` });
      this.emit({ t: "team", phase: "update", run: this.publicRun() });
      await this.mgr.wakeWaka(this.wsId, this, "failed");
      return;
    }
    const settings = await this.store.effectiveSettings(this.wsId);
    const computerUse = settings.computerUse === true; // the machine-wide switch still guards the subagent's bash
    const env = await piEnv({ apiBase: this.mgr.apiBase, apiToken: this.mgr.apiToken, computerUse });
    /* A subagent is a worker, not a PM: it is seated with the team env OFF, so the extension registers
       it no team tools and adds it no clause — and it gets no DESKWORK_DESK, so it cannot place sheets
       on the desk. Its outputs are its files and its trace. */
    env.DESKWORK_TEAM = "off";
    env.DESKWORK_TEAM_RUN = this.meta.runId;

    // the contract + this role, written out so --append-system-prompt has a file to read (as the desk's does)
    const role = this.mgr.roleOf(this.meta.teamId, this.meta.roleId);
    const contract = await fs.readFile(TEAM_PROMPT, "utf8").catch(() => "");
    const promptFile = path.join(this.dir(), "system-prompt.md");
    const roleBlock = role
      ? `\n\n## Your role: ${role.name}\n\n${role.responsibilities ? `${role.responsibilities}\n\n` : ""}${role.prompt}\n`
      : "";
    await fs.writeFile(promptFile, `${contract}${roleBlock}`);

    const args = [
      "--mode", "rpc",
      "--session-id", this.meta.runId,
      "--session-dir", path.join(this.dir(), "sessions"), // its memory stays with the run
      "--name", "deskwork-team",
      "--no-extensions", "-e", EXT, "-nc", "-na",
      "--tools", TEAM_TOOLS,
      "--append-system-prompt", promptFile,
      ...(this.meta.model ? ["--model", String(this.meta.model)] : []),
      ...(this.meta.thinking ? ["--thinking", String(this.meta.thinking)] : []),
    ];
    const proc = spawnRpc({ args, cwd: this.meta.cwd, env });
    this.proc = proc;
    this.state = "idle";
    proc.on("error", (err) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.state = "off";
      if (this.meta.status === "running") {
        this.meta.status = "failed";
        this.meta.endedAt = Date.now();
        this.meta.error = err.message;
        this.saveMeta();
        this.trace({ t: "status", text: `seating failed: ${err.message}` });
        this.emit({ t: "team", phase: "update", run: this.publicRun() });
        this.mgr.wakeWaka(this.wsId, this, "failed");
      }
    });
    proc.stderr.on("data", (c) => { this.stderrTail = (this.stderrTail + c.toString("utf8")).slice(-4000); });
    onRpcLines(proc, (ev) => { try { this.handle(ev); } catch (e) { console.error("[team] handler error", e); } });
    proc.on("exit", (code, sig) => {
      if (this.proc !== proc) return; // intentionally killed — stay silent
      this.proc = null;
      this.state = "off";
      if (this.meta.status === "running") {
        this.meta.status = "failed";
        this.meta.endedAt = Date.now();
        this.meta.error = `pi exited ${code ?? sig}`;
        this.saveMeta();
        this.trace({ t: "status", text: `failed: pi exited ${code ?? sig}` });
        if (this.stderrTail) console.error("[team stderr]", this.stderrTail.slice(-1500));
        this.emit({ t: "team", phase: "update", run: this.publicRun() });
        this.mgr.wakeWaka(this.wsId, this, "failed");
      }
    });
    this.send({ type: "get_state" }, true);
    // a worktree run is told, in the task itself, to create its own worktree first
    const promptText = this.meta.task + (this.meta.worktree ? worktreeBlock(this.meta.worktree) : "");
    await this.trace({ t: "status", text: `subagent took a seat (role ${this.meta.roleName}${this.meta.model ? `, model ${this.meta.model}` : ""}${this.meta.worktree ? `, worktree ${this.meta.worktree.branch}` : ""})` });
    // the task is the first prompt
    await this.trace({ t: "you", text: this.meta.task });
    this.send({ type: "prompt", message: promptText });
    this.emit({ t: "team", phase: "add", run: this.publicRun() });
    console.log(`[deskwork] seated a subagent at ${this.wsId} (run ${this.meta.runId}, role ${this.meta.roleName}${this.meta.model ? `, model ${this.meta.model}` : ""})`);
  }

  send(cmd, quiet) {
    if (!this.proc) return false;
    this.proc.stdin.write(JSON.stringify(cmd) + "\n");
    void quiet;
    return true;
  }

  kill() {
    const p = this.proc;
    clearTimeout(this.idle);
    if (!p) return;
    this.proc = null;
    killRpc(p);
    this.state = "off";
  }

  // ---------- event translation ----------
  handle(ev) {
    switch (ev.type) {
      case "agent_start":
        clearTimeout(this.idle); // a turn is in flight: the idle timer must not fire mid-task
        this.state = "working";
        this.emit({ t: "team", phase: "update", run: this.publicRun() });
        return;
      case "message_end": {
        const msg = ev.message;
        if (!msg || msg.role !== "assistant") return;
        const text = (msg.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
        if (text) { this.lastSay = text; this.trace({ t: "say", text: text.slice(0, 12000) }); }
        if (msg.stopReason) this.lastStopReason = msg.stopReason;
        if (msg.stopReason === "error") {
          this.lastError = msg.errorMessage || text || "assistant error";
          this.trace({ t: "status", text: `error: ${oneLine(this.lastError, 300)}` });
        }
        return;
      }
      case "tool_execution_start":
        this.state = "working";
        if (ev.toolCallId != null) this.pendingArgs.set(ev.toolCallId, ev.args || {});
        this.trace({ t: "tool", phase: "start", id: ev.toolCallId, name: ev.toolName, args: briefArgs(ev.toolName, ev.args) });
        return;
      case "tool_execution_end": {
        const texts = (ev.result?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
        this.trace({ t: "tool", phase: "end", id: ev.toolCallId, name: ev.toolName, isError: !!ev.isError, preview: oneLine(texts, 400) });
        /* A subagent's paper is a paper: a write/edit under findings/ or output/ goes through the
           same door the desk assistant's does, so the report lands on the desk while it is written,
           not after. */
        if (ev.toolName === "write" || ev.toolName === "edit") {
          const args = this.pendingArgs.get(ev.toolCallId) || ev.args || {};
          this.pendingArgs.delete(ev.toolCallId);
          void this.mgr.session(this.wsId).handleArtifact(ev.toolName, args, !!ev.isError);
        }
        return;
      }
      case "agent_settled": {
        const was = this.state;
        this.state = "idle";
        this.trace({ t: "status", text: "idle" });
        this.emit({ t: "team", phase: "update", run: this.publicRun() });
        if (was === "working") void this.finish(); // the task ran to a stop: that is news
        this.armIdle();
        return;
      }
      default:
        return;
    }
  }

  async finish() {
    if (this.meta.status !== "running") return; // already settled (aborted, failed) — no second wake
    /* The spec's line between done and failed: a turn that ended on an error message is a failure,
       even though pi settled cleanly. Everything else that settles is a completion — including one
       that ends on a question, which is the blocked case Waka reads from the report. */
    const failed = this.lastStopReason === "error";
    this.meta.status = failed ? "failed" : "done";
    this.meta.endedAt = Date.now();
    if (failed) {
      this.meta.error = oneLine(this.lastError, 200);
      this.meta.lastReport = null;
    } else {
      this.meta.lastReport = oneLine(this.lastSay, REPORT_CAP) || "(the subagent finished without a report)";
    }
    await this.saveMeta();
    await this.trace({ t: "status", text: failed ? "task failed" : "task complete" });
    /* The outputs, refreshed on the way out: whatever the subagent left under findings/ or output/
       that never announced itself (a redirect, a screenshot) becomes the sheet it would have been —
       the same sweep the desk assistant runs at turn end — and the terminal team event below makes
       the page re-read the desk, so the human sees the outputs without a manual refresh. */
    try { await this.mgr.session(this.wsId).registerUntrackedPapers(); }
    catch (e) { console.error(`[team] paper sweep failed for ${this.wsId}:`, e.message); }
    this.emit({ t: "team", phase: "update", run: this.publicRun() });
    await this.mgr.wakeWaka(this.wsId, this, failed ? "failed" : "done");
  }
}

/* A compact one-liner for a tool call, the same shape the desk trace uses — kept local so team.js
   does not reach into agent.js for a display helper. */
function briefArgs(name, args) {
  args = args || {};
  switch (name) {
    case "read": return oneLine(args.path);
    case "grep": return `/"${oneLine(args.pattern, 60)}"`;
    case "find": return oneLine(args.pattern);
    case "ls": return oneLine(args.path || ".");
    case "bash": return oneLine(args.command, 160);
    case "write": case "edit": return oneLine(args.path);
    default: return oneLine(JSON.stringify(args), 140);
  }
}

export class TeamManager {
  constructor(store, emit, agentManager, opts = {}) {
    this.store = store;
    this.emit = emit;
    this.agent = agentManager; // to reach Waka's session for the wake
    this.apiBase = opts.apiBase || `http://127.0.0.1:${process.env.PORT || 8787}`;
    this.apiToken = opts.apiToken || "";
    this.live = new Map(); // "wsId/runId" -> TeamRun (live processes only; named `live` so it does not shadow the runs() method)
  }

  runDir(wsId, runId) {
    return path.join(this.store.wsDir(wsId), ".desk/team/runs", runId);
  }

  /* The desk assistant's session, reached through the agent manager: a subagent's write/edit is the
     desk's paper too (handleArtifact), and a finished run sweeps for untracked papers — both need
     the seated session. (This method was missing until the worktree work: the sweep failed quietly
     with "this.mgr.session is not a function" — the probe log is where that surfaced.) */
  session(wsId) {
    return this.agent.session(wsId);
  }

  roleOf(teamId, roleId) {
    // filled in by spawnRun from the team it validated; kept as a hook so TeamRun can re-read it
    return this._roles?.get(`${teamId}/${roleId}`) || null;
  }

  // ---- the library ----
  async listTeams() {
    let ids = [];
    try { ids = (await fs.readdir(TEAMS_DIR)).filter((n) => !n.startsWith(".")); } catch { /* no library yet */ }
    const out = [];
    for (const id of ids) {
      const t = await this.getTeam(id);
      // the list carries each role's id, name and responsibilities (not the full prompt) — enough for
      // the assistant to see what a team is made of and which role id to spawn, without dumping every
      // prompt into every library read. The full team, prompts included, is /api/teams/get.
      if (t) out.push({ id: t.id, name: t.name, description: t.description, roles: t.roles.map((r) => ({ id: r.id, name: r.name, responsibilities: r.responsibilities || "" })), updatedAt: t.updatedAt || t.createdAt || null });
    }
    out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return out;
  }

  async getTeam(id) {
    if (!SLUG.test(String(id || ""))) return null;
    try { return JSON.parse(await fs.readFile(path.join(TEAMS_DIR, id, "team.json"), "utf8")); } catch { return null; }
  }

  async saveTeam(input) {
    const v = validateTeam(input);
    if (!v.ok) throw httpError(400, v.error);
    const team = v.team;
    const dir = path.join(TEAMS_DIR, team.id);
    await fs.mkdir(dir, { recursive: true });
    const prev = await this.getTeam(team.id);
    team.createdAt = prev?.createdAt || Date.now();
    team.updatedAt = Date.now();
    await fs.writeFile(path.join(dir, "team.json"), JSON.stringify(team, null, 2));
    return team;
  }

  async deleteTeam(id) {
    if (!SLUG.test(String(id || ""))) throw httpError(400, "bad team id");
    await fs.rm(path.join(TEAMS_DIR, id), { recursive: true, force: true });
    await this.clearAssignments(id); // a desk must never point at a ghost
    return { ok: true };
  }

  async clearAssignments(teamId) {
    let desks = [];
    try { desks = (await this.store.list()).workspaces; } catch { return; }
    for (const w of desks) {
      try {
        const s = await this.store.getSettings(w.id);
        if (s?.team?.id === teamId) await this.store.setSettings(w.id, { team: { enabled: false, id: null } });
      } catch { /* a desk we cannot read is not one we can clear */ }
    }
  }

  // ---- the desk's assignment ----
  async getDeskTeam(wsId) {
    this.store.wsDir(wsId); // 404 for unknown desks
    const s = await this.store.effectiveSettings(wsId);
    return s.team; // { enabled, id } — already flattened by the store
  }

  async setDeskTeam(wsId, { enabled, id }) {
    this.store.wsDir(wsId);
    const want = !!enabled;
    /* Turning it on is the opt-in, and it does not require a team to exist yet: a desk can be on with
       an empty library, which seats Waka with the team tools so it can define the first team by
       conversation (the interview). An id, when given, must be a real team. */
    if (want && id) {
      const team = await this.getTeam(id);
      if (!team) throw httpError(400, `no team "${id}" in the library`);
    }
    await this.store.setSettings(wsId, { team: { enabled: want, id: want ? id || null : null } });
    /* Turning it off takes the team away from the desk — and a team that is no longer at the desk
       cannot keep employing subagents, so the ones in flight go with it. The caller confirms in the
       UI; this is the consequence, stated once, in the one place that writes the toggle. */
    if (!want) await this.killDeskRuns(wsId, { deleteFiles: false });
    return this.getDeskTeam(wsId);
  }

  // ---- runs ----
  async spawnRun(wsId, { roleId, task, cwd, worktree }) {
    this.store.wsDir(wsId);
    const assignment = await this.getDeskTeam(wsId);
    if (!assignment.enabled)
      throw httpError(400, "this desk has the team switch off — turn it on first");
    if (!assignment.id)
      throw httpError(400, "this desk has the team switch on but no team yet — define one (team_save) before spawning");
    const team = await this.getTeam(assignment.id);
    if (!team) throw httpError(400, `the assigned team "${assignment.id}" is gone — pick another`);
    const role = team.roles.find((r) => r.id === roleId);
    if (!role) throw httpError(400, `no role "${roleId}" in team "${team.name}"`);
    const taskText = String(task || "").trim();
    if (!taskText) throw httpError(400, "a task is required");

    const live = (await this.runs(wsId)).filter((r) => r.status === "running");
    if (live.length >= MAX_CONCURRENT)
      throw httpError(429, `this desk already has ${live.length} subagents running (max ${MAX_CONCURRENT}) — abort one or wait for one to finish`);

    const runId = `r-${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;
    const dir = this.runDir(wsId, runId);
    await fs.mkdir(path.join(dir, "sessions"), { recursive: true });

    // the cwd Waka chose: the desk, a per-run sandbox, or a named folder that must exist
    let workDir;
    if (!cwd || cwd === "desk") workDir = this.store.wsDir(wsId);
    else if (cwd === "sandbox") { workDir = path.join(dir, "work"); await fs.mkdir(workDir, { recursive: true }); }
    else {
      workDir = path.resolve(cwd);
      const st = await fs.stat(workDir).catch(() => null);
      if (!st?.isDirectory()) throw httpError(400, `cwd "${cwd}" is not a folder`);
    }

    /* A worktree run. The server does NOT create the worktree: it checks the base folder is inside a
       repo with commits — so Waka gets the answer now, not after a subagent fails mid-task — records
       the plan (branch + absolute path inside the run folder), and the subagent creates the worktree
       itself from the instruction block its task carries (worktreeBlock, in TeamRun.spawn). A
       sandbox base can never be a repo, so it fails the same check with the same honest sentence. */
    let worktreePlan = null;
    if (worktree === true) {
      const repo = await repoAt(workDir);
      if (!repo)
        throw httpError(400, `"${workDir}" is not inside a git repository — a worktree run needs one. Spawn without worktree to work on the current branch instead.`);
      if (!repo.hasCommits)
        throw httpError(400, `the repository at "${repo.repo}" has no commits yet — a worktree is cut from HEAD, and there is no HEAD yet`);
      worktreePlan = { repo: repo.repo, branch: `deskwork/${runId}`, path: path.join(dir, "worktree") };
    }

    const settings = await this.store.effectiveSettings(wsId);
    const meta = {
      runId, teamId: team.id, roleId: role.id, roleName: role.name,
      task: taskText, cwd: workDir,
      model: role.model || settings.model || null,
      thinking: role.thinking || settings.thinking || null,
      startedAt: Date.now(), status: "running",
      ...(worktreePlan ? { worktree: worktreePlan } : {}),
    };
    const run = new TeamRun(this, wsId, meta);
    this.live.set(runKey(wsId, runId), run);
    this._roles = this._roles || new Map();
    this._roles.set(`${team.id}/${role.id}`, role); // so TeamRun.spawn can re-read the role's prompt
    await run.saveMeta();
    await run.trace({ t: "turn", text: `run ${runId} started` });
    await run.spawn();
    return { ok: true, run: run.publicRun() };
  }

  async readMeta(wsId, runId) {
    try { return JSON.parse(await fs.readFile(path.join(this.runDir(wsId, runId), "meta.json"), "utf8")); } catch { return null; }
  }

  async runs(wsId) {
    this.store.wsDir(wsId);
    const dir = path.join(this.store.wsDir(wsId), ".desk/team/runs");
    let ids = [];
    try { ids = (await fs.readdir(dir)).filter((n) => !n.startsWith(".")); } catch { return []; }
    const out = [];
    for (const id of ids) {
      const liveRun = this.live.get(runKey(wsId, id));
      if (liveRun) { out.push(liveRun.publicRun()); continue; }
      const meta = await this.readMeta(wsId, id);
      if (meta) out.push(this.fromMeta(meta));
    }
    out.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
    return out;
  }

  fromMeta(meta) {
    return {
      runId: meta.runId, teamId: meta.teamId, roleId: meta.roleId, roleName: meta.roleName,
      task: oneLine(meta.task, 140), cwd: meta.cwd, model: meta.model || null, thinking: meta.thinking || null,
      worktree: meta.worktree ? { branch: meta.worktree.branch, path: meta.worktree.path } : null,
      state: "off", status: meta.status, startedAt: meta.startedAt || null, endedAt: meta.endedAt || null,
      lastReport: meta.lastReport ? oneLine(meta.lastReport, 240) : null,
      error: meta.error || null, idleKilled: !!meta.idleKilled,
    };
  }

  async message(wsId, runId, text) {
    const body = String(text || "").trim();
    if (!body) throw httpError(400, "a message is required");
    const run = this.live.get(runKey(wsId, runId));
    if (!run) {
      const meta = await this.readMeta(wsId, runId);
      if (!meta) throw httpError(404, `no run "${runId}" on this desk`);
      return { ok: false, status: meta.status, error: `run "${runId}" is ${meta.status} — nothing to message` };
    }
    if (run.meta.status !== "running") return { ok: false, status: run.meta.status, error: `run "${runId}" is ${run.meta.status}` };
    if (!run.proc) return { ok: false, status: run.meta.status, error: "the subagent's process is gone" };
    clearTimeout(run.idle); // a message is work: the idle timer must not fire while it lands
    const streaming = run.state === "working";
    await run.trace({ t: streaming ? "steer" : "you", text: body });
    run.send(streaming ? { type: "steer", message: body } : { type: "prompt", message: body });
    return { ok: true, delivered: streaming ? "steer" : "prompt" };
  }

  async abort(wsId, runId) {
    const run = this.live.get(runKey(wsId, runId));
    if (!run) {
      const meta = await this.readMeta(wsId, runId);
      if (!meta) throw httpError(404, `no run "${runId}" on this desk`);
      return { ok: false, status: meta.status, error: `run "${runId}" is already ${meta.status}` };
    }
    if (run.meta.status !== "running") return { ok: false, status: run.meta.status, error: `run "${runId}" is already ${run.meta.status}` };
    run.meta.status = "aborted";
    run.meta.endedAt = Date.now();
    await run.saveMeta();
    await run.trace({ t: "status", text: "aborted by Waka" });
    run.kill(); // no wake: Waka asked for this
    this.emit({ t: "team", phase: "update", run: run.publicRun() });
    return { ok: true, status: "aborted" };
  }

  async trace(wsId, runId, tail = 40) {
    const file = path.join(this.runDir(wsId, runId), "trace.jsonl");
    let lines = [];
    try { lines = (await fs.readFile(file, "utf8")).split("\n").filter(Boolean); } catch { /* no trace yet */ }
    const n = Math.max(0, Number(tail) || 0);
    const sliced = n > 0 ? lines.slice(-n) : lines;
    return { ok: true, runId, total: lines.length, entries: sliced.map((s) => { try { return JSON.parse(s); } catch { return { raw: s }; } }) };
  }

  // ---- the wake ----
  /* Every terminal outcome that is news (done, failed) reaches Waka here. The message is a fact with
     a pointer: who, which run, what the task was, the report, and where the full trace lives. */
  async wakeWaka(wsId, run, outcome) {
    const m = run.meta;
    const tracePath = `.desk/team/runs/${m.runId}/trace.jsonl`;
    const text = outcome === "failed"
      ? `[team] subagent "${m.roleName}" (run ${m.runId}) failed: "${oneLine(m.task, 80)}"\nError: ${oneLine(m.error || "unknown", 200)}\nFull trace: ${tracePath}`
      : `[team] subagent "${m.roleName}" (run ${m.runId}) finished: "${oneLine(m.task, 80)}"\nReport: ${m.lastReport || "(no report)"}\nFull trace: ${tracePath}`;
    m.wake = { at: Date.now(), how: outcome };
    await run.saveMeta().catch(() => {});
    let ok = false;
    try { ok = await this.agent.wakeFromTeam(wsId, text); } catch { ok = false; }
    if (!ok) {
      /* Waka could not be seated (no pi, or the desk is gone): the news still must not be lost, so it
         goes to the attention ledger — the same door a question uses to reach a human who is away. */
      try {
        await this.agent.touchAttention(wsId, [], {
          need: "team",
          headline: `subagent "${m.roleName}" ${outcome}: ${oneLine(m.task, 60)}`,
        });
      } catch { /* the ledger is best-effort too */ }
    }
  }

  // ---- lifecycle ----
  async killDeskRuns(wsId, { deleteFiles = false } = {}) {
    let all = [];
    try { all = await this.runs(wsId); } catch { return; }
    for (const r of all) {
      const run = this.live.get(runKey(wsId, r.runId));
      if (run && r.status === "running") {
        run.meta.status = "aborted";
        run.meta.endedAt = Date.now();
        await run.saveMeta().catch(() => {});
        run.kill();
      }
    }
    if (deleteFiles) {
      /* The worktree folders live inside .desk/team, but their records live in each repo's
         .git/worktrees: delete the folders and the repo would keep broken worktree entries the
         human meets later. Remove each one best-effort (a subagent's worktree is dirty by
         definition), then prune what is left. Toggling the team OFF does not pass deleteFiles —
         a worktree is kept for review unless the desk itself is fired. */
      const repos = new Set();
      for (const r of all) {
        const meta = await this.readMeta(wsId, r.runId);
        const wt = meta?.worktree;
        if (!wt) continue;
        repos.add(wt.repo);
        await removeWorktree(wt.repo, wt.path);
      }
      try { await fs.rm(path.join(this.store.wsDir(wsId), ".desk/team"), { recursive: true, force: true }); } catch { /* already gone */ }
      for (const repo of repos) await pruneWorktrees(repo);
    }
    this.emit({ t: "team", phase: "clear", w: wsId });
  }

  /* At boot, every run still marked "running" is a process this server no longer holds: mark it
     interrupted. No wake — a crash should not produce a storm of "your subagent died" messages. */
  async reconcileOnBoot() {
    let desks = [];
    try { desks = (await this.store.list()).workspaces; } catch { return; }
    for (const w of desks) {
      const dir = path.join(this.store.wsDir(w.id), ".desk/team/runs");
      let runIds = [];
      try { runIds = await fs.readdir(dir); } catch { continue; }
      for (const runId of runIds) {
        const metaPath = path.join(dir, runId, "meta.json");
        try {
          const meta = JSON.parse(await fs.readFile(metaPath, "utf8"));
          if (meta.status === "running") {
            meta.status = "interrupted";
            meta.endedAt = Date.now();
            await fs.writeFile(metaPath, JSON.stringify(meta, null, 2));
          }
        } catch { /* a run we cannot read is not one we can reconcile */ }
      }
    }
  }

  stopAll() {
    for (const run of this.live.values()) run.kill();
  }
}