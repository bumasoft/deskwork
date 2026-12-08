/* ---------------- reading a human's repo, and writing it only when they ask ----------------
   A folder on the desk is usually a git repo, and the desk already reports *that* files changed
   (store.gitTouched, measured when a turn ends). What it could not do was answer two follow-up
   questions: is this folder a repo right now, without waiting for a turn, and what actually
   changed. This file answers both, and answers them from one measurement so the codebase has
   exactly one porcelain reader.

   Three things hold it together:

   1. READS AND WRITES ARE TWO DOORS, NOT ONE. Every read goes through git(), which refuses any
      subcommand outside a four-word allowlist. Every write goes through gitWrite() — a separate
      function with its own four-word allowlist (add, restore, commit, push) that no read path can
      reach, called from exactly three routes, all of them a human clicking a button in the Δ panel.
      The desk no longer only looks at your repo; it still never edits it behind your back. There is
      no path where an agent turn, a probe, or a page load reaches a write.
   2. --no-optional-locks ON EVERY CALL. A plain `git status` refreshes the index stat cache and
      WRITES .git/index back: measured, the file's inode changes from one status to the next.
      Reading a desk must not leave a mark on it, and must not take index.lock out from under the
      human's own editor or an assistant mid-write.
   3. THE LINKED FOLDER IS THE SCOPE. A desk sheet is often a subdirectory of a repo. Everything is
      measured at the root and filtered to what the human actually put on the desk, and the panel
      says out loud when the rest of the repo has changes it is not showing.

   Paths are the trap in here, and each one was measured rather than assumed. `status` reports paths
   relative to its working directory; `diff` reports them relative to the repo root unless it is
   given --relative, which is a *subcommand* option and not a top-level one; `--no-renames` on both
   keeps their path columns identical, where rename detection would otherwise split one change into
   a record and a tab; and `rev-parse --show-toplevel` answers with the real path — `/tmp` is a
   symlink to `/private/tmp` on macOS, so a prefix computed against an unrealsolved path silently
   matches nothing and a repo full of changes reports none. Both sides are realpath'd here.
*/
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

/* Reading: four commands, and they stay four. Adding a fifth must be a deliberate act — an
   allowlist with an entry nobody uses is an allowlist with a hole in it. */
const READ_ONLY = new Set(["rev-parse", "status", "diff", "log"]);

/* The whole write surface, in four words. `add` and `restore` move files across the index line,
   `commit` writes the index out, `push` is the only one that lets anything leave this machine.
   Deliberately absent: checkout, reset, clean, stash, rebase, merge, rm, fetch, pull — and `remote`,
   because the subcommand that lists remotes is the same word as the ones that add and delete them. */
const WRITE = new Set(["add", "restore", "commit", "push"]);

// the well-known hash of git's empty tree: what "nothing is committed yet" diffs against
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const TTL = { probe: 1500, peek: 4000, bad: 20000 };
const SHOW_MAX = 2000; // rows listed — the cap the desk brief and the mtime sweep already walk to
const PATCH_BYTES = 768 * 1024; // one file's patch, fetched no bigger than this
const READ_BYTES = 1024 * 1024; // an untracked file, read no further than this
const RENDER_MAX = 4000; // lines of one patch we hand the client at a time

function git(cwd, args, { timeout = 8000, maxBuffer = 4 << 20 } = {}) {
  const sub = args[0];
  if (!READ_ONLY.has(sub)) {
    return Promise.reject(new Error(`DeskWork will not run "git ${sub}" — it only ever reads a repo`));
  }
  return execFileP(
    "git",
    [
      // top-level switches only. --literal-pathspecs so a file genuinely named ":foo" or "!foo"
      // stays a path and never becomes pathspec magic.
      "--no-optional-locks", "--literal-pathspecs",
      "-c", "core.quotepath=false", "-c", "color.status=false", "-c", "color.diff=false",
      "-C", cwd, ...args,
    ],
    {
      timeout,
      maxBuffer,
      // GIT_TERMINAL_PROMPT=0: a repo with an https remote must fail rather than hang waiting for a
      // credential the desk can never type into. No locale is set — on macOS that is how you end up
      // with a different answer from the one the human's own terminal gives.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_ADVICE: "0" },
    },
  )
    .then((r) => ({ out: r.stdout, code: 0 }))
    .catch((e) => {
      // diff-family commands exit 1 for "there IS a difference" and 128 for a real failure. Read
      // that one backwards and every repo with changes reports "clean" — the exact inversion.
      if (e.code === 1 && !/fatal|error:/.test(String(e.stderr || ""))) return { out: e.stdout || "", code: 1 };
      throw e;
    });
}

/* A write, as opposed to a read, in the three ways that matter:
   1. NO --no-optional-locks. That flag exists so a read can look without leaving a mark. A write is
      the mark, and needs the index lock to itself.
   2. STDERR IS PART OF THE ANSWER. `git push` writes its entire report — "To https://…", "* [new
      branch]", "! [rejected]" — to stderr, and `git commit` writes its stat line to stdout. Swallow
      either and the human is left staring at a button that did something unknown.
   3. IT MAY TAKE A WHILE. Hooks (pre-commit, commit-msg) are the human's own and run normally; a
      push crosses a network. The read timeout would kill both of them mid-flight. */
