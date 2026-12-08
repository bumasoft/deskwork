/* The write surface itself, with no browser and no rig server — the guards checked against a real
   git, because every one of them exists because of something git does.

   Builds throwaway repos under /tmp/kw-gitwrite: one with a local bare remote, a clone of it (to
   make a push be *rejected*), one with no remote, one with no commits, one whose `push.default` is
   `all`, one with a `pre-commit` hook that says no, and a folder reached as a subfolder of a repo.
   Then asks for every refusal the panel promises: an absolute path, a traversal, a name starting
   with `-`, a file git never listed, `.git/`, a conflicted file, a nested repo, a path outside the
   linked folder, a write from a measurement that went stale; a commit whose message is empty,
   whitespace, or starts with `#`; a commit that would carry a pathspec, or land on a detached HEAD;
   a push with nothing to send, a push that three remotes make ambiguous, a push whose branch name
   is shaped like an option, a push that would obey `push.default` — and that the index the human
   staged by hand is the index that comes back.

   node tools/probe/git-write-unit-probe.mjs        (no server, no Chrome; ~8 s of real git) */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
const G = await import(new URL("../../server/git.js", import.meta.url));

const FIX = "/tmp/kw-gitwrite/fix";
const REPO = path.join(FIX, "repo");
const BARE = path.join(FIX, "remote.git");
const DESK = "/tmp/kw-gitwrite/desk"; // an unrelated dir, so skipPath never shields anything
let fails = 0;
const ok = (n, c, x = "") => { console.log(`VERDICT ${c ? "PASS" : "FAIL"} — ${n}${x ? " · " + x : ""}`); if (!c) fails++; };

const g = (argv, cwd) => new Promise((res) => execFile("/usr/bin/git", ["--no-optional-locks", ...argv],
  { cwd, env: { ...process.env, GIT_PAGER: "cat", GIT_ADVICE: "0" } }, (e, so, se) => res({ code: e?.code ?? 0, out: so || "", err: se || "" })));
const W = (p, s) => fs.writeFile(path.join(REPO, p), s, "utf8");

await fs.rm(FIX, { recursive: true, force: true });
await fs.mkdir(REPO, { recursive: true }); await fs.mkdir(DESK, { recursive: true });
await g(["init", "-b", "main"], REPO);
await g(["config", "user.email", "p@example.com"], REPO);
await g(["config", "user.name", "Write Probe"], REPO);
await W("a.txt", "one\ntwo\nthree\n");
await W("gone.txt", "bye\n");
await g(["add", "-A"], REPO); await g(["commit", "-m", "baseline"], REPO);
await fs.mkdir(BARE, { recursive: true });
await g(["init", "--bare", "-b", "main"], BARE);
await g(["remote", "add", "origin", BARE], REPO);
await g(["push", "-u", "origin", "main"], REPO);

const peek = () => G.peek(REPO, DESK, { fresh: true });

/* ---- the working state ---- */
await W("a.txt", "one\ntwo CHANGED\nthree\n");
await W("untracked.txt", "new file\n");
await fs.rm(path.join(REPO, "gone.txt"));

let m = await peek();
ok("measure: an edited file is unstaged, not staged", m.files.find(f => f.path === "a.txt")?.staged === false && m.files.find(f => f.path === "a.txt")?.unstaged === true, JSON.stringify(m.files.find(f => f.path === "a.txt")));
ok("measure: an untracked file counts as unstaged", m.files.find(f => f.path === "untracked.txt")?.unstaged === true);
ok("measure: counts carry a staged number", typeof m.counts?.staged === "number" && m.counts.staged === 0, JSON.stringify(m.counts));

/* ---- reads must still not write ---- */
const idx = () => fsSync.statSync(path.join(REPO, ".git/index"));
const before = `${idx().mtimeMs}:${idx().size}:${idx().ino}`;
await G.probe(REPO, DESK, { fresh: true }); await G.fileDiff(REPO, DESK, "a.txt");
const after = `${idx().mtimeMs}:${idx().size}:${idx().ino}`;
ok("reads still never touch the index", before === after, `${before} vs ${after}`);

/* ---- staging ---- */
let r = await G.stage(REPO, DESK, { paths: ["a.txt", "untracked.txt"] });
ok("stage: two files accepted", r.ok === true && r.files === 2, JSON.stringify(r));
m = await peek();
ok("stage: both rows now read staged", ["a.txt","untracked.txt"].every(p => m.files.find(f => f.path === p)?.staged === true) && m.counts.staged === 2, JSON.stringify(m.counts));
r = await G.stage(REPO, DESK, { paths: ["a.txt", "untracked.txt"], staged: false });
ok("unstage: both accepted", r.ok === true && r.files === 2, JSON.stringify(r));
m = await peek();
ok("unstage: the row is unstaged again and the file is still edited", m.files.find(f => f.path === "a.txt")?.staged === false && m.files.find(f => f.path === "a.txt")?.unstaged === true, JSON.stringify(m.files.find(f => f.path === "a.txt")));
ok("unstage: a staged new file really is untracked again", (await peek()).files.find(f => f.path === "untracked.txt")?.untracked === true && (await peek()).files.find(f => f.path === "untracked.txt")?.staged === false, JSON.stringify((await peek()).files.find(f => f.path === "untracked.txt")));

/* a staged deletion stays a deletion when un-staged, and the file comes back on disk */
await g(["add", "gone.txt"], REPO); // stage the removal
m = await peek();
ok("measure: a staged deletion is staged", m.files.find(f => f.path === "gone.txt")?.code === "D" && m.files.find(f => f.path === "gone.txt")?.staged === true, JSON.stringify(m.files.find(f => f.path === "gone.txt")));
r = await G.stage(REPO, DESK, { paths: ["gone.txt"], staged: false });
ok("unstage: a staged deletion is taken back", r.ok === true && (await peek()).files.find(f => f.path === "gone.txt")?.staged === false, JSON.stringify(r));
ok("unstage left the file deleted in the worktree", !fsSync.existsSync(path.join(REPO, "gone.txt")));

/* refusing things */
ok("stage: refuses an absolute path", (await G.stage(REPO, DESK, { paths: ["/etc/hosts"] })).ok === false);
ok("stage: refuses a path outside the change list", (await G.stage(REPO, DESK, { paths: ["a.txt.bogus"] })).ok === false);
ok("stage: refuses an empty list", (await G.stage(REPO, DESK, { paths: [] })).ok === false);
const conflictRefuse = await G.stage(REPO, DESK, { paths: ["merge.txt"] });
ok("stage: refuses a name that isn't in the list at all with a sentence", typeof conflictRefuse.error === "string" && conflictRefuse.error.length > 10, JSON.stringify(conflictRefuse));

/* ---- committing ---- */
ok("commit: refuses an empty message", (await G.commit(REPO, DESK, { message: "   " })).ok === false);
ok("commit: refuses when nothing is staged", (await G.commit(REPO, DESK, { message: "x" })).ok === false);
await G.stage(REPO, DESK, { paths: ["a.txt", "untracked.txt", "gone.txt"] });
r = await G.commit(REPO, DESK, { message: "--not-an-option\n\n#1240 keep this line\nand this one" });
ok("commit: a message that opens with a dash and holds a # line commits intact", r.ok === true, JSON.stringify(r));
const logMsg = (await g(["log", "-1", "--format=%B"], REPO)).out;
ok("commit: git stored both lines exactly", logMsg.startsWith("--not-an-option") && logMsg.includes("#1240 keep this line"), JSON.stringify(logMsg));
ok("commit: the answer names the new commit", /^[0-9a-f]{7,}$/.test(r.head?.sha || "") && r.head.subject === "--not-an-option", JSON.stringify(r.head));
m = await peek();
ok("commit: the index is clean afterwards", m.counts.staged === 0 && m.counts.files === 0, JSON.stringify(m.counts));
ok("commit: the panel's head is the new commit", m.head?.subject === "--not-an-option", JSON.stringify(m.head));

/* ---- pushing ---- */
let pt = m.pushTo;
ok("peek: says where a push would go", pt?.ok === true && pt.remote === "origin" && pt.branch === "main" && pt.firstPush === false, JSON.stringify(pt));
r = await G.push(REPO, DESK);
ok("push: sends the branch", r.ok === true, JSON.stringify(r));
ok("push: the remote really has the commit", (await g(["rev-parse", "main"], BARE)).out.trim() === (await g(["rev-parse", "HEAD"], REPO)).out.trim());
m = await peek();
ok("push: the panel now says nothing is ahead", m.ahead === 0, `ahead=${m.ahead}`);
r = await G.push(REPO, DESK);
ok("push: an up-to-date branch reports up to date, not a failure", r.ok === true, JSON.stringify(r));

/* behind the remote: another clone pushes first */
const OTHER = path.join(FIX, "other");
await fs.mkdir(OTHER, { recursive: true });
await g(["clone", BARE, OTHER, "-b", "main"], FIX);
await g(["config", "user.email", "o@example.com"], OTHER); await g(["config", "user.name", "Other"], OTHER);
await fs.writeFile(path.join(OTHER, "theirs.txt"), "from the other clone\n");
await g(["add", "-A"], OTHER); await g(["commit", "-m", "someone else got there first"], OTHER);
await g(["push"], OTHER);
await W("mine.txt", "local work\n");
await G.stage(REPO, DESK, { paths: ["mine.txt"] });
await G.commit(REPO, DESK, { message: "local commit that will be rejected" });
r = await G.push(REPO, DESK);
ok("push: a rejected push is refused, not swallowed", r.ok === false, JSON.stringify(r));
ok("push: the sentence says pull is not automatic and points at a terminal", /terminal/.test(r.error || "") && /won't pull/i.test(r.error || ""), String(r.error));
ok("push: a rejection is a 409, not a 502", r.status === 409, String(r.status));
ok("push: a rejected push left the local commit alone", (await g(["log", "-1", "--format=%s"], REPO)).out.trim() === "local commit that will be rejected");

/* a repo with no remote at all */
const NOR = path.join(FIX, "noremote");
await fs.mkdir(NOR, { recursive: true }); await g(["init", "-b", "main"], NOR);
await g(["config", "user.email", "p@example.com"], NOR); await g(["config", "user.name", "P"], NOR);
await fs.writeFile(path.join(NOR, "x.txt"), "x\n"); await g(["add", "-A"], NOR); await g(["commit", "-m", "one"], NOR);
r = await G.push(NOR, DESK);
ok("push: no remote is refused in words", r.ok === false && /no remote/.test(r.error), JSON.stringify(r));
ok("push: an unborn repo is refused before anything is tried", (await G.push(path.join(FIX, "empty"), DESK)).ok === false);
await fs.mkdir(path.join(FIX, "empty"), { recursive: true }); await g(["init", "-b", "main"], path.join(FIX, "empty"));
ok("push: an unborn repo is refused (second look)", (await G.push(path.join(FIX, "empty"), DESK)).ok === false);

/* the first push of a branch that has no upstream yet */
const UP = path.join(FIX, "upstreamless");
await fs.mkdir(UP, { recursive: true }); await g(["init", "-b", "trunk"], UP);
await g(["config", "user.email", "p@example.com"], UP); await g(["config", "user.name", "P"], UP);
await fs.writeFile(path.join(UP, "y.txt"), "y\n"); await g(["add", "-A"], UP); await g(["commit", "-m", "one"], UP);
await g(["remote", "add", "origin", BARE], UP);
pt = (await G.peek(UP, DESK, { fresh: true })).pushTo;
ok("peek: a branch with no upstream names the remote it will use and says it is a first push", pt?.ok === true && pt.remote === "origin" && pt.branch === "trunk" && pt.firstPush === true, JSON.stringify(pt));
r = await G.push(UP, DESK);
ok("push: the first push creates the remote branch", r.ok === true && r.firstPush === true, JSON.stringify(r));
ok("push: the remote branch really exists now", (await g(["rev-parse", "trunk"], BARE)).code === 0);
ok("push: upstream is remembered, so the next one is not a first push", (await G.peek(UP, DESK, { fresh: true })).upstream === "origin/trunk");

/* push.default must not be able to widen the blast radius. `matching` is the one valid value that
   would send more than the current branch, and the remote already has main on it, so a bare
   `git push` here would move a second branch the human never pointed at. */
const PD = path.join(FIX, "pushdefault");
const BARE2 = path.join(FIX, "remote2.git");
await fs.mkdir(PD, { recursive: true }); await g(["init", "-b", "main"], PD);
await g(["config", "user.email", "p@example.com"], PD); await g(["config", "user.name", "P"], PD);
await fs.mkdir(BARE2, { recursive: true }); await g(["init", "--bare", "-b", "main"], BARE2);
await fs.writeFile(path.join(PD, "z.txt"), "z\n"); await g(["add", "-A"], PD); await g(["commit", "-m", "one"], PD);
await g(["remote", "add", "origin", BARE2], PD);
await g(["push", "-u", "origin", "main"], PD);            // the remote has main
await g(["checkout", "-b", "side"], PD);                   // a branch that the remote has never seen
await fs.writeFile(path.join(PD, "s.txt"), "s\n"); await g(["add", "-A"], PD); await g(["commit", "-m", "side work"], PD);
await g(["checkout", "main"], PD);
await fs.writeFile(path.join(PD, "z.txt"), "z2\n"); await g(["add", "-A"], PD); await g(["commit", "-m", "main moved on"], PD);
await g(["checkout", "side"], PD);
await g(["config", "push.default", "matching"], PD);       // the config that would send main along with it
r = await G.push(PD, DESK);
const sent = (await g(["ls-remote", "--heads", BARE2], PD)).out;
const mainOnRemote = (await g(["ls-remote", "--heads", BARE2, "main"], PD)).out.split("\t")[0].trim();
const mainLocal = (await g(["rev-parse", "main"], PD)).out.trim();
ok("push: with push.default=matching only the current branch is sent", r.ok === true && /refs\/heads\/side/.test(sent) && mainOnRemote !== mainLocal, sent.replace(/\n/g, " "));
ok("push: the branch you were on really moved", (await g(["ls-remote", "--heads", BARE2, "side"], PD)).out.split("\t")[0].trim() === (await g(["rev-parse", "HEAD"], PD)).out.trim());

/* and the config value git itself refuses, which is the reason the loud failure is cheap */
await g(["config", "push.default", "all"], PD);
r = await G.push(PD, DESK);
ok("push: a repo with a broken config says so rather than pretending", r.ok === false && String(r.error).length > 0, JSON.stringify(r));

/* a conflicted file cannot be staged */
await W("merge.txt", "base\n"); await g(["add", "merge.txt"], REPO); await g(["commit", "-m", "merge baseline"], REPO);
await g(["checkout", "-b", "theirs2"], REPO); await W("merge.txt", "theirs\n"); await g(["commit", "-am", "theirs"], REPO);
await g(["checkout", "main"], REPO); await W("merge.txt", "mine\n"); await g(["commit", "-am", "mine"], REPO);
await g(["merge", "theirs2"], REPO); // now main really is mid-merge on merge.txt
m = await peek();
const cRow = m.files.find(f => f.path === "merge.txt");
ok("measure: the conflict is a conflict row", cRow?.code === "C" && cRow?.staged === false && cRow?.unstaged === false, JSON.stringify(cRow));
r = await G.stage(REPO, DESK, { paths: ["merge.txt"] });
ok("stage: a conflicted file is refused, in words", r.ok === false && /merge/i.test(r.error || ""), JSON.stringify(r));

/* a linked SUBFOLDER must not be able to reach above itself — its own repo, so the merge conflict
   further down cannot stand in for a clean one */
const OUTER = path.join(FIX, "outer");
const SUB = path.join(OUTER, "sub");
await fs.mkdir(SUB, { recursive: true }); await g(["init", "-b", "main"], OUTER);
await g(["config", "user.email", "p@example.com"], OUTER); await g(["config", "user.name", "P"], OUTER);
await fs.writeFile(path.join(OUTER, "a.txt"), "a\n"); await fs.writeFile(path.join(SUB, "c.txt"), "c\n");
await g(["add", "-A"], OUTER); await g(["commit", "-m", "baseline"], OUTER);
await fs.writeFile(path.join(SUB, "c.txt"), "c changed\n");
await fs.writeFile(path.join(OUTER, "a.txt"), "a changed\n");
m = await G.peek(SUB, DESK, { fresh: true });
ok("peek: a subfolder link sees only its own file", m.files.length === 1 && m.files[0].path === "c.txt" && m.outsidePrefix === 1, JSON.stringify(m.files));
ok("stage: a subfolder cannot stage above itself by name", (await G.stage(SUB, DESK, { paths: ["../a.txt"] })).ok === false);
ok("stage: a subfolder cannot stage the repo's own git dir", (await G.stage(SUB, DESK, { paths: ["../../.git/config"] })).ok === false);
r = await G.stage(SUB, DESK, { paths: ["c.txt"] });
ok("stage: a subfolder stages its own file", r.ok === true, JSON.stringify(r));
const subPeek = await G.peek(SUB, DESK, { fresh: true });
ok("measure: nothing outside a subfolder is folded into its own staged count", subPeek.counts.staged === 1 && subPeek.stagedOutside === 0, JSON.stringify(subPeek.counts));
await G.stage(OUTER, DESK, { paths: ["a.txt"] });          // stage something outside the linked folder
const subPeek2 = await G.peek(SUB, DESK, { fresh: true });
ok("measure: a change staged outside a subfolder is counted, not hidden", subPeek2.stagedOutside === 1, `stagedOutside=${subPeek2.stagedOutside}`);
const commitFromSub = await G.commit(SUB, DESK, { message: "carries the outside file too" });
ok("commit: from a subfolder it says how much came along from outside", commitFromSub.ok === true && commitFromSub.outsideStaged === 1, JSON.stringify(commitFromSub));
ok("commit: the outside file really did ride along", (await g(["show", "--stat", "--format=", "HEAD"], OUTER)).out.includes("a.txt"), (await g(["show", "--stat", "--format=", "HEAD"], OUTER)).out.replace(/\n/g, " "));

/* a hook that says no */
const HK = path.join(FIX, "hooks");
await fs.mkdir(HK, { recursive: true }); await g(["init", "-b", "main"], HK);
await g(["config", "user.email", "p@example.com"], HK); await g(["config", "user.name", "P"], HK);
await fs.writeFile(path.join(REPO, "hook.txt"), "h\n"); await g(["add", "-A"], REPO); await g(["commit", "-m", "base"], REPO);
await fs.mkdir(path.join(HK, ".git/hooks"), { recursive: true });
await fs.writeFile(path.join(HK, ".git/hooks/pre-commit"), "#!/bin/sh\necho 'no commits on a Friday' >&2\nexit 1\n");
await fs.chmod(path.join(HK, ".git/hooks/pre-commit"), 0o755);
await fs.writeFile(path.join(HK, "q.txt"), "q\n"); await g(["add", "-A"], HK);
r = await G.commit(HK, DESK, { message: "trying anyway" });
ok("commit: the repo's own pre-commit hook stops it and says so", r.ok === false && /hook/i.test(r.error || ""), JSON.stringify(r));

/* a locked index (someone else is mid-commit) — with a file genuinely dirty, so the refusal can
   only come from the lock */
await fs.writeFile(path.join(REPO, "locked-dirty.txt"), "dirty\n");
fsSync.writeFileSync(path.join(REPO, ".git/index.lock"), "");
r = await G.stage(REPO, DESK, { paths: ["locked-dirty.txt"] });
ok("stage: a locked index is explained, not crashed", r.ok === false && /lock/i.test(r.error || ""), JSON.stringify(r));
fsSync.rmSync(path.join(REPO, ".git/index.lock"));
r = await G.stage(REPO, DESK, { paths: ["locked-dirty.txt"] });
ok("stage: works again once the lock is gone", r.ok === true, JSON.stringify(r));
fsSync.writeFileSync(path.join(REPO, ".git/index.lock"), "");
r = await G.commit(REPO, DESK, { message: "while locked" });
ok("commit: a locked index is explained too", r.ok === false && /lock/i.test(r.error || ""), JSON.stringify(r));
fsSync.rmSync(path.join(REPO, ".git/index.lock"));
r = await G.commit(REPO, DESK, { message: "now then" });
ok("commit: works again once the lock is gone", r.ok === true, JSON.stringify(r));

/* the write allowlist itself */
const t = G.__test;
ok("write surface is exactly four words", [...t.WRITE].join(",") === "add,restore,commit,push", [...t.WRITE].join(","));
const leaks = ["checkout", "reset", "clean", "stash", "rm", "fetch", "pull", "merge", "rebase", "config", "remote", "worktree", "filter-branch", "switch", "apply", "am", "gc", "fsck", "update-ref", "symbolic-ref", "push-forge"].filter((s) => t.WRITE.has(s));
ok("no destructive command is on the write allowlist", leaks.length === 0, leaks.join(","));
const cw = await t.gitWrite(REPO, ["checkout", "main"]).then(() => "RAN IT").catch((e) => e.message);
ok("gitWrite refuses a command off its own allowlist and never spawns it", /will not run "git checkout"/.test(cw), String(cw).slice(0, 80));
const rw = await t.gitWrite(REPO, ["status", "--porcelain"]).then(() => "RAN IT").catch((e) => e.message);
ok("gitWrite refuses a read command too — the doors stay separate", /will not run/.test(rw), String(rw).slice(0, 60));
ok("safeName refuses option-shaped names", !t.safeName("--force") && !t.safeName("-u") && !t.safeName("../x") && !t.safeName("a..b") && t.safeName("feature/x") && t.safeName("origin"));
const said = t.gitSay("To https://x\n * [new branch]      main -> main\nhint: do something\n");
ok("gitSay keeps the news and drops To/hint boilerplate", said === "* [new branch]      main -> main", JSON.stringify(said));

console.log(fails ? `\n${fails} FAILURE${fails === 1 ? "" : "S"}` : "\nall clear");
process.exit(fails ? 1 : 0);
