/* ---------------- the worktree door: reads, cleanup, and nothing else ----------------
   The Team feature lets Waka spawn a subagent that works in an isolated git worktree instead of on
   the repo's current branch. The split of labour is deliberate:

   - CREATING the worktree is the SUBAGENT's act. The server never runs `git worktree add`: it hands
     the subagent the branch name and the absolute path to use (server/team.js builds the instruction
     block from the plan recorded in the run's meta), and the subagent — which has bash and is inside
     the repo — creates it itself. That keeps the repo's history out of the server's hands entirely
     and matches how a human would do it from a terminal.
   - This module is the server's half: a READ-ONLY repo check at spawn time (so Waka gets an
     immediate "this is not a repo" instead of a subagent failing later), a read of which worktrees
     exist (so the activity strip can show the real branch), and the CLEANUP path (fireDesk removes
     a desk's worktrees best-effort before deleting the run folders, or the repo's .git would be
     left holding worktree metadata for folders that no longer exist).

   It is a separate module from server/git.js on purpose. git.js is the Δ panel's two doors — four
   read commands and four write commands (add, restore, commit, push), and its header promises the
   write door is those four words "and nothing else". Widening that door to worktree verbs would
   break a stated invariant for a feature that lives somewhere else. So this file has its own
   allowlist, its own small surface, and the same habits: --no-optional-locks on every read,
   GIT_TERMINAL_PROMPT=0 so a remote can never make git hang, and no path from any read to any write.

   Paths: a desk's repo is usually a folder symlink on the desk, so every entry point realpath's its
   input first — the same lesson git.js learned the hard way (/tmp is /private/tmp on macOS, and an
   unrealsolved prefix silently matches nothing). */
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

/* Two doors again, both small. Reads: rev-parse (is this a repo, does it have commits) and
   `worktree list` (what exists). Writes: `worktree remove` and `worktree prune` — cleanup only.
   `worktree add` is deliberately absent: creation belongs to the subagent, and an allowlist with an
   entry nobody on the server side uses is an allowlist with a hole in it. */
const READ_ONLY = new Set(["rev-parse", "worktree"]);
const WRITE = new Set(["remove", "prune"]); // subcommands of `git worktree`

function gitRead(cwd, args, { timeout = 8000 } = {}) {
  const sub = args[0];
  const ok = sub === "rev-parse" || (sub === "worktree" && args[1] === "list");
  if (!READ_ONLY.has(sub) || !ok) {
    return Promise.reject(new Error(`DeskWork will not run "git ${args.join(" ")}" — the worktree module only reads (rev-parse, worktree list)`));
  }
  return execFileP(
    "git",
    ["--no-optional-locks", "--literal-pathspecs", "-C", cwd, ...args],
    {
      timeout,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_ADVICE: "0" },
    },
  ).then((r) => ({ out: r.stdout, code: 0 }));
}

function gitWrite(cwd, args, { timeout = 20000 } = {}) {
  if (!WRITE.has(args[0])) {
    return Promise.reject(new Error(`DeskWork will not run "git worktree ${args[0]}" — the worktree module cleans up with remove and prune, and nothing else`));
  }
  return execFileP(
    "git",
    ["--literal-pathspecs", "-c", "color.status=false", "-C", cwd, "worktree", ...args],
    {
      timeout,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_ADVICE: "0" },
    },
  ).then((r) => ({ out: r.stdout || "", err: r.stderr || "", code: 0 }));
}

/* Is this folder inside a git repository, and does that repository have any commits?
   Answers { repo, hasCommits } or null for "not a repo / no git on this machine". The realpath is
   the same lesson git.js repoOf() learned: a desk folder is often a symlink, and comparing an
   unrealsolved path against git's own answers silently matches nothing. */
export async function repoAt(dir) {
  const real = await fs.realpath(dir).catch(() => null);
  if (!real) return null;
  let root = "";
  try {
    root = (await gitRead(real, ["rev-parse", "--show-toplevel"])).out.trim();
  } catch {
    return null;
  }
  if (!root) return null;
  const realRoot = await fs.realpath(root).catch(() => root);
  const head = await gitRead(realRoot, ["rev-parse", "-q", "--verify", "HEAD"]).catch(() => null);
  const sha = (head?.out || "").trim();
  return { repo: realRoot, hasCommits: !!sha, head: sha || null };
}

/* What worktrees this repository actually has — the truth on disk, not what a run's meta planned.
   Porcelain format: one record per worktree, `worktree <path>`, `HEAD <sha>`, `branch refs/heads/<name>`. */
export async function listWorktrees(root) {
  let out = "";
  try {
    out = (await gitRead(root, ["worktree", "list", "--porcelain"])).out;
  } catch {
    return [];
  }
  const out2 = [];
  let cur = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) { cur = { path: line.slice(9).trim(), branch: null, sha: null }; out2.push(cur); }
    else if (cur && line.startsWith("HEAD ")) cur.sha = line.slice(5).trim();
    else if (cur && line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
  }
  return out2;
}

/* Cleanup, best-effort: fireDesk deletes .desk/team/, and a worktree whose folder is deleted but
   whose metadata still lives in the repo's .git/worktrees is a broken record the human will meet
   later. --force because a subagent's worktree is dirty by definition when it is removed. */
export async function removeWorktree(root, wtPath) {
  try {
    await gitWrite(root, ["remove", "--force", wtPath]);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e).slice(0, 200) };
  }
}

/* Sweep the leftovers: any worktree record whose folder is gone. Cheap, idempotent, and the safety
   net under removeWorktree when a folder was already deleted by hand. */
export async function pruneWorktrees(root) {
  try {
    await gitWrite(root, ["prune"]);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e).slice(0, 200) };
  }
}

export const __test = { READ_ONLY, WRITE, gitRead, gitWrite };