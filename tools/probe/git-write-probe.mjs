/* Git write probe — the Δ panel's staging boxes, commit bar and push, and the three routes behind them.
 *
 * Builds a throwaway repo under /tmp/kw-rig/gitw with a bare remote and a tracked upstream, links it
 * onto a rig desk, then walks the routes in the order a human would: stage, un-stage, commit, push —
 * checking against the bare remote afterwards, because the remote is the only witness that cannot
 * agree with the UI. Then the client half: does a tick box tick, does the commit button wait for a
 * message, does the push ask once and name the branch it means.
 *
 * The read-only probe (git-diff-probe.mjs) still owns the promise that *looking* never writes; this
 * one owns the promise that *touching* only happens when the human asked, and only in four words.
 *
 * Run: node tools/probe/git-write-probe.mjs            (expects the rig on :8899, see README)
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";

const BASE = process.env.KW_BASE || "http://127.0.0.1:8899";
const FIX = "/tmp/kw-rig/gitw";
const REPO = path.join(FIX, "repo");
const BARE = path.join(FIX, "remote.git");
let fails = 0;
const ok = (n, c, x = "") => { console.log(`VERDICT ${c ? "PASS" : "FAIL"} — ${n}${x ? " · " + x : ""}`); if (!c) fails++; };

const g = (argv, cwd) => new Promise((res) => execFile("/usr/bin/git", ["--no-optional-locks", ...argv],
  { cwd, env: { ...process.env, GIT_PAGER: "cat", GIT_ADVICE: "0", GIT_TERMINAL_PROMPT: "0" } },
  (e, stdout, stderr) => res({ code: e?.code ?? 0, out: stdout || "", err: stderr || "" })));
const api = async (p, method = "GET", body, headers = {}) => {
  const r = await fetch(BASE + p, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const sheet = (r) => r.json?.item || r.json;
const shaOnRemote = async (branch = "main") => ((await g(["ls-remote", BARE, branch])).out.split("\t")[0] || "").trim();
const localSha = async () => (await g(["rev-parse", branch0], REPO)).out.trim();
const W = (p, s) => fs.writeFile(path.join(REPO, p), s, "utf8");

/* ---------------- the fixture ---------------- */
await fs.rm(FIX, { recursive: true, force: true });
await fs.mkdir(REPO, { recursive: true });
await g(["init", "-b", "main"], REPO);
await g(["config", "user.email", "probe@example.com"], REPO);
await g(["config", "user.name", "Desk Probe"], REPO);
await W("a.txt", "one\ntwo\nthree\n");
await W("b.txt", "alpha\nbeta\n");
await W("gone.txt", "removal pending\n");
await W("merge.txt", "base\n");
await g(["add", "-A"], REPO);
await g(["commit", "-m", "the baseline commit"], REPO);
await fs.mkdir(BARE, { recursive: true });
await g(["init", "--bare", "-b", "main"], BARE);
await g(["remote", "add", "origin", BARE], REPO);
await g(["push", "-u", "origin", "main"], REPO);
const branch0 = "main";

/* the working state, in the order the panel will be asked to read it */
await W("a.txt", "one\ntwo CHANGED\nthree\n");                    // modified, not staged
await W("b.txt", "alpha\nbeta STAGED\n"); await g(["add", "b.txt"], REPO);
await W("b.txt", "alpha\nbeta STAGED\n…edited again\n");          // ...and edited again on top
await fs.rm(path.join(REPO, "gone.txt"));                         // deleted, not staged
await W("new.txt", "nobody has tracked me\n");                    // untracked

/* ---------------- the desk ---------------- */
const desk = sheet(await api("/api/workspaces", "POST", { name: "probe-gitw" }));
const id = desk.id;
if (!id) { console.log("VERDICT FAIL — could not create a rig desk"); console.log("1 FAILURE"); process.exit(1); }
const link = async (p) => sheet(await api(`/api/items/folder?ws=${id}`, "POST", { path: p }));
const repoSheet = await link(REPO);
const repoId = repoSheet?.id;
ok("the repo sheet landed on the desk", !!repoId);

/* ---------------- what the panel is shown ---------------- */
const pk0 = await api(`/api/items/${repoId}/git/peek?fresh=1&ws=${id}`);
const row = (p) => (pk0.json?.files || []).find((f) => f.path === p);
ok("peek: an edited file is reported as not staged", row("a.txt")?.staged === false && row("a.txt")?.unstaged === true, JSON.stringify(row("a.txt")));
ok("peek: a staged file is reported as staged", row("b.txt")?.staged === true, JSON.stringify(row("b.txt")));
ok("peek: a staged file edited again is both at once", row("b.txt")?.staged === true && row("b.txt")?.unstaged === true, JSON.stringify(row("b.txt")));
ok("peek: an untracked file is unstaged by definition", row("new.txt")?.staged === false && row("new.txt")?.unstaged === true, JSON.stringify(row("new.txt")));
ok("peek: the staged count is its own number", pk0.json?.counts?.staged === 1, JSON.stringify(pk0.json?.counts));
ok("peek: it says where a push would go", pk0.json?.pushTo?.ok === true && pk0.json.pushTo.remote === "origin" && pk0.json.pushTo.branch === "main" && pk0.json.pushTo.firstPush === false,
  JSON.stringify(pk0.json?.pushTo));
ok("peek: with nothing to send it says so", pk0.json?.ahead === 0, `ahead=${pk0.json?.ahead}`);

/* ---------------- staging, over HTTP ---------------- */
let s = await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["a.txt"] });
ok("stage: one file is accepted", s.status === 200 && s.json?.ok === true, JSON.stringify(s.json));
ok("stage: the index really moved", (await g(["diff", "--cached", "--name-only"], REPO)).out.split("\n").includes("a.txt"));
s = await api(`/api/items/${repoId}/git/peek?fresh=1&ws=${id}`).then((r) => r);
ok("stage: the panel is told it moved", (await api(`/api/items/${repoId}/git/peek?fresh=1&ws=${id}`)).json?.counts?.staged === 2, JSON.stringify((await api(`/api/items/${repoId}/git/peek?fresh=1&ws=${id}`)).json?.counts));
s = await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["a.txt"], staged: false });
ok("un-stage: accepted", s.status === 200 && s.json?.ok === true, JSON.stringify(s.json));
ok("un-stage: the index gave it back", !(await g(["diff", "--cached", "--name-only"], REPO)).out.split("\n").includes("a.txt"));
ok("un-stage: the file on disk is untouched", (await fs.readFile(path.join(REPO, "a.txt"), "utf8")).includes("CHANGED"));

/* the gates */
ok("stage: an unknown path is refused", (await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["nope.txt"] })).status >= 400);
ok("stage: traversal out of the folder is refused", (await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["../outside.txt"] })).status >= 400);
ok("stage: an absolute path is refused", (await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["/etc/hosts"] })).status >= 400);
ok("stage: an empty list is refused, not treated as everything", (await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: [] })).status === 400);
ok("stage: nothing but a path list is understood — no flags", (await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["a.txt", "--all"] })).status >= 400);
ok("stage: a sheet on another desk is 404, not a write into someone's repo",
  (await api(`/api/items/${repoId}/git/stage?ws=not-a-desk`, "POST", { paths: ["a.txt"] })).status === 404);
const evil = await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["a.txt"] }, { Origin: "http://127.0.0.1:9999" });
ok("stage: a page that isn't the desk is turned away", evil.status === 403, JSON.stringify(evil.json));
const verb = await api(`/api/items/${repoId}/git/checkout?ws=${id}`, "POST", { paths: ["a.txt"] });
ok("there is no route for a git verb the desk never offers", verb.status === 404, JSON.stringify(verb.json));
ok("and the read side still answers for every file it lists", (await api(`/api/items/${repoId}/git/diff?file=a.txt&ws=${id}`)).status === 200);

/* ---------------- committing ---------------- */
ok("commit: an empty message is refused", (await api(`/api/items/${repoId}/git/commit?ws=${id}`, "POST", { message: "  " })).status === 400);
await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["new.txt", "gone.txt"] });
let c = await api(`/api/items/${repoId}/git/commit?ws=${id}`, "POST", { message: "--provoke\n\n#77 keep this line\n\nbody text" });
ok("commit: a message that starts with a dash and holds a # line commits", c.status === 200 && c.json?.ok === true, JSON.stringify(c.json));
const stored = (await g(["log", "-1", "--format=%B"], REPO)).out;
ok("commit: git stored the whole message, both odd lines intact", stored.startsWith("--provoke") && stored.includes("#77 keep this line") && stored.includes("body text"), JSON.stringify(stored));
ok("commit: the answer names the commit it made", /^[0-9a-f]{7,}$/.test(c.json?.head?.sha || ""), JSON.stringify(c.json?.head));
ok("commit: the staged files are gone from the change list", !(await api(`/api/items/${repoId}/git/peek?fresh=1&ws=${id}`)).json?.files?.some((f) => f.path === "new.txt"));
ok("commit: a commit stays local — the remote never heard of it", (await shaOnRemote()) !== (await localSha()));
ok("commit: with nothing staged it says so rather than making an empty commit",
  (await (async () => { await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["a.txt"], staged: false }); return api(`/api/items/${repoId}/git/commit?ws=${id}`, "POST", { message: "nothing staged here" }); })()).status === 409);

/* ---------------- pushing ---------------- */
const before = await shaOnRemote();
let p = await api(`/api/items/${repoId}/git/push?ws=${id}`, "POST", {});
ok("push: sends the branch", p.status === 200 && p.json?.ok === true, JSON.stringify(p.json));
ok("push: the bare remote really moved", (await shaOnRemote()) === (await localSha()) && (await shaOnRemote()) !== before, `${before?.slice(0, 7)} → ${(await shaOnRemote())?.slice(0, 7)}`);
ok("push: the panel is told the branch is even", (await api(`/api/items/${repoId}/git/peek?fresh=1&ws=${id}`)).json?.ahead === 0);

/* the remote goes ahead behind our back */
const OTHER = path.join(FIX, "other");
await fs.mkdir(FIX, { recursive: true });
await g(["clone", BARE, OTHER, "-b", "main"], FIX);
await g(["config", "user.email", "other@example.com"], OTHER);
await g(["config", "user.name", "Someone Else"], OTHER);
await fs.writeFile(path.join(OTHER, "theirs.txt"), "from the other clone\n");
await g(["add", "-A"], OTHER); await g(["commit", "-m", "someone else got there first"], OTHER);
await g(["push"], OTHER);
await W("mine.txt", "local work\n");
await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["mine.txt"] });
await api(`/api/items/${repoId}/git/commit?ws=${id}`, "POST", { message: "a commit that will be refused" });
p = await api(`/api/items/${repoId}/git/push?ws=${id}`, "POST", {});
ok("push: a rejected push is a 409, not a shrug", p.status === 409, JSON.stringify(p));
ok("push: the refusal says DeskWork won't pull and points at a terminal", /won't pull/i.test(p.json?.error || "") && /terminal/.test(p.json?.error || ""), String(p.json?.error).slice(0, 110));
ok("push: a refused push leaves the local commit where it was", (await g(["log", "-1", "--format=%s"], REPO)).out.trim() === "a commit that will be refused");

/* ---------------- the client half ----------------
   The browser is asked nothing the server could not be asked: does the panel show what the index
   really holds, does a click move it, does the commit button wait for a message, and does the push
   ask once and name the branch it means. Every expectation here is measured against a fresh peek
   rather than a hard-coded state, because the fixture has already been written to by the section
   above and a probe that assumes its own starting point is a probe that fails for the wrong reason. */
const { startChrome, connect, sleep } = await import(path.join(process.env.KW_PROBE_LIB || import.meta.dirname, "cdp.mjs"));
/* catch the fixture up with the remote after the rejection test above, so the client half starts
   where a human's branch normally starts: ahead of the remote, not arguing with it */
const caught = await g(["-c", "rebase.autoStash=true", "-c", "user.email=p@e.com", "-c", "user.name=Desk Probe", "pull", "--rebase", "origin", "main"], REPO);
if (caught.code !== 0) console.log("fixture could not catch up with its remote:", caught.err);

/* a fresh working state to look at, including one file staged and then edited again */
await W("a.txt", "one\ntwo CHANGED AGAIN\nthree\n");
await W("f.txt", "staged content\n"); await g(["add", "f.txt"], REPO); await W("f.txt", "staged content\n…edited again\n");
await W("brandnew.txt", "untracked again\n");

await startChrome(`${BASE}/?ws=${id}`);
const ch = await connect(String(new URL(BASE).port));
await sleep(2400);
await ch.js(`(() => { document.querySelector('.sheet[data-id="${repoId}"] .diff').click(); return true; })()`);
await sleep(1600);

const peekNow = async () => (await api(`/api/items/${repoId}/git/peek?fresh=1&ws=${id}`)).json;
const bar = () => ch.js(`(() => {
  const q = (s) => document.querySelector(s);
  const rows = [...document.querySelectorAll('#diffList .dfile')];
  return {
    open: !q('#diffScrim').classList.contains('hidden'),
    barShown: !q('#commitBar').classList.contains('hidden'),
    tally: q('#commitTally').textContent,
    note: q('#commitNote').className + '|' + q('#commitNote').textContent,
    msg: q('#commitMsg').value,
    paneFile: q('#diffPane .dpane-meta b')?.textContent || "",
    commit: { text: q('#commitBtn').textContent, off: q('#commitBtn').disabled, title: q('#commitBtn').title },
    push: { text: q('#pushBtn').textContent, off: q('#pushBtn').disabled, title: q('#pushBtn').title },
    stageAll: q('#stageAll').disabled, unstageAll: q('#unstageAll').disabled,
    ask: q('#pushAsk').classList.contains('hidden') ? '' : q('#pushAsk').textContent,
    files: rows.map((r) => ({ path: r.dataset.path, checked: r.querySelector('.stg')?.getAttribute('aria-checked'), boxOff: r.querySelector('.stg')?.disabled, n: r.querySelector('.n')?.textContent })),
    toasts: [...document.querySelectorAll('#toaster .toast')].map((t) => t.textContent),
  };
})()`);
const rowOf = (ui, p) => ui.files.find((f) => f.path === p);
const tick = async (p) => { await ch.js(`(() => { const r = [...document.querySelectorAll('#diffList .dfile')].find(x => x.dataset.path === ${JSON.stringify(p)}); if (!r) return false; r.querySelector('.stg').click(); return true; })()`); await sleep(1500); };
const typeMsg = async (m) => { await ch.js(`(() => { const t = document.querySelector('#commitMsg'); t.value = ${JSON.stringify(m)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await sleep(500); };

let ui = await bar();
let pk = await peekNow();
const want = Object.fromEntries((pk.files || []).map((f) => [f.path, String(!!f.staged)]));
ok("the panel opens with a staging bar", ui.open && ui.barShown, JSON.stringify(ui).slice(0, 80));
ok("every tick box shows what the index really holds",
  ui.files.length === (pk.files || []).length && ui.files.every((f) => f.checked === want[f.path] || (f.boxOff === true && f.checked === null)),
  JSON.stringify(ui.files.map((f) => `${f.path}:${f.checked}`)));
const both = (pk.files || []).find((f) => f.staged && f.unstaged);
ui = await bar();
ok("a file staged and edited again says so in its row", !!both && /edited after/i.test(rowOf(ui, both.path)?.n || ""), JSON.stringify(rowOf(ui, both?.path || "")));
ok("the tally counts staged and not-staged apart", /staged/.test(ui.tally) && /not staged/.test(ui.tally), ui.tally);
ok("the commit button waits for a message", ui.commit.off === true && (!pk.counts.staged ? /nothing is staged/i.test(ui.commit.title) : /what this commit is for/i.test(ui.commit.title)),
  JSON.stringify(ui.commit));
ok("the push button says where it would go, or says there is nothing to send",
  /origin\/main/.test(ui.push.text) || /nothing to push/i.test(ui.push.text), JSON.stringify(ui.push));

/* tick one unstaged file: the count moves, the pane does not */
const target = (pk.files || []).find((f) => !f.staged && !f.conflict && !f.submodule);
const stagedBefore = pk.counts.staged;
const paneBefore = ui.paneFile;
await tick(target.path);
ui = await bar(); pk = await peekNow();
ok(`ticking ${target.path} stages it in the repo`, pk.counts.staged === stagedBefore + 1, `${stagedBefore} → ${pk.counts.staged}`);
ok("and the row the panel shows agrees with the index", rowOf(ui, target.path)?.checked === "true", JSON.stringify(rowOf(ui, target.path)));
ok("the tally counts what the repo says, not what was clicked", new RegExp(`${pk.counts.staged} staged`).test(ui.tally), ui.tally);
ok("ticking a box does not send the pane to another file", ui.paneFile === paneBefore, `${paneBefore} → ${ui.paneFile}`);

/* un-tick it: the index gives it back and the file on disk is untouched */
const diskBefore = (await fs.readFile(path.join(REPO, target.path === "gone.txt" ? "a.txt" : target.path), "utf8").catch(() => ""));
await tick(target.path);
ui = await bar(); pk = await peekNow();
ok("un-ticking takes it out of the commit", pk.counts.staged === stagedBefore && rowOf(ui, target.path)?.checked === "false", JSON.stringify(rowOf(ui, target.path)));
const diskAfter = (await fs.readFile(path.join(REPO, target.path === "gone.txt" ? "a.txt" : target.path), "utf8").catch(() => ""));
ok("and nothing on disk moved", diskBefore === diskAfter);

/* the keyboard's turn: a repaint after a write must not move the human's place in the list */
await tick(target.path);
const kb = await ch.js(`(() => {
  const r = [...document.querySelectorAll('#diffList .dfile')].find(x => x.dataset.path === ${JSON.stringify(target.path)});
  const box = r.querySelector('.stg'); box.focus();
  return { same: document.activeElement === box, active: document.activeElement.tagName + '.' + (document.activeElement.className || 'body'), hasFocus: document.hasFocus() };
})()`);
await ch.js(`(() => { const b = document.activeElement; b.dispatchEvent(new KeyboardEvent('keydown',{key:' ',bubbles:true})); b.click(); return true; })()`);
await sleep(1600);
const kbAfter = await ch.js(`(() => {
  const a = document.activeElement, r = a?.closest?.('#diffList .dfile');
  return { path: r?.dataset.path || '', box: a?.classList.contains('stg') === true, checked: a?.getAttribute('aria-checked') };
})()`);
ok("a key pressed on a tick box stays on that tick box after the repaint",
  kb.same === true && kbAfter.path === target.path && kbAfter.box === true, JSON.stringify({ kb, kbAfter }));

/* stage the rest with one button, then commit what the tick boxes hold */
await ch.js(`(() => { document.querySelector('#stageAll').click(); return true; })()`);
await sleep(1600);
ui = await bar(); pk = await peekNow();
ok("stage all puts every file here in the index", pk.counts.staged === (pk.files || []).filter((f) => !f.conflict && !f.submodule).length && ui.unstageAll === false,
  JSON.stringify(pk.counts));
const stagedList = (pk.files || []).filter((f) => f.staged).map((f) => f.path).sort();
await typeMsg("the probe's own commit");
ui = await bar();
ok("with a message written, the commit button wakes up", ui.commit.off === false && /commit \d+ files?/.test(ui.commit.text), JSON.stringify(ui.commit));
const remoteBefore = await shaOnRemote();
await ch.js(`(() => { document.querySelector('#commitBtn').click(); return true; })()`);
await sleep(2200);
ui = await bar(); pk = await peekNow();
ok("commit writes exactly what was ticked", (await g(["show", "--format=", "--name-only", "HEAD"], REPO)).out.trim().split("\n").sort().join(",") === stagedList.join(","),
  (await g(["show", "--format=", "--name-only", "HEAD"], REPO)).out.trim().replace(/\n/g, ","));
ok("commit says so, with the sha it made", ui.toasts.some((t) => /committed [0-9a-f]{7} — the probe's own commit/.test(t)), JSON.stringify(ui.toasts));
ok("the message box empties once it has been used", ui.msg === "", JSON.stringify(ui.msg));
ok("the list empties too, and the panel still stands", (pk.files || []).length === 0 && ui.open === true, JSON.stringify((pk.files || []).map((f) => f.path)));
ok("commit is asleep again with nothing staged", ui.commit.off === true && /nothing is staged/i.test(ui.commit.title), JSON.stringify(ui.commit));
ok("a commit stays on this machine — the remote never heard of it", (await shaOnRemote()) === remoteBefore, remoteBefore?.slice(0, 7));

/* the two-click push */
ui = await bar();
ok("the push button woke up with the new commit", ui.push.off === false && /push to origin\/main/.test(ui.push.text), JSON.stringify(ui.push));
await ch.js(`(() => { document.querySelector('#pushBtn').click(); return true; })()`);
await sleep(500);
ui = await bar();
ok("push asks first, and names the branch it means", /push \d+ commits? to origin\/main\?/.test(ui.ask), JSON.stringify(ui.ask));
ok("the ask can be refused, in words", /not yet/i.test(ui.ask) && /yes, push/i.test(ui.ask));
ok("asking is not pushing", (await shaOnRemote()) === remoteBefore);
await ch.js(`(() => { [...document.querySelectorAll('#pushAsk button')].find(b => /not yet/i.test(b.textContent))?.click(); return true; })()`);
await sleep(400);
ui = await bar();
ok("refusing the push leaves the remote exactly where it was", ui.ask === "" && (await shaOnRemote()) === remoteBefore);

await ch.js(`(() => { document.querySelector('#pushBtn').click(); return true; })()`);
await sleep(400);
await ch.js(`(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
await sleep(400);
ui = await bar();
ok("one Escape closes the ask and keeps the panel", ui.ask === "" && ui.open === true, JSON.stringify({ ask: ui.ask, open: ui.open }));
ok("Escape did not push anything either", (await shaOnRemote()) === remoteBefore);

await ch.js(`(() => { document.querySelector('#pushBtn').click(); return true; })()`);
await sleep(400);
await ch.js(`(() => { [...document.querySelectorAll('#pushAsk button')].find(b => /yes, push/i.test(b.textContent))?.click(); return true; })()`);
await sleep(3000);
ui = await bar();
ok("the confirmed push reaches the remote", (await shaOnRemote()) === (await localSha()), `${remoteBefore?.slice(0, 7)} → ${(await shaOnRemote())?.slice(0, 7)}`);
ok("the panel reports where it went", ui.toasts.some((t) => /pushed to origin\/main/.test(t)), JSON.stringify(ui.toasts));
ui = await bar();
ok("once the remote has everything, the push button says so", ui.push.off === true && /nothing to push/i.test(ui.push.text), JSON.stringify(ui.push));

/* a conflicted file must not offer a tick box, and must not be stageable by any route either */
await g(["checkout", "-b", "theirs", "main"], REPO);
await W("merge.txt", "base\ntheirs\n"); await g(["commit", "-am", "theirs"], REPO);
await g(["checkout", "main"], REPO);
await W("merge.txt", "base\nmine\n"); await g(["commit", "-am", "mine"], REPO);
await g(["merge", "theirs"], REPO);
await ch.js(`(() => { document.querySelector('#diffAgain').click(); return true; })()`);
await sleep(2000);
ui = await bar();
const cm = rowOf(ui, "merge.txt");
ok("a conflicted file has no usable tick box", !!cm && cm.boxOff === true && cm.checked === null, JSON.stringify(cm));
const cmStage = await api(`/api/items/${repoId}/git/stage?ws=${id}`, "POST", { paths: ["merge.txt"] });
ok("and no route stages it either", cmStage.status === 409 && /merge/i.test(cmStage.json?.error || ""), JSON.stringify(cmStage.json));

const pageErrors = await ch.js(`(() => (window.__errors || []).slice(0, 5))()`).catch(() => null);
ok("the page threw nothing while all of this ran", !pageErrors || pageErrors.length === 0, JSON.stringify(pageErrors));

console.log(fails ? `\n${fails} FAILURE${fails === 1 ? "" : "S"}` : "\nall clear");
process.exit(fails ? 1 : 0);
