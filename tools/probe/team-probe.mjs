#!/usr/bin/env node
/* The Team feature, end to end over the real HTTP API — plus the two guarantees that must hold
   without seating anyone: the tool-list gate and the extension's registration gate.
 *
 *   node tools/probe/team-probe.mjs
 *
 * Boots its own server on a spare port with a throwaway data folder (no rig, no Chrome), the way
 * token-probe does, so it is safe in CI. It proves the spec's §3 promise — a desk without a team is
 * seated with no team tools and no mention of teams — from three directions at once: the seated tool
 * list (seatToolsFor), the extension's registration (deskwork.ts under DESKWORK_TEAM=off), and the
 * spawn route refusing a desk with no team.
 *
 * What this probe deliberately does NOT cover: a subagent doing real work and waking Waka with a
 * report. That needs a working model, which CI does not have — the same line assistant-smoke draws.
 * The spawn mechanism (run created, trace written, terminal state reached) IS covered when a bundled
 * pi is present, and skipped loudly when it is not.
 *
 * The worktree half proves the server's side of the worktree feature: the repo check at spawn (a
 * worktree spawn is accepted on a repo folder and refused outside one, in a sandbox, or in a repo
 * with no commits), the plan recorded in the run (branch deskwork/<runId> + absolute path), the
 * instruction block the subagent's task carries, and the module's read/cleanup surface — creating
 * the worktree itself stays the subagent's own act, so the probe simulates it with real git.
 */
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = process.env.KW_ROOT || path.resolve(import.meta.dirname, "../..");
const PORT = 9100 + (process.pid % 700);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), "dw-team-"));