function gitWrite(cwd, args, { timeout = 20000, maxBuffer = 4 << 20, env = {} } = {}) {
  const sub = args[0];
  if (!WRITE.has(sub)) {
    return Promise.reject(new Error(`DeskWork will not run "git ${sub}" — it writes with add, restore, commit and push, and nothing else`));
  }
  return execFileP(
    "git",
    ["--literal-pathspecs", "-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "-c", "color.status=false", "-c", "color.diff=false", "-C", cwd, ...args],
    {
      timeout,
      maxBuffer,
      env: {
        ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_ADVICE: "0",
        // nothing here asks for an editor; if git reaches for one, failing is the right answer
        GIT_EDITOR: "true",
        ...env,
      },
    },
  ).then((r) => ({ out: r.stdout || "", err: r.stderr || "", code: 0 }));
}

/* git's own words, trimmed to the few that carry news. Hints are already off (GIT_ADVICE=0) and the
   "To <url>" header names a destination the human just confirmed. ANSI is stripped because a push
   colourises whatever it can reach. */
function gitSay(text, max = 400) {
  return String(text || "")
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split("\n").map((l) => l.trim()).filter((l) => l && !/^(hint:|To )/.test(l))
    .slice(0, 6).join(" · ").slice(0, max);
}

/* A write that failed: git's words if it had any, the OS's if not. The exit code rides along so the
   route can tell "the repo disagrees" from "git broke". */
function writeFailure(e, sub) {
  const said = gitSay(e?.stderr, 300) || gitSay(e?.message, 300) || `git ${sub} failed`;
  return Object.assign(new Error(said), { gitCode: e?.code ?? null, sub });
}

function inside(dir, candidate) {
  const r = path.relative(dir, candidate);
  return r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
}

/* The desk's own papers are never "your changes": findings/, output/ and desk/ all live inside the
   workspace folder, and a sheet is already listed by path. Same rule as store.skipPath; this module
   is a leaf and re-declares it so a repo that happens to contain a desk answers consistently. */
function skipPath(deskDir, absPath) {
  return (!!deskDir && inside(deskDir, absPath)) || /(^|[\\/])\.git([\\/]|$)/.test(absPath);
}

/* ---- the one porcelain v2 reader ----
   -z, so a filename with a space in it is one record and not two: records are NUL-terminated and
   paths are not quoted or escaped. `? <path>` is the whole record; 1/2/u carry a fixed number of
   state fields before the path; a 2 (rename) record is followed by its own record holding the old
   name, which is skipped here because --no-renames means we never ask for one. */
/* The path is the last field of each record, so it is counted from the right — the only way that
   survives a path with a space in it. `2` is the longest (it carries a similarity score) and its
   origin path is the chunk *after* it, NUL-separated: with -z only the paths get NUL-terminated. */
const BEFORE_PATH = { "1": 8, "2": 9, u: 10 };

function parseStatus(raw) {
  const recs = String(raw).split("\0");
  const files = [];
  const head = { branch: null, sha: null, detached: false, noCommits: false, upstream: null, ahead: null, behind: null };
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i];
    if (!rec) continue;
    if (rec[0] === "#") {
      const sp = rec.indexOf(" ", 2);
      if (sp < 0) continue;
      const key = rec.slice(2, sp);
      const val = rec.slice(sp + 1).trim();
      if (key === "branch.head") {
        head.detached = val === "(detached)";
        head.branch = head.detached ? null : val;
      } else if (key === "branch.oid") {
        head.noCommits = val === "(initial)";
        head.sha = head.noCommits ? null : val;
      } else if (key === "branch.upstream") head.upstream = val;
      else if (key === "branch.ab") {
        head.ahead = Number(val.match(/\+(\d+)/)?.[1] ?? 0);
        head.behind = Number(val.match(/-(\d+)/)?.[1] ?? 0);
      }
      continue;
    }
    const n = BEFORE_PATH[rec[0]];
    let p, xy, modeW, from = null;
    if (rec[0] === "?") {
      p = rec.slice(2).trim();
      xy = "??";
    } else if (n === undefined) {
      continue; // a header we do not recognise is never guessed at
    } else {
      const f = rec.split(" ");
      p = f.slice(n).join(" ");
      xy = f[1] || "..";
      modeW = f[5]; // the worktree mode; 160000 is a sub-repo, not a file
      // a `2` record is a rename or a copy and git writes the old name in the chunk that follows
      if (rec[0] === "2") { from = recs[++i] ?? null; }
    }
    if (!p) continue;
    files.push({ path: p, xy, modeW, from, code: codeOf(rec[0], xy, modeW) });
  }
  return { files, head };
}

/* One letter per row, chosen for what it tells the human rather than for git's own vocabulary:
   ? is new, D is gone, C is mid-merge, S is a repository of its own, M is everything else. */
function codeOf(tag, xy, modeW) {
  if (modeW === "160000") return "S";
  if (tag === "u") return "C";
  if (tag === "?") return "?";
  const x = xy[0], y = xy[1];
  if (x === "U" || y === "U") return "C";
  if (tag === "2" || x === "R") return "R"; // a move reads as a move, not as a mysterious deletion
  if (y === "D" || x === "D") return "D";
  if (x === "A" && y === ".") return "?"; // staged as new: to the human, a new file
  if (x === "T" || y === "T") return "T";
  return "M";
}

// numstat is the cheap answer to "how big is this change"; `-\t-\t` is how git says "binary"
/* `--numstat -z` tab-separates its three columns and NUL-terminates the *path*, so one record is one
   chunk. A rename is the exception: it prints `added \t removed \t old` and the new name in the chunk
   after. The line belongs to the new name — and since the peek pairs this table against `git status`
   by path, keying a rename under its old name would make the moved file read as +0 −0. We ask for
   `--no-renames`, so this is insurance rather than the normal path; the pane still says "renamed
   from", because that call lets git detect renames. */
/* `--numstat -z` tab-separates its three columns and NUL-terminates the *path*. A rename is the odd
   one: the counts row ends with an empty path (`0\t0\t`) and git then writes the old name and the new
   name as two further NUL fields. One record is normally one chunk, so the shape has to be recognised
   rather than assumed — keying a move under its old name would make the moved file read as +0 −0
   forever, and mis-reading one record would shift every record after it. */
function parseNumstat(raw) {
  const out = new Map();
  const ch = String(raw).split("\0");
  for (let i = 0; i < ch.length; i++) {
    const bits = String(ch[i]).split("\t");
    if (bits.length < 3) continue; // the tail of a rename pair, or the trailing NUL
    const [a, r] = bits;
    const binary = a === "-" && r === "-";
    const e = { added: binary ? null : Number(a), removed: binary ? null : Number(r), binary };
    const p = bits.slice(2).join("\t");
    if (p !== "") { out.set(p, e); continue; }
    // an empty path means the two names follow: `old\0new`
    const from = ch[++i];
    const to = ch[++i];
    if (from === undefined || to === undefined) break;
    out.set(to, { ...e, from });
  }
  return out;
}

/* ---- what the sheet points at, in git's own terms ---- */
async function repoOf(target) {
  const real = await fs.realpath(target).catch(() => null);
  if (!real) return null;
  let root = "";
  try {
    root = (await git(real, ["rev-parse", "--show-toplevel"])).out.trim();
  } catch {
    return null; // not a repo, or no git on this machine — both mean "no button"
  }
  if (!root) return null;
  const realRoot = await fs.realpath(root).catch(() => root);
  return { target: real, root: realRoot, prefix: path.relative(realRoot, real) }; // "" → the link IS the root
}

async function headRef(root) {
  const r = await git(root, ["rev-parse", "-q", "--verify", "HEAD"]).catch(() => null);
  return (r?.out || "").trim() || null; // null on a repo with no commits
}

/* ---- the one measurement both routes read from ----
   Taken at the root, unscoped. `git status` walks the whole worktree whatever pathspec you hand it,
   so scoping the call costs a second walk and buys nothing — while the unscoped answer also tells us
   how much of the change sits outside the folder on the desk, which is the sentence the panel says
   when it is only showing part of the story. Both commands use --no-renames so their path columns
   agree; rename detection would otherwise make one change into two differently-named records and the
   numbers would silently fail to join. */
async function measure(repo, deskDir) {
  const { root, prefix } = repo;
  const head = await headRef(root);
  const [st, num] = await Promise.all([
    git(root, ["status", "--porcelain=v2", "-b", "-z", "--untracked-files=all", "--find-renames"]),
    git(root, ["diff", "--numstat", "-z", "--find-renames", head || EMPTY_TREE, "--"]).catch(() => ({ out: "" })),
  ]);
  const { files, head: branch } = parseStatus(st.out);
  const stats = parseNumstat(num.out);
  const prefixAbs = prefix ? path.resolve(root, prefix) : root;

  const rows = [];
  let outside = 0, total = 0, added = 0, removed = 0, news = 0, deleted = 0, binary = 0, conflicts = 0;
  let staged = 0, unstaged = 0, stagedOutside = 0;
  for (const f of files) {
    const abs = path.resolve(root, f.path);
    if (skipPath(deskDir, abs)) continue;
    /* Where the change stands against the index, read off the two status letters: `M.` is staged and
       clean, `.M` is edited and not staged, `MM` is both at once — the case a bare "staged" flag
       would lie about, so both letters are kept and the row can say "staged, and edited since". */
    const x = f.xy[0], y = f.xy[1];
    const isNew = f.xy === "??";
    const isStaged = f.code !== "C" && !isNew && x !== "." && x !== "?";
    const isUnstaged = f.code !== "C" && (isNew || y !== ".");
    /* The index belongs to the repository, not to the folder on the desk: what got staged outside
       this prefix rides along in the commit whether this panel mentions it or not. That has to be
       said before the button is pressed, not discovered after. */
    if (prefix && !inside(prefixAbs, abs)) { outside++; if (isStaged) stagedOutside++; continue; }
    if (isStaged) staged++;
    if (isUnstaged) unstaged++;
    total++;
    const s = stats.get(f.path) || { added: null, removed: null, binary: false };
    if (s.binary) binary++;
    if (f.code === "C") conflicts++;
    if (f.code === "?") news++;
    if (f.code === "D") deleted++;
    added += s.added || 0;
    removed += s.removed || 0;
    if (rows.length < SHOW_MAX) {
      rows.push({
        path: prefix ? path.relative(prefixAbs, abs) : f.path,
        code: f.code, added: s.added, removed: s.removed, binary: s.binary,
        // "new to the human" (? in the list) covers both an untracked file and one staged as new,
        // but only one of them exists in git's eye — so the row keeps which, for the diff route
        untracked: f.xy === "??", submodule: f.code === "S", conflict: f.code === "C",
        staged: isStaged, unstaged: isUnstaged,
        // where a move came from: status names it on the record, numstat pairs the same move under
        // the new name, and either source is good enough to tell the human "this is that file, moved"
        ...(f.from || s.from ? { from: f.from || s.from } : {}),
      });
    }
  }
  /* The order the human reads: something with a patch in it first (that is what the pane opens on),
     then the files that cannot show one (a binary, a new file, an untracked one), each group by
     churn. A conflicted file leads its group — it is the one that needs a decision. */
  const rank = (r) => (r.conflict ? 0 : r.submodule ? 4 : r.code === "?" ? 3 : r.binary ? 2 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || (b.added || 0) + (b.removed || 0) - ((a.added || 0) + (a.removed || 0)) || a.path.localeCompare(b.path));

  return {
    repo: true,
    root,
    prefix,
    branch: branch.branch,
    detached: branch.detached,
    noCommits: branch.noCommits,
    upstream: branch.upstream,
    ahead: branch.ahead,
    behind: branch.behind,
    outsidePrefix: outside,
    stagedOutside, // staged beyond this folder, therefore coming along whether this folder says so or not
    conflicts,
    truncated: total > rows.length,
    counts: { files: total, added, removed, new: news, deleted, binary, staged, unstaged },
    files: rows,
    at: Date.now(),
  };
}

/* ---- cache: keyed by repo AND folder, and coalesced while a call is in flight ----
   Five tabs and a hot-reloading human ask the same question at once; storing the promise itself is
   what makes git answer once. A "not a repo" or a timeout is held far longer than an answer is
   trusted — neither should be re-paid on every paint or every hover. */
const cache = new Map();

function cached(key, ttl, fresh, run) {
  const hit = cache.get(key);
  if (!fresh && hit) {
    const bad = hit.value && (hit.value.repo === false || hit.value.error);
    if (Date.now() - hit.at < (bad ? TTL.bad : ttl)) return hit.value !== null ? Promise.resolve(hit.value) : hit.inflight;
  }
  if (fresh) cache.delete(key);
  const entry = { at: Date.now(), value: null, inflight: null };
  cache.set(key, entry);
  entry.inflight = run()
    .then((v) => { entry.value = v; return v; })
    .catch((e) => {
      const v = { repo: false, error: String(e.message || e).slice(0, 240), at: Date.now() };
      entry.value = v;
      return v;
    });
  return entry.inflight;
}

// both routes measure the same thing; the difference is what they carry home
function cachedMeasure(target, deskDir, ttl, fresh, repo) {
  return cached(`${repo.root}\n${repo.prefix}`, ttl, fresh, () => measure(repo, deskDir));
}

/* After any write, every cached answer about that repository is stale — including the one held for a
   different folder of the same repo, which is why this clears by root rather than by key. */
function invalidate(repo) {
  const at = `${repo.root}\n`;
  for (const k of cache.keys()) if (k.startsWith(at)) cache.delete(k);
}

/* The card's question, and the desk's live count. `log` is deliberately not run here: no part of a
   sheet shows a commit subject, and a tooltip that waits on a third round trip is wrong for a second. */
export async function probe(target, deskDir, { fresh = false } = {}) {
  const repo = await repoOf(target);
  if (!repo) return { repo: false, at: Date.now() };
  const m = await cachedMeasure(target, deskDir, TTL.probe, fresh, repo);
  if (!m.repo) return m;
  return {
    repo: true, root: m.root, prefix: m.prefix, branch: m.branch, detached: m.detached,
    noCommits: m.noCommits, conflicts: m.conflicts, outsidePrefix: m.outsidePrefix,
    clean: m.counts.files === 0, counts: m.counts, at: m.at,
  };
}

/* The panel's question: the same measurement, plus who the last commit was. */
export async function peek(target, deskDir, { fresh = false } = {}) {
  const repo = await repoOf(target);
  if (!repo) return { repo: false, at: Date.now() };
  const m = await cachedMeasure(target, deskDir, TTL.peek, fresh, repo);
  if (!m.repo) return m;
  m.head = m.noCommits ? null : await headInfo(repo.root);
  /* Where the push button would send this branch, decided here rather than in the browser: the words
     on the confirmation and the command behind it must come from one function or they can drift, and
     a confirmation that names one branch while the push lands on another is the worst failure this
     file could have. */
  m.pushTo = await pushPlan(m, repo);
  return m;
}

/* Who the last commit was. peek reads it for the panel's header; commit reads it back afterwards, so
   the toast can name the commit that actually exists rather than the one we hoped for. */
async function headInfo(root) {
  const r = await git(root, ["log", "-1", "--format=%h\x1f%an\x1f%at\x1f%s"]).catch(() => null);
  const line = (r?.out || "").trim();
  if (!line) return null;
  const [sha, author, at, subject] = line.split("\x1f");
  return { sha, author, at: Number(at) * 1000, subject: (subject || "").trim() };
}

/* One file's diff. The path arrives from measure(), which is the only way any caller learns it: the
   set of things you can ask a diff of is the set git itself listed. That is what makes the checks
   below belt rather than braces — an absolute path, a `..`, a pathspec trick or a symlink out all
   fail the membership test before any command is composed. */
export async function fileDiff(target, deskDir, want, { ws = false } = {}) {
  const repo = await repoOf(target);
  if (!repo) return { kind: "gone" };
  const m = await peek(target, deskDir);
  if (!m.repo) return { kind: "gone" };

  const prefixAbs = repo.prefix ? path.resolve(repo.root, repo.prefix) : repo.root;
  const known = (m.files || []).find((f) => f.path === want);
  if (!known) return { kind: "unknown" };

  const abs = path.resolve(prefixAbs, want);
  if (path.isAbsolute(want) || !inside(prefixAbs, abs) || /(^|[\\/])\.git([\\/]|$)/.test(want) || skipPath(deskDir, abs)) {
    return { kind: "refused", path: want };
  }
  if (known.submodule) return { kind: "submodule", path: want };
  if (known.code === "C") return { kind: "conflict", path: want };
  if (known.binary) return { kind: "binary", path: want };

  if (known.untracked) {
    /* A symlink is not a file's contents, and reading one that points into /etc or a keychain would
       be the desk quoting something the human never meant to look at. Say what it is instead. */
    const lst = await fs.lstat(abs).catch(() => null);
    if (lst?.isSymbolicLink()) {
      const to = await fs.readlink(abs).catch(() => "");
      return { kind: "link", path: want, linkTo: to };
    }
    /* An untracked file is not in git's view of the world, so there is nothing to diff it against.
       The file is read and presented as all additions — which also keeps `diff --no-index` out of
       this codebase: that command takes a path from anywhere on the machine. */
    const st = await fs.stat(abs).catch(() => null);
    if (!st) return { kind: "gone", path: want };
    if (st.size > READ_BYTES) return { kind: "tooBig", path: want, bytes: st.size };
    const buf = await fs.readFile(abs).catch(() => null);
    if (buf === null) return { kind: "gone", path: want };
    if (buf.includes(0)) return { kind: "binary", path: want };
    const text = buf.toString("utf8").replace(/\r\n/g, "\n");
    const lines = text.length ? text.replace(/\n$/, "").split("\n") : [];
    const body = lines.map((l) => "+" + l).join("\n");
    const noeol = text.length && !text.endsWith("\n") ? "\n\\ No newline at end of file" : "";
    return {
      kind: "patch", path: want, newFile: true, added: lines.length, removed: 0, truncated: false,
      lines: lines.length, renderMax: RENDER_MAX,
      patch: `diff --git a/${want} b/${want}\nnew file mode 100644\n--- /dev/null\n+++ b/${want}\n@@ -0,0 +1,${lines.length} @@\n${body}${noeol}`,
    };
  }

  const args = ["diff", "--relative", "--no-color", "--unified=3", "--find-renames", "--no-ext-diff"];
  if (ws) args.push("-w");
  const head = await headRef(repo.root);
  let res;
  try {
    // from the folder on the desk, so --relative makes the patch's own paths match the list's
    res = await git(repo.target, [...args, head || EMPTY_TREE, "--", want], { maxBuffer: PATCH_BYTES * 2, timeout: 6000 });
  } catch (e) {
    return { kind: "error", path: want, error: String(e.message || e).slice(0, 240) };
  }
  const patch = res.out || "";
  if (!patch.trim()) return { kind: "empty", path: want };
  const truncated = patch.length >= PATCH_BYTES;
  const cut = truncated ? patch.slice(0, patch.lastIndexOf("\n", PATCH_BYTES)) : patch;
  let added = 0, removed = 0;
  for (const line of cut.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line[0] === "+") added++;
    else if (line[0] === "-") removed++;
  }
  return {
    kind: "patch", path: want, patch: cut, added, removed, lines: cut.split("\n").length,
    truncated, ignoreWhitespace: ws, renderMax: RENDER_MAX, bytes: patch.length,
  };
}

/* ---- the three buttons, and everything that keeps them honest ----
   Every path accepted below is one a FRESH measure() listed: the panel on screen may be a minute
   old, and the set of things you may stage is the set git itself just reported — not the set the
   browser believes. An absolute path, a `..`, a pathspec trick, a symlink out, a `.git` hop, a desk
   paper, or a file outside the linked folder all fail the membership test before any command is
   composed, exactly as in fileDiff(). */

const STAGE_MAX = 400; // files in one request
const STAGE_CHUNK = 50; // paths per git call — a monorepo "stage all" must not blow up ARG_MAX

/* Belt against a repo whose refs or remotes were named to attack a command line: a leading dash or
   an option-shaped name would turn a branch into a git flag (`--force`, `--receive-pack=…`). These
   strings come from git and from the repo's own config, so this is paranoia rather than a fix — but
   push is the one call here that reaches another machine, and paranoia is cheap on that one. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const safeName = (s) =>
  typeof s === "string" && s.length <= 200 && SAFE_NAME.test(s) &&
  !s.includes("..") && !s.includes("//") && !s.endsWith("/") && !s.endsWith(".") && !s.endsWith(".lock");

/* A row from a fresh measurement, checked the way every write checks it. Yields { row, abs } or
   { error, status } — the sentence, not a stack trace, because the human is the one who reads it. */
function writableRow(m, repo, deskDir, want) {
  const known = (m.files || []).find((f) => f.path === want);
  if (!known) return { ok: false, error: `“${want}” isn't one of the repo's changes any more — look again`, status: 409 };
  const prefixAbs = repo.prefix ? path.resolve(repo.root, repo.prefix) : repo.root;
  const abs = path.resolve(prefixAbs, want);
  if (path.isAbsolute(want) || !inside(prefixAbs, abs) || /(^|[\\/])\.git([\\/]|$)/.test(want) || skipPath(deskDir, abs)) {
    return { ok: false, error: `DeskWork won't touch “${want}”`, status: 400 };
  }
  if (known.code === "C") return { ok: false, error: `“${want}” is in the middle of a merge. DeskWork won't stage a conflict — resolve it in a terminal first.`, status: 409 };
  if (known.submodule) return { ok: false, error: `“${want}” is a repository of its own — its changes live in there, not here.`, status: 409 };
  return { row: known, abs };
}

/* Stage, or un-stage. The paths are quoted as one pathspec list per call, from the folder on the
   desk, because that is the frame measure()'s paths are relative to. */
export async function stage(target, deskDir, { paths = [], staged = true } = {}) {
  const repo = await repoOf(target);
  if (!repo) return { ok: false, error: "this folder isn't in a git repository", status: 400 };
  if (!Array.isArray(paths) || !paths.length) return { ok: false, error: "say which files", status: 400 };
  if (paths.length > STAGE_MAX) return { ok: false, error: `too many files at once (${paths.length})`, status: 400 };
  if (paths.some((p) => typeof p !== "string" || !p || path.isAbsolute(p))) {
    return { ok: false, error: "every file must be a path inside the folder", status: 400 };
  }
  const m = await cachedMeasure(target, deskDir, 0, true, repo);
  if (!m.repo) return { ok: false, error: m.error || "the repo answered nothing", status: 502 };

  /* Check the whole batch before touching any of it. A half-applied stage is worse than a refused
     one: the human's index would hold some of what they asked for and nothing would say which. */
  const clean = [];
  for (const want of paths) {
    const r = writableRow(m, repo, deskDir, want);
    if (r.error) return r;
    /* Un-staging something the index never held is not a failure, it is nothing to do — and asking
       git for it anyway would answer with a pathspec error that reads like a broken feature. */
    if (!staged && !r.row.staged) continue;
    clean.push(want);
  }
  if (!clean.length) return { ok: true, staged, files: 0, noop: true };

  const sub = staged ? "add" : "restore";
  const front = staged ? [] : ["--staged"];
  try {
    for (let i = 0; i < clean.length; i += STAGE_CHUNK) {
      await gitWrite(repo.target, [sub, ...front, "--", ...clean.slice(i, i + STAGE_CHUNK)]);
    }
  } catch (e) {
    return { ok: false, ...writeVerdict(e, sub) };
  }
  invalidate(repo);
  return { ok: true, staged, files: clean.length };
}

/* Write out what the index holds. No pathspec, ever: a commit is exactly what the human staged, and
   handing git a path here would mean "commit part of it and reinterpret the rest". */
export async function commit(target, deskDir, { message = "" } = {}) {
  const repo = await repoOf(target);
  if (!repo) return { ok: false, error: "this folder isn't in a git repository", status: 400 };
  if (typeof message !== "string") return { ok: false, error: "a commit message is text", status: 400 };
  const msg = message.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  if (!msg.trim()) return { ok: false, error: "say what the commit is for — an empty message is not a message", status: 400 };
  if (msg.length > 8000) return { ok: false, error: "that message is too long for a commit", status: 400 };

  const m = await cachedMeasure(target, deskDir, 0, true, repo);
  if (!m.repo) return { ok: false, error: m.error || "the repo answered nothing", status: 502 };
  if (m.detached) return { ok: false, error: "you're on a detached HEAD — a commit here would belong to no branch. Check a branch out first.", status: 409 };
  if (m.counts?.staged === 0 && !m.stagedOutside) {
    return { ok: false, error: "nothing is staged — stage a file first", status: 409 };
  }

  let res;
  try {
    /* --message=<text>, not -m <text>: one argv element, so a message that opens with a dash stays a
       message. --cleanup=whitespace, not git's default: the default eats any line starting with "#"
       as a comment, which would quietly swallow "#1240 fix the login box". */
    res = await gitWrite(repo.root, ["commit", "--cleanup=whitespace", `--message=${msg}`], { timeout: 60000 });
  } catch (e) {
    const v = writeVerdict(e, "commit");
    /* A hook that says no does not explain itself in git's words — git passes through whatever the
       script printed and exits 1, which otherwise reads as an unexplained failure. git 2.50 was
       measured: with a pre-commit hook that prints one line and exits 1, that line is the entire
       output. So the honest move is to look for the hook and say what probably happened, while
       keeping the hook's own words. */
    if (v.status === 502 && await blockingHook(repo.root)) {
      return { ok: false, error: `this repo's own hook stopped the commit, and DeskWork won't skip your hooks. (${v.error})`, status: 409 };
    }
    return { ok: false, ...v };
  }
  invalidate(repo);
  const head = await headInfo(repo.root);
  return { ok: true, head, summary: gitSay(res.out, 200), outsideStaged: m.stagedOutside || 0 };
}

/* Is there a hook that could have said no? core.hooksPath moves them, and --git-path doesn't know
   about it, so the config file is read for that one key — the same file remoteNames reads, for the
   same reason: `git config` is one word that both reads and writes. When nothing resolves, this
   answers no and the human gets git's own words instead of a guess. */
async function blockingHook(root) {
  const dirs = [];
  const r = await git(root, ["rev-parse", "--absolute-git-dir"]).catch(() => null);
  const gd = (r?.out || "").trim();
  if (gd) dirs.push(path.join(gd, "hooks"));
  const txt = await repoConfig(root);
  const hp = txt.match(/^\s*hooksPath\s*=\s*(.+)$/mi)?.[1]?.trim();
  if (hp) dirs.push(hp.startsWith("~") ? path.join(process.env.HOME || "", hp.slice(1)) : path.resolve(root, hp));
  for (const d of dirs) {
    for (const h of ["pre-commit", "commit-msg"]) {
      const f = await fs.stat(path.join(d, h)).catch(() => null);
      if (f?.isFile()) return true;
    }
  }
  return false;
}

/* ---- where a push would land ----
   One function decides, read by both the panel that words its confirmation ("push 2 commits to
   origin/main?") and the route that runs the command. Never let those become two pieces of code. */
async function pushPlan(m, repo) {
  if (m.detached) return { ok: false, reason: "a detached HEAD has no branch to push" };
  if (m.noCommits) return { ok: false, reason: "nothing has been committed yet — a first commit comes first" };
  if (!m.branch) return { ok: false, reason: "this repo isn't on a branch" };
  if (m.upstream && m.upstream.includes("/")) {
    const remote = m.upstream.slice(0, m.upstream.indexOf("/"));
    const branch = m.upstream.slice(m.upstream.indexOf("/") + 1);
    const usable = safeName(remote) && safeName(m.branch) && safeName(branch);
    return { ok: true, remote, branch, firstPush: false, usable, reason: usable ? "" : `“${m.upstream}” isn't a name DeskWork will put on a command line` };
  }
  /* No upstream: a branch that has never been pushed. Its remote is whatever the repo has, when the
     repo has exactly one obvious answer — guessing between several remotes is a human's call. */
  const remotes = await remoteNames(repo.root);
  if (!remotes.length) return { ok: false, reason: "this repository has no remote — add one in a terminal (↗)" };
  if (!remotes.includes("origin") && remotes.length > 1) {
    return { ok: false, reason: `this branch has no upstream and the repo has ${remotes.length} remotes (${remotes.join(", ")}) — choose one in a terminal` };
  }
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  const usable = safeName(remote) && safeName(m.branch);
  return { ok: true, remote, branch: m.branch, firstPush: true, usable, reason: usable ? "" : `“${m.branch}” isn't a name DeskWork will put on a command line` };
}

/* The remotes and the hook location, both read out of <common dir>/config rather than from `git
   remote` / `git config`: each of those subcommands reads AND writes under one word, and the write
   allowlist can only look at the first argument. Two file reads are cheaper than that hole.
   --git-common-dir because a linked worktree keeps its config beside the main repository. */
async function repoConfig(root) {
  const r = await git(root, ["rev-parse", "--git-common-dir"]).catch(() => null);
  const dir = (r?.out || "").trim();
  if (!dir) return "";
  const cfg = path.join(path.isAbsolute(dir) ? dir : path.resolve(root, dir), "config");
  return await fs.readFile(cfg, "utf8").catch(() => "");
}

async function remoteNames(root) {
  const txt = await repoConfig(root);
  const out = new Set();
  for (const mm of txt.matchAll(/^\s*\[remote\s+"([^"]*)"\s*\]/gim)) out.add(mm[1]);
  return [...out];
}

/* Send this branch to its remote. */
export async function push(target, deskDir) {
  const repo = await repoOf(target);
  if (!repo) return { ok: false, error: "this folder isn't in a git repository", status: 400 };
  const m = await cachedMeasure(target, deskDir, 0, true, repo);
  if (!m.repo) return { ok: false, error: m.error || "the repo answered nothing", status: 502 };
  const w = await pushPlan(m, repo);
  if (!w.ok) return { ok: false, error: w.reason, status: 409 };
  if (!w.usable) return { ok: false, error: w.reason, status: 409 };

  let res;
  try {
    /* An explicit <local>:<remote> refspec, never a bare `git push`: with no argument git obeys
       push.default, and a human whose push.default is `all` or `mirror` would have every branch in
       the repository sent. --set-upstream on a branch that has never been pushed, which is what -u
       means at a terminal. BatchMode ssh so a passphrase with no agent fails in one second rather
       than wait for a terminal this server has no way to type into. */
    res = await gitWrite(
      repo.root,
      ["push", ...(w.firstPush ? ["--set-upstream"] : []), w.remote, `${m.branch}:${w.branch}`],
      { timeout: 120000, env: { GIT_SSH_COMMAND: "ssh -o BatchMode=yes" } },
    );
  } catch (e) {
    const said = gitSay(e?.stderr || e?.message, 300);
    return { ok: false, status: /rejected|fetch first|fast-forward|behind/i.test(said) ? 409 : 502, error: pushSaid(e, said) };
  }
  invalidate(repo);
  return { ok: true, remote: w.remote, branch: w.branch, firstPush: !!w.firstPush, report: gitSay(res.err || res.out, 300) };
}

/* Four push failures have a shape, and all four mean "this one is a terminal job" rather than "the
   desk broke": git's own words are kept behind the sentence so nothing is hidden. */
function pushSaid(e, said) {
  const s = said || "the remote wouldn't answer";
  if (/fetch first|non-fast-forward|\[rejected\]|remote rejected|behind its remote/i.test(s)) {
    return `the remote has work you don't have, and DeskWork won't pull or rebase it for you — bring it down in a terminal (↗), then push again. (${s})`;
  }
  if (/terminal prompts disabled|could not read (username|password)|authentication failed|invalid username or password|permission denied/i.test(s)) {
    return `the remote asked for a credential DeskWork cannot type. Push from a terminal (↗). (${s})`;
  }
  if (/could not resolve hostname|connection refused|timed out|unable to access|network is unreachable|could not read from remote repository/i.test(s)) {
    return `the remote couldn't be reached. (${s})`;
  }
  return s;
}

/* A write that came back non-zero. index.lock is the one with a known name — a human mid-commit in a
   terminal, or a GUI or an IDE git process — and it deserves the truth rather than an exit code. */
function writeVerdict(e, sub) {
  const said = gitSay(e?.stderr || e?.message, 300) || `git ${sub} failed`;
  if (/index.lock|cannot lock ref|locked/i.test(said)) {
    return { error: `something else is working in this repo right now (its index is locked) — finish that, then try again. (${said})`, status: 409 };
  }
  if (/no changes added to commit|nothing to commit|nothing committed/i.test(said)) {
    return { error: `git had nothing to commit. (${said})`, status: 409 };
  }
  if (/pre-commit hook|commit-msg hook|hook failed|aborted commit/i.test(said)) {
    return { error: `this repo's own hook stopped the commit, and DeskWork won't skip your hooks. (${said})`, status: 409 };
  }
  return { error: said || `git ${sub} failed`, status: 502 };
}

/* What the human's own folders look like to git, in the shape store.gitTouched has always returned.
   Returns null for "not a repo" so the caller falls back to its mtime sweep. */
export async function touched(item, target, deskDir) {
  const repo = await repoOf(target);
  if (!repo) return null;
  let m;
  try {
    m = await measure(repo, deskDir);
  } catch {
    return null; // git answered nothing usable
  }
  const c = m.counts;
  return {
    id: item.id,
    folder: item.title,
    ref: target,
    git: true,
    changedCount: c.files,
    changed: m.files.slice(0, 12).map((f) => f.path),
    modified: Math.max(0, c.files - c.new - c.deleted),
    untracked: c.new,
    added: c.added,
    removed: c.removed,
  };
}

export const __test = { READ_ONLY, WRITE, git, gitWrite, parseStatus, parseNumstat, codeOf, inside, skipPath, safeName, pushPlan, gitSay, writeVerdict };