let pass = 0;
let fail = 0;
const verdict = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  ok    ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ""}`); }
};

/* ---- the unit half: pure functions and the extension's gate, no server ---- */
const { validateTeam, worktreeBlock } = await import(path.join(ROOT, "server/team.js"));
const { seatToolsFor } = await import(path.join(ROOT, "server/agent.js"));

console.log("── unit: validation ──");
const goodTeam = { id: "eng", name: "Eng", description: "d", roles: [{ id: "arch", name: "Architect", prompt: "You design.", responsibilities: "design", model: null, thinking: "high" }] };
verdict("a well-formed team validates", validateTeam(goodTeam).ok === true);
verdict("a bad id is refused", validateTeam({ ...goodTeam, id: "BAD ID" }).ok === false);
verdict("an empty name is refused", validateTeam({ ...goodTeam, name: "" }).ok === false);
verdict("no roles is refused", validateTeam({ ...goodTeam, roles: [] }).ok === false);
verdict("a duplicate role id is refused", validateTeam({ ...goodTeam, roles: [{ id: "a", name: "A", prompt: "p" }, { id: "a", name: "B", prompt: "p" }] }).ok === false);
verdict("a role with no prompt is refused", validateTeam({ ...goodTeam, roles: [{ id: "a", name: "A", prompt: "" }] }).ok === false);
verdict("a malformed model is refused", validateTeam({ ...goodTeam, roles: [{ id: "a", name: "A", prompt: "p", model: "not-a-model" }] }).ok === false);
verdict("a bad thinking level is refused", validateTeam({ ...goodTeam, roles: [{ id: "a", name: "A", prompt: "p", thinking: "ultra" }] }).ok === false);
verdict("a null model/thinking is allowed (inherit)", validateTeam({ ...goodTeam, roles: [{ id: "a", name: "A", prompt: "p", model: null, thinking: null }] }).ok === true);

console.log("── unit: the tool-list gate (the §3 promise, first direction) ──");
const offTools = seatToolsFor(false);
const onTools = seatToolsFor(true);
verdict("a desk without a team is seated with no team tools", !offTools.includes("team_"), offTools);
verdict("a desk with a team gets all eight team tools", ["team_list", "team_save", "team_delete", "team_spawn", "team_status", "team_message", "team_abort", "team_trace"].every((t) => onTools.includes(t)));
verdict("the base tools survive the gate", ["read", "bash", "ask_user", "update_plan"].every((t) => offTools.includes(t)));

console.log("── unit: the extension's registration gate (the §3 promise, second direction) ──");
async function extensionToolsUnder(teamEnv) {
  process.env.DESKWORK_TEAM = teamEnv;
  process.env.DESKWORK_API = "http://127.0.0.1:1";
  process.env.DESKWORK_DESK = "probe-desk";
  process.env.DESKWORK_API_TOKEN = "t";
  const mod = await import(`${path.join(ROOT, "server/deskwork.ts")}?t=${teamEnv}-${Date.now()}`);
  const tools = [];
  let clauseHandler = false;
  mod.default({ registerTool: (t) => tools.push(t.name), registerCommand: () => {}, on: (ev) => { if (ev === "before_agent_start") clauseHandler = true; } });
  return { teamTools: tools.filter((t) => t.startsWith("team_")).length, clauseHandler };
}
const extOff = await extensionToolsUnder("off");
const extOn = await extensionToolsUnder("on");
verdict("the extension registers no team tools when off", extOff.teamTools === 0, `got ${extOff.teamTools}`);
verdict("the extension adds no clause when off", extOff.clauseHandler === false);
verdict("the extension registers all eight team tools when on", extOn.teamTools === 8, `got ${extOn.teamTools}`);
verdict("the extension adds the clause when on", extOn.clauseHandler === true);

console.log("── unit: the worktree module and the instruction block ──");
const wtMod = await import(path.join(ROOT, "server/worktree.js"));
const WTR = mkdtempSync(path.join(tmpdir(), "dw-wt-"));
const g = (args, cwd) => execFileSync("git", ["-c", "user.name=probe", "-c", "user.email=probe@example.com", ...args], { cwd, stdio: "pipe" }).toString();
const repoDir = path.join(WTR, "repo");
mkdirSync(repoDir, { recursive: true });
writeFileSync(path.join(repoDir, "a.txt"), "hello\n");
g(["init"], repoDir);
g(["add", "."], repoDir);
g(["commit", "-m", "first"], repoDir);
const repoInfo = await wtMod.repoAt(repoDir);
verdict("repoAt finds a repo with commits", !!repoInfo && repoInfo.hasCommits === true, JSON.stringify(repoInfo));
verdict("repoAt refuses a folder that is not a repo", (await wtMod.repoAt(WTR)) === null);
const emptyRepo = path.join(WTR, "empty-repo");
mkdirSync(emptyRepo, { recursive: true });
g(["init"], emptyRepo);
const emptyInfo = await wtMod.repoAt(emptyRepo);
verdict("repoAt reports a repo with no commits", !!emptyInfo && emptyInfo.hasCommits === false, JSON.stringify(emptyInfo));
/* The subagent's act, simulated with real git: the server never runs `worktree add`, but the
   module must see, remove and prune what the subagent creates. */
const wtPath = path.join(WTR, "wt");
g(["worktree", "add", "-b", "deskwork/test", wtPath, "HEAD"], repoDir);
const wts = await wtMod.listWorktrees(repoInfo.repo);
// git answers with the REAL path (/private/var on macOS); compare against the realpath, the same trap git.js warns about
verdict("listWorktrees sees the worktree the subagent created", wts.some((w) => w.path === realpathSync(wtPath) && w.branch === "deskwork/test"), JSON.stringify(wts));
const removed = await wtMod.removeWorktree(repoInfo.repo, wtPath);
verdict("removeWorktree removes it", removed.ok === true && !existsSync(wtPath), JSON.stringify(removed));
verdict("pruneWorktrees is ok", (await wtMod.pruneWorktrees(repoInfo.repo)).ok === true);
const block = worktreeBlock({ repo: "/some/repo", branch: "deskwork/r-1", path: "/some/run/worktree" });
verdict("the instruction block gives the exact command, branch and path", block.includes("git -C /some/repo worktree add -b deskwork/r-1 /some/run/worktree HEAD"), block.slice(0, 200));
verdict("the instruction block states the HEAD-only and never-push rules", /current HEAD/.test(block) && /never push/.test(block) && /report by naming the worktree path and the branch/.test(block));

/* ---- the API half: a real server on a throwaway folder ---- */
const env = { ...process.env, PORT: String(PORT), DESKWORK_DATA: DATA, DESKWORK_ALLOW_ANON: "1", DESKWORK_ASR_AUTOINSTALL: "0" };
const server = spawn(process.execPath, [path.join(ROOT, "server/server.js")], { env, cwd: DATA });
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

const waitFor = async (fn, ms = 10000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { if (await fn()) return true; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
};

async function call(method, route, body) {
  const url = new URL(route, BASE);
  const init = { method, signal: AbortSignal.timeout(15000) };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, body: json };
}

const finish = (code) => {
  server.kill("SIGTERM");
  try { rmSync(DATA, { recursive: true, force: true }); } catch { /* temp */ }
  try { rmSync(WTR, { recursive: true, force: true }); } catch { /* temp */ }
  if (fail && serverLog) console.log(`\n--- server log ---\n${serverLog.slice(-2000)}`);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : code);
};

try {
  const up = await waitFor(async () => (await fetch(`${BASE}/api/boot`)).status > 0);
  if (!up) { console.log("  FAIL  the probe server never came up"); fail++; finish(1); }

  const desk = (await call("POST", "/api/workspaces", { title: "team-probe" })).body?.id;
  verdict("a desk was created for the probe", !!desk, desk || "no id");

  console.log("── api: the library ──");
  verdict("the library starts empty", (await call("GET", "/api/teams")).body?.teams?.length === 0);
  const saved = await call("POST", "/api/teams/save", { team: goodTeam });
  verdict("a team saves", saved.status === 200 && saved.body?.team?.id === "eng", JSON.stringify(saved.body).slice(0, 120));
  verdict("the team lists", (await call("GET", "/api/teams")).body?.teams?.some((t) => t.id === "eng"));
  // the list carries each role's id + responsibilities (what team_list renders), not just a count
  const engListed = (await call("GET", "/api/teams")).body?.teams?.find((t) => t.id === "eng");
  verdict("the list carries each role's id and responsibilities", engListed?.roles?.[0]?.id === "arch" && engListed?.roles?.[0]?.responsibilities === "design", JSON.stringify(engListed?.roles?.[0]));
  verdict("the team reads back whole", (await call("GET", `/api/teams/get?id=eng`)).body?.team?.roles?.[0]?.prompt === "You design.");
  verdict("an invalid team is refused over the wire", (await call("POST", "/api/teams/save", { team: { id: "BAD", name: "", roles: [] } })).status === 400);

  console.log("── api: the desk toggle ──");
  const offAssignment = (await call("GET", `/api/team/desk?ws=${desk}`)).body?.team;
  verdict("a fresh desk has no team", offAssignment?.enabled === false && offAssignment?.id === null);
  // the bootstrap: the switch turns on with an empty library, so Waka is seated and can define the first team
  const bootAssignment = (await call("POST", `/api/team/desk?ws=${desk}`, { enabled: true })).body?.team;
  verdict("the switch turns on with no team (the bootstrap)", bootAssignment?.enabled === true && bootAssignment?.id === null, JSON.stringify(bootAssignment));
  verdict("enabling with a nonexistent team is refused", (await call("POST", `/api/team/desk?ws=${desk}`, { enabled: true, id: "ghost" })).status === 400);
  const onAssignment = (await call("POST", `/api/team/desk?ws=${desk}`, { enabled: true, id: "eng" })).body?.team;
  verdict("enabling with a real team works", onAssignment?.enabled === true && onAssignment?.id === "eng");
  const eff = (await call("GET", `/api/settings?ws=${desk}`)).body?.effective?.team;
  verdict("effective settings carry the team", eff?.enabled === true && eff?.id === "eng");

  console.log("── api: the interview bootstrap (team_save places the team at an on-with-no-team desk) ──");
  const desk2 = (await call("POST", "/api/workspaces", { title: "team-bootstrap" })).body?.id;
  await call("POST", `/api/team/desk?ws=${desk2}`, { enabled: true }); // on, no team — the state Waka runs the interview in
  verdict("a bootstrap desk is on with no team", (await call("GET", `/api/team/desk?ws=${desk2}`)).body?.team?.id === null);
  const refusedBoot = await call("POST", `/api/team/spawn?ws=${desk2}`, { roleId: "poet", task: "write" });
  verdict("spawning on an on-with-no-team desk is refused", refusedBoot.status === 400 && /no team yet/i.test(refusedBoot.body?.error || ""), JSON.stringify(refusedBoot.body).slice(0, 100));
  // saving without assign leaves the bootstrap desk alone
  await call("POST", `/api/teams/save?ws=${desk2}`, { team: { id: "writers", name: "Writers", roles: [{ id: "poet", name: "Poet", prompt: "You write." }] } });
  verdict("saving without assign does not place the team", (await call("GET", `/api/team/desk?ws=${desk2}`)).body?.team?.id === null);
  // the interview's output: save with assign places it at the desk
  const assignSave = await call("POST", `/api/teams/save?ws=${desk2}`, { team: { id: "writers", name: "Writers", roles: [{ id: "poet", name: "Poet", prompt: "You write." }] }, assign: true });
  verdict("team_save with assign places the team at the desk", assignSave.body?.assigned?.id === "writers" && (await call("GET", `/api/team/desk?ws=${desk2}`)).body?.team?.id === "writers", JSON.stringify(assignSave.body).slice(0, 120));
  // a desk that already has a team is not silently reassigned
  await call("POST", `/api/teams/save?ws=${desk2}`, { team: { id: "third", name: "Third", roles: [{ id: "y", name: "Y", prompt: "p" }] }, assign: true });
  verdict("assign on a desk that already has a team does not reassign", (await call("GET", `/api/team/desk?ws=${desk2}`)).body?.team?.id === "writers");

  console.log("── api: the off-state spawn refusal (the §3 promise, third direction) ──");
  await call("POST", `/api/team/desk?ws=${desk}`, { enabled: false, id: null });
  const refused = await call("POST", `/api/team/spawn?ws=${desk}`, { roleId: "arch", task: "do it" });
  verdict("spawning on a desk with the switch off is refused", refused.status === 400 && /switch off/i.test(refused.body?.error || ""), JSON.stringify(refused.body).slice(0, 120));
  await call("POST", `/api/team/desk?ws=${desk}`, { enabled: true, id: "eng" });

  console.log("── api: runs and traces ──");
  verdict("runs start empty", (await call("GET", `/api/team/runs?ws=${desk}`)).body?.runs?.length === 0);
  verdict("a trace of an unknown run is empty, not an error", (await call("GET", `/api/team/trace?ws=${desk}&runId=nope`)).body?.total === 0);
  verdict("messaging an unknown run reports, does not hang", (await call("POST", `/api/team/message?ws=${desk}`, { runId: "nope", text: "hi" })).status === 404);

  console.log("── api: worktree spawns ──");
  const wtSpawn = await call("POST", `/api/team/spawn?ws=${desk}`, { roleId: "arch", task: "work in a worktree", cwd: repoDir, worktree: true });
  const wtRun = wtSpawn.body?.run;
  verdict("a worktree spawn is accepted on a repo folder", wtSpawn.status === 200 && !!wtRun?.runId, JSON.stringify(wtSpawn.body).slice(0, 150));
  verdict("the run records the worktree plan (branch + path)", /^deskwork\//.test(wtRun?.worktree?.branch || "") && /\/worktree$/.test(wtRun?.worktree?.path || ""), JSON.stringify(wtRun?.worktree));
  if (wtRun?.runId) {
    const wtMeta = JSON.parse(readFileSync(path.join(DATA, "workspaces", desk, ".desk/team/runs", wtRun.runId, "meta.json"), "utf8"));
    verdict("the meta carries the repo behind the plan", !!wtMeta.worktree?.repo, JSON.stringify(wtMeta.worktree));
  }
  // the spawn itself leaves the main checkout alone: no worktree created, no branch switched
  const stOut = execFileSync("git", ["status", "--porcelain"], { cwd: repoDir }).toString();
  const brOut = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repoDir }).toString().trim();
  verdict("the spawn leaves the main checkout untouched", stOut === "" && brOut !== (wtRun?.worktree?.branch || ""), `status=${JSON.stringify(stOut)} branch=${brOut}`);
  const nonRepo = await call("POST", `/api/team/spawn?ws=${desk}`, { roleId: "arch", task: "x", cwd: WTR, worktree: true });
  verdict("a worktree spawn outside a repo is refused", nonRepo.status === 400 && /not inside a git repository/i.test(nonRepo.body?.error || ""), JSON.stringify(nonRepo.body).slice(0, 150));
  const sandboxWt = await call("POST", `/api/team/spawn?ws=${desk}`, { roleId: "arch", task: "x", cwd: "sandbox", worktree: true });
  verdict("a worktree spawn in a sandbox is refused", sandboxWt.status === 400, JSON.stringify(sandboxWt.body).slice(0, 120));
  const noCommitDir = mkdtempSync(path.join(tmpdir(), "dw-wt-empty-"));
  execFileSync("git", ["init"], { cwd: noCommitDir, stdio: "pipe" });
  const noCommit = await call("POST", `/api/team/spawn?ws=${desk}`, { roleId: "arch", task: "x", cwd: noCommitDir, worktree: true });
  verdict("a worktree spawn in a repo with no commits is refused", noCommit.status === 400 && /no commits/i.test(noCommit.body?.error || ""), JSON.stringify(noCommit.body).slice(0, 150));
  const plainSpawn = await call("POST", `/api/team/spawn?ws=${desk}`, { roleId: "arch", task: "direct", cwd: repoDir });
  verdict("a plain spawn on the repo carries no worktree", plainSpawn.status === 200 && plainSpawn.body?.run?.worktree === null, JSON.stringify(plainSpawn.body?.run?.worktree));
  for (const rid of [wtRun?.runId, plainSpawn.body?.run?.runId]) if (rid) await call("POST", `/api/team/abort?ws=${desk}`, { runId: rid });

  console.log("── api: delete clears the assignment ──");
  await call("POST", "/api/teams/delete", { id: "eng" });
  const afterDelete = (await call("GET", `/api/team/desk?ws=${desk}`)).body?.team;
  verdict("deleting the team turns the desk off", afterDelete?.enabled === false && afterDelete?.id === null);

  console.log("── api: the spawn mechanism (needs a bundled pi; skipped loudly without one) ──");
  const bundledPi = existsSync(path.join(ROOT, "vendor/pi/dist/bundle/cli.js"));
  if (!bundledPi) {
    console.log("  skip  no bundled pi — the spawn/wake mechanism is not exercised here (run assistant-smoke for the runtime)");
  } else {
    await call("POST", "/api/teams/save", { team: goodTeam });
    await call("POST", `/api/team/desk?ws=${desk}`, { enabled: true, id: "eng" });
    const spawned = await call("POST", `/api/team/spawn?ws=${desk}`, { roleId: "arch", task: "Say hello.", cwd: "sandbox" });
    const runId = spawned.body?.run?.runId;
    verdict("a spawn creates a run", spawned.status === 200 && !!runId, JSON.stringify(spawned.body).slice(0, 120));
    if (runId) {
      // the run reaches a terminal state on its own (failed without a model is fine — the mechanism is the subject)
      let final = null;
      await waitFor(async () => {
        const r = (await call("GET", `/api/team/runs?ws=${desk}&runId=${runId}`)).body?.runs?.[0];
        if (r && r.status !== "running") { final = r; return true; }
        return false;
      }, 20000);
      verdict("the run reaches a terminal state", !!final && ["done", "failed", "aborted", "interrupted"].includes(final.status), final?.status || "still running");
      const trace = (await call("GET", `/api/team/trace?ws=${desk}&runId=${runId}&tail=50`)).body;
      verdict("the trace recorded the task", (trace?.entries || []).some((e) => e.t === "you" && /Say hello/.test(e.text || "")));
      verdict("the run folder holds meta + trace + sessions", existsSync(path.join(DATA, "workspaces", desk, ".desk/team/runs", runId, "meta.json")) && existsSync(path.join(DATA, "workspaces", desk, ".desk/team/runs", runId, "trace.jsonl")));
    }
  }

  finish(0);
} catch (e) {
  console.error("  FAIL  probe error:", e.message);
  fail++;
  finish(1);
}