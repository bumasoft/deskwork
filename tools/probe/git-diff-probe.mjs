/* Git peek probe — the Δ on a folder sheet, and the three routes behind it.
 *
 * Builds a throwaway repo under /tmp/kw-rig whose working state exercises every case the pane can
 * meet, links it onto a rig desk as a folder sheet, and walks the routes: the probe, the peek (list +
 * counts + context), the per-file patch, and the four gates a `?file=` has to pass. Then the client
 * half: does the Δ actually appear on the sheet, and does the panel actually paint a patch?
 *
 * Everything here is read-only by construction — the probe also asserts the repo's own index was
 * never rewritten while it was looking.
 *
 * Run: node tools/probe/git-diff-probe.mjs            (expects the rig on :8899, see rig/)
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";

const BASE = process.env.KW_BASE || "http://127.0.0.1:8899";
const FIX = "/tmp/kw-rig/gitfix";
const REPO = path.join(FIX, "repo");
let fails = 0;
const ok = (n, c, x = "") => { console.log(`VERDICT ${c ? "PASS" : "FAIL"} — ${n}${x ? " · " + x : ""}`); if (!c) fails++; };

const g = (argv, cwd, allowExit = [0]) =>
  new Promise((res) => execFile("/usr/bin/git", ["-c", "core.fsmonitor=false", "--no-optional-locks", ...argv],
    { cwd, maxBuffer: 8 << 20, env: { ...process.env, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_PAGER: "cat", GIT_EXTERNAL_DIFF: "" } },
    (e, stdout, stderr) => res({ exitCode: e?.code ?? 0, stdout: stdout || "", stderr: stderr || "" })));

async function api(p, method = "GET", body) {
  const r = await fetch(BASE + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const sheet = (r) => r.json?.item || r.json; // some routes hand back the sheet, some wrap it

/* ---------------- the fixture ---------------- */
await fs.rm(FIX, { recursive: true, force: true });
await fs.mkdir(REPO, { recursive: true });
await g(["init"], REPO);
await g(["config", "user.email", "probe@example.com"], REPO);
await g(["config", "user.name", "Desk Probe"], REPO);
await g(["config", "diff.external", "/usr/bin/false"], REPO); // a real repo has these; peek must ignore it
const W = (p, s) => fs.writeFile(path.join(REPO, p), s, "utf8");
/* The order matters: every commit first, the working state last. A `git commit -a` in the middle of
   this list would quietly swallow half the changes the probe is trying to observe. */
await W(".gitignore", "ignored/\n");
await fs.mkdir(path.join(REPO, "ignored"), { recursive: true });
await W("ignored/secret.txt", "do not list me\n");
await W("a.txt", "one\ntwo\nthree\n");
await W("b.txt", "alpha\nbeta\ngamma\n");
await W("gone.txt", "i am about to be deleted\n");
await W("with space.md", "# a title\n\nprose\n");
await W("\u00fcn\u00efcode.md", "caf\u00e9\n");
await W("bin.dat", "v1\n");
await W("merge.txt", "base\n");
await fs.mkdir(path.join(REPO, "sub"), { recursive: true });
await W("sub/c.txt", "sub one\nsub two\n");
await W("-pretty.txt", "a name that looks like a flag\n");
await W("link.txt", "the link's own contents\n");
await W("script.sh", "#!/bin/sh\necho hi\n");
await W("misnamed.txt", "this one is about to be moved\nline two\nline three\nline four\n");
await g(["add", "-A"], REPO);
await g(["commit", "-m", "the baseline commit"], REPO);

// an unmerged file, so the "we won't touch it" pane is a real one and not a mock
await g(["checkout", "-b", "other"], REPO);
await W("merge.txt", "base\ntheirs\n"); await g(["commit", "-am", "theirs"], REPO);
await g(["checkout", "master"], REPO);
await W("merge.txt", "base\nmine\n"); await g(["commit", "-am", "mine"], REPO);
await g(["merge", "other"], REPO); // leaves the tree conflicted

/* ---- the working state the pane is supposed to show ---- */
await W("a.txt", "one\ntwo CHANGED\nthree\nfour NEW\n"); // modified, unstaged
await W("b.txt", "alpha\nBETA staged\ngamma\n"); await g(["add", "b.txt"], REPO);
await W("b.txt", "alpha\nBETA staged\ngamma tail\n"); // ...and modified again on top of the staging
await g(["rm", "-q", "gone.txt"], REPO); // deleted, staged
await W("with space.md", "# a title\n\nprose that changed\n");
await W("\u00fcn\u00efcode.md", "caf\u00e9 \u2615\n");
await W("bin.dat", "v2 with different bytes \x00\x01\x02\n");
await W("sub/c.txt", "sub one\nsub two CHANGED\nsub three\n");
await W("-pretty.txt", "a name that looks like a flag, edited\n");
await W("untracked.txt", "nobody has tracked me yet\n");
await fs.mkdir(path.join(REPO, "untracked dir"), { recursive: true });
await W("untracked dir/nested.txt", "new, in a new directory\n");
await fs.symlink("a.txt", path.join(REPO, "link-to-a.txt")); // a new symlink, mode 120000 in git's eye
// an embedded repository, which git reports as one submodule entry rather than its whole file tree
await fs.mkdir(path.join(REPO, "vendor/nested"), { recursive: true });
await g(["init"], path.join(REPO, "vendor/nested"));
await fs.writeFile(path.join(REPO, "vendor/nested/readme.md"), "mine\n");
await g(["add", "-A"], path.join(REPO, "vendor/nested"));
await g(["commit", "-m", "nested work"], path.join(REPO, "vendor/nested"));
await g(["add", "vendor/nested"], REPO);
await fs.chmod(path.join(REPO, "script.sh"), 0o755); // a mode-only change: git writes a header and no lines
await g(["mv", "misnamed.txt", "renamed/misnamed.txt"], REPO).catch(() => {});
await fs.mkdir(path.join(REPO, "renamed"), { recursive: true });
await g(["mv", "misnamed.txt", "renamed/misnamed.txt"], REPO); // a move, which --no-renames reports as A + D

await fs.mkdir(path.join(FIX, "plain"), { recursive: true });
await fs.writeFile(path.join(FIX, "plain", "just-a-file.md"), "nothing to do with git\n");
// an empty repo — created, never committed to
await fs.mkdir(path.join(FIX, "empty-repo"), { recursive: true });
await g(["init"], path.join(FIX, "empty-repo"));
await fs.writeFile(path.join(FIX, "empty-repo", "loose.txt"), "unborn\n");
// a committed file moved with no edit in it: read without rename detection this is "4 lines added
// somewhere, 4 lines deleted elsewhere", which is a story no human recognises
await fs.mkdir(path.join(REPO, "moved"), { recursive: true });
await g(["mv", "link.txt", "moved/link.txt"], REPO);

// a repo reached through a symlink: toplevel and the linked path are different strings
await fs.symlink(REPO, path.join(FIX, "pretty-name"));
// a committed file moved with no edit in it: read without rename detection this is "4 lines added
// somewhere, 4 lines deleted elsewhere", which is a story no human recognises
await fs.mkdir(path.join(REPO, "moved"), { recursive: true });
await g(["mv", "link.txt", "moved/link.txt"], REPO);

const headNow = (await g(["rev-parse", "--short", "HEAD"], REPO)).stdout.trim();

const indexBefore = fsSync.statSync(path.join(REPO, ".git/index"));

/* ---------------- the desk ---------------- */
const desk = sheet(await api("/api/workspaces", "POST", { name: "probe-git" }));
const id = desk.id;
if (!id) { console.log("VERDICT FAIL — could not create a rig desk"); console.log("1 FAILURE"); process.exit(1); }
const link = async (p) => sheet(await api(`/api/items/folder?ws=${id}`, "POST", { path: p }));
const repoSheet = await link(REPO);
const plainSheet = await link(path.join(FIX, "plain"));
const subSheet = await link(path.join(REPO, "sub"));
const bornSheet = await link(path.join(FIX, "empty-repo"));
const symSheet = await link(path.join(FIX, "pretty-name"));
const repoId = repoSheet?.id, plainId = plainSheet?.id, subId = subSheet?.id, bornId = bornSheet?.id, symId = symSheet?.id;
ok("five folder sheets linked", !!(repoId && plainId && subId && bornId && symId));

/* ---------------- the probe route ---------------- */
const pr = await api(`/api/items/${repoId}/git?ws=${id}`);
ok("probe: a repo answers repo:true with counts", pr.status === 200 && pr.json?.repo === true && pr.json?.counts?.files > 0,
  JSON.stringify(pr.json));
ok("probe: the branch is named", /^(master|main|mine|other)$/.test(pr.json?.branch || ""), String(pr.json?.branch));
ok("probe: untracked files are counted apart from the diff total", (pr.json?.counts?.new || 0) >= 2, JSON.stringify(pr.json?.counts));
const plain = await api(`/api/items/${plainId}/git?ws=${id}`);
ok("probe: a plain folder answers 200 repo:false, not an error", plain.status === 200 && plain.json?.repo === false, JSON.stringify(plain.json));
const sub = await api(`/api/items/${subId}/git?ws=${id}`);
ok("probe: a linked SUBFOLDER of a repo is a repo (its root is the repo, not the folder)", sub.status === 200 && sub.json?.repo === true && sub.json?.root === fsSync.realpathSync(REPO),
  JSON.stringify(sub.json?.root));
const born = await api(`/api/items/${bornId}/git?ws=${id}`);
ok("probe: a repo with no commit is still a repo, with nothing to compare", born.json?.repo === true && born.json?.noCommits === true, JSON.stringify(born.json));
const sym = await api(`/api/items/${symId}/git?ws=${id}`);
ok("probe: through a symlink, the root is the realpath, not the link", sym.json?.repo === true && sym.json?.root === fsSync.realpathSync(REPO),
  JSON.stringify(sym.json?.root));
const notFolder = await api(`/api/items/nope/git?ws=${id}`);
ok("probe: an unknown sheet is 404, not 500", notFolder.status === 404, JSON.stringify(notFolder.json));

/* ---------------- the peek ---------------- */
const pk = await api(`/api/items/${repoId}/git/peek?ws=${id}`);
const f = (p) => (pk.json?.files || []).find((x) => x.path === p);
ok("peek: lists every changed file inside the prefix", (pk.json?.files || []).length === pk.json?.counts?.files, `${(pk.json?.files || []).length} listed`);
ok("peek: a modified file is M with +1/−1 against the baseline", f("a.txt")?.code === "M" && f("a.txt").added === 2 && f("a.txt").removed === 1,
  JSON.stringify(f("a.txt")));
ok("peek: a staged-then-modified file is listed once", (pk.json?.files || []).filter((x) => x.path === "b.txt").length === 1, JSON.stringify(f("b.txt")));
ok("peek: a deleted file is D", f("gone.txt")?.code === "D", JSON.stringify(f("gone.txt")));
ok("peek: an untracked file is ?", f("untracked.txt")?.code === "?", JSON.stringify(f("untracked.txt")));
ok("peek: a name that looks like a flag is a path, not an argument", f("-pretty.txt")?.code === "M", JSON.stringify(f("-pretty.txt")));
ok("peek: spaces in a path survive", f("with space.md")?.code === "M", JSON.stringify(f("with space.md")));
ok("peek: non-ASCII in a path survives", f("ünïcode.md")?.code === "M", JSON.stringify(f("ünïcode.md")));
ok("peek: a new symlink is reported by name", f("link-to-a.txt")?.code === "?", JSON.stringify(f("link-to-a.txt")));
ok("peek: gitignored files never appear", !pk.json?.files?.some((x) => x.path.startsWith("ignored/")), JSON.stringify((pk.json?.files || []).map((x) => x.path)));
ok("peek: a nested repo is one submodule entry, not its whole file tree",
  (() => { const v = (pk.json?.files || []).filter((x) => x.path.startsWith("vendor/")); return v.length === 1 && v[0].code === "S" && v[0].path === "vendor/nested"; })(),
  JSON.stringify((pk.json?.files || []).filter((x) => x.path.startsWith("vendor/"))));
ok("peek: a binary file is flagged, not counted as lines", f("bin.dat")?.binary === true, JSON.stringify(f("bin.dat")));
ok("peek: an unmerged file is C", f("merge.txt")?.code === "C" && f("merge.txt").conflict === true, JSON.stringify(f("merge.txt")));
ok("peek: a mode-only change is listed with no lines", f("script.sh")?.code === "M" && f("script.sh").added === 0 && f("script.sh").removed === 0,
  JSON.stringify(f("script.sh")));
ok("peek: a moved file is one row, under its new name, saying where it came from",
  f("moved/link.txt")?.code === "R" && f("moved/link.txt")?.from === "link.txt" && f("moved/link.txt").added === 0
    && !pk.json.files.some((x) => x.path === "link.txt"),
  JSON.stringify(f("moved/link.txt")));
ok("peek: the list never shows the same change twice under two names",
  new Set((pk.json?.files || []).map((x) => x.path)).size === (pk.json?.files || []).length);
ok("peek: counts agree with the list once the cap is allowed for",
  pk.json?.counts?.files >= (pk.json?.files || []).length && pk.json?.counts?.new === (pk.json?.files || []).filter((x) => x.code === "?").length,
  JSON.stringify(pk.json?.counts));
ok("peek: the head commit is named", /^[0-9a-f]{7,}$/.test(pk.json?.head?.sha || "") && /mine|baseline/.test(pk.json?.head?.subject || ""),
  JSON.stringify(pk.json?.head));
ok("peek: the conflict is said out loud", (pk.json?.conflicts || 0) >= 1, String(pk.json?.conflicts));
ok("peek: an uncapped repo does not claim to be truncated", pk.json?.truncated === false, String(pk.json?.truncated));

const subPk = await api(`/api/items/${subId}/git/peek?ws=${id}`);
ok("peek: a subfolder link lists only its own files, by their own paths",
  (subPk.json?.files || []).length === 1 && subPk.json?.files[0].path === "c.txt" && subPk.json?.files[0].code === "M",
  JSON.stringify(subPk.json?.files));
ok("peek: the outside-prefix context is counted for the subfolder", subPk.json?.outsidePrefix >= 8, String(subPk.json?.outsidePrefix));
const bornPk = await api(`/api/items/${bornId}/git/peek?ws=${id}`);
ok("peek: an unborn repo is not an error, and says everything is new",
  bornPk.status === 200 && bornPk.json?.repo === true && bornPk.json?.noCommits === true && (bornPk.json?.files || []).length === 1 && bornPk.json.files[0].code === "?",
  JSON.stringify(bornPk.json?.files));

/* ---------------- the patch ---------------- */
const dp = await api(`/api/items/${repoId}/git/diff?file=${encodeURIComponent("a.txt")}&ws=${id}`);
ok("patch: a modified file returns a unified diff", dp.status === 200 && dp.json?.kind === "patch" && /^@@ /m.test(dp.json.patch) && dp.json.patch.includes("+two CHANGED"),
  JSON.stringify(dp.json?.patch)?.slice(0, 90));
const dpWs = await api(`/api/items/${repoId}/git/diff?file=a.txt&ignorews=1&ws=${id}`);
ok("patch: the whitespace flag answers the same shape", dpWs.status === 200 && dpWs.json?.kind === "patch");
const dnew = await api(`/api/items/${repoId}/git/diff?file=untracked.txt&ws=${id}`);
ok("patch: an untracked file is synthesized from its bytes", dnew.json?.kind === "patch" && dnew.json.patch.includes("++") && dnew.json.patch.includes("+nobody has tracked me yet"),
  JSON.stringify(dnew.json?.patch)?.slice(0, 90));
const dgone = await api(`/api/items/${repoId}/git/diff?file=gone.txt&ws=${id}`);
ok("patch: a deleted file shows its removal", dgone.json?.kind === "patch" && dgone.json.patch.includes("-i am about to be deleted"), JSON.stringify(dgone.json?.patch)?.slice(0, 80));
const dbin = await api(`/api/items/${repoId}/git/diff?file=bin.dat&ws=${id}`);
ok("patch: a binary file says so instead of printing bytes", dbin.json?.kind === "binary" && !/\x00/.test(JSON.stringify(dbin.json)), JSON.stringify(dbin.json));
const dsub = await api(`/api/items/${repoId}/git/diff?file=vendor/nested&ws=${id}`);
ok("patch: a submodule is refused politely", dsub.json?.kind === "submodule", JSON.stringify(dsub.json));
const dconf = await api(`/api/items/${repoId}/git/diff?file=merge.txt&ws=${id}`);
ok("patch: an unmerged file is refused, not printed with markers", dconf.json?.kind === "conflict", JSON.stringify(dconf.json));
const dlink = await api(`/api/items/${repoId}/git/diff?file=link.txt&ws=${id}`);
ok("gate: a file git did not list is refused before it is read", dlink.status === 400, `${dlink.status} ${JSON.stringify(dlink.json)}`);
const dsub2 = await api(`/api/items/${subId}/git/diff?file=c.txt&ws=${id}`);
ok("patch: the subfolder link resolves its own path (no ../../../)", dsub2.json?.kind === "patch" && dsub2.json.patch.includes("+sub two CHANGED"),
  JSON.stringify(dsub2.json)?.slice(0, 90));
const dname = await api(`/api/items/${repoId}/git/diff?file=${encodeURIComponent("-pretty.txt")}&ws=${id}`);
ok("patch: a leading-dash filename is read, not parsed as a flag", dname.json?.kind === "patch" && dname.json.patch.includes("edited"),
  JSON.stringify(dname.json)?.slice(0, 80));
const duni = await api(`/api/items/${repoId}/git/diff?file=${encodeURIComponent("ünïcode.md")}&ws=${id}`);
ok("patch: a non-ASCII filename is read", duni.json?.kind === "patch" && duni.json.patch.includes("café"), JSON.stringify(duni.json)?.slice(0, 80));

/* ---------------- the gates ---------------- */
const gate = async (label, qs, want = [400]) => {
  const r = await api(`/api/items/${repoId}/git/diff?${qs}&ws=${id}`);
  ok(label, want.includes(r.status), `${r.status} ${JSON.stringify(r.json)?.slice(0, 70)}`);
};
await gate("gate: absolute path refused", "file=" + encodeURIComponent("/etc/passwd"));
await gate("gate: traversal refused", "file=" + encodeURIComponent("../../../../etc/passwd"));
await gate("gate: traversal that resolves inside is still refused", "file=" + encodeURIComponent("sub/../a.txt"));
await gate("gate: .git is off limits", "file=" + encodeURIComponent(".git/config"));
await gate("gate: a clean file is not a diffable file", "file=link.txt");
await gate("gate: an ignored file is not a diffable file", "file=ignored/secret.txt");
await gate("gate: a missing file= is 400", "x=1");
const gateRoot = await api(`/api/items/${repoId}/git/diff?file=${encodeURIComponent(path.join(REPO, "a.txt"))}&ws=${id}`);
ok("gate: the repo's own absolute path is refused too", [400].includes(gateRoot.status), String(gateRoot.status));
const wrongDesk = await fetch(`${BASE}/api/items/${repoId}/git?ws=nonexistent-desk`);
ok("probe on another desk's sheet is 404, not a leak", wrongDesk.status === 404, String(wrongDesk.status));

/* ---------------- read-only, in fact ---------------- */
const indexAfter = fsSync.statSync(path.join(REPO, ".git/index"));
ok("the repo's index was never rewritten while we looked", indexBefore.ino === indexAfter.ino && indexBefore.mtimeMs === indexAfter.mtimeMs,
  `${indexBefore.ino} → ${indexAfter.ino}`);
const lockLeft = fsSync.existsSync(path.join(REPO, ".git/index.lock"));
ok("no lock file left behind", !lockLeft);
const headAfter = (await g(["rev-parse", "--short", "HEAD"], REPO)).stdout.trim();
ok("HEAD never moved", headAfter === headNow && headAfter === pk.json?.head?.sha, `${headAfter} vs ${headNow} / peek ${pk.json?.head?.sha}`);

/* ---------------- the ink, measured ----------------
   The dark theme darkens the desk and leaves the paper light, but its paper is the darkest one
   (#f1e7cd) and every row wash is lighter than it — so a colour that clears 4.5:1 against the dark
   paper clears the panel everywhere. Checked against the stylesheet rather than a screenshot so a
   future edit to a token fails here instead of on a screen. */
const APP = process.env.KW_REPO || process.cwd(); // the rig root: kick.sh copies public/ here
const css = await fs.readFile(path.join(APP, "public/app.css"), "utf8");
const block = css.slice(css.indexOf("what changed in a linked folder"), css.indexOf(".modal .md { font:"));
const vars = {};
for (const m of css.matchAll(/(--[a-z-]+):\s*#([0-9a-f]{6})/g)) vars[m[1]] = m[2];
const hex = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (c) => { const f = (v) => (v /= 255, v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); const [r, g, b] = c.map(f); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const against = (h) => { const a = lum(hex(h)), b = lum(hex("f1e7cd")); return ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)); };
// only the colours that set type: `--paper-edge` is a rule and a border, and 1px lines are exempt
const inks = [...block.matchAll(/(?:^|[;{\s])color:\s*var\((--[a-z-]+)\)/g)].map((m) => m[1])
  .filter((v) => v !== "--paper-edge");
const weak = [...new Set(inks)].filter((v) => !vars[v] || against(vars[v]) < 4.5);
ok("every ink the panel sets type with passes 4.5:1 on the darkest paper", weak.length === 0,
  JSON.stringify(weak.map((v) => `${v}=${vars[v] || "?"}:${vars[v] ? against(vars[v]).toFixed(2) : "—"}`)));
const dimmed = block.match(/opacity:\s*\.[0-9]/g);
ok("nothing in the panel is dimmed by transparency", !dimmed, JSON.stringify(dimmed));
ok("the diff panel's block is the one the reader parses", block.includes(".dline") && block.length > 2000, `${block.length} bytes`);

/* ---------------- the client half ---------------- */
const { startChrome, connect, sleep } = await import(path.join(process.env.KW_PROBE_LIB || import.meta.dirname, "cdp.mjs"));
await startChrome(`${BASE}/?ws=${id}`);
const c = await connect(String(new URL(BASE).port));
await sleep(2200);

const ui = await c.js(`(() => {
  const sheet = (id) => document.querySelector('.sheet[data-id="' + id + '"]');
  // offsetWidth/Height is the layout box; getBoundingClientRect is the axis-aligned box of the
  // rotated one, and a sheet is rotated a degree or two, which would read 24px as 25px.
  const rect = (n) => { const r = n.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: n.offsetWidth, h: n.offsetHeight }; };
  const repo = sheet(${JSON.stringify(repoId)}), plainS = sheet(${JSON.stringify(plainId)});
  const btns = repo ? [...repo.querySelectorAll(".op,.term,.diff,.rm")].sort((a,b)=>a.getBoundingClientRect().x-b.getBoundingClientRect().x) : [];
  return {
    repoFound: !!repo,
    repoButtons: btns.map((b) => ({ cls: [...b.classList].join("."), ...rect(b) })),
    plainHasDelta: !!plainS?.querySelector(".diff"),
    plainHasTerm: !!plainS?.querySelector(".term"),
    meta: repo?.querySelector(".meta")?.textContent || "",
    title: repo?.querySelector(".title")?.textContent || "",
    deltaLabel: repo?.querySelector(".diff")?.getAttribute("aria-label") || "",
    gitState: (window.S && window.S.git) ? Object.keys(window.S.git).length : -1,
  };
})()`);
ok("the Δ appears on a repo sheet", ui.repoFound && ui.repoButtons.some((b) => b.cls.includes("diff")), JSON.stringify(ui.repoButtons.map((b) => b.cls)));
ok("a plain folder sheet is untouched — no Δ, terminal still there", !ui.plainHasDelta && ui.plainHasTerm);
ok("the four controls sit on a 28px pitch with 24px targets",
  (() => {
    const xs = ui.repoButtons.map((b) => b.x);
    const step = xs.slice(1).map((v, i) => v - xs[i]);
    return ui.repoButtons.length === 4 && ui.repoButtons.every((b) => b.w === 24 && b.h === 24) && step.every((v) => Math.abs(v - 28) <= 1);
  })(), JSON.stringify(ui.repoButtons.map((b) => `${b.x}:${b.w}`)));
ok("no label on the sheet carries a git term", !/\bworktree\b|\bporcelain\b|\bhunk\b|\bstage\b|\bcommit\b|\bdiff\b/i.test(ui.meta), ui.meta);
ok("the sheet's meta line leads with what changed", /^\d+ files? changed · \+\d+ −\d+/.test(ui.meta), ui.meta);
ok("the mode-only row does not read as +0 −0 on the card", !/\+0 −0/.test(ui.meta), ui.meta);
ok("the Δ names the repo, not the tool", /changed|clean|repo/i.test(ui.deltaLabel) && !/\bstatus\b|\bporcelain\b/i.test(ui.deltaLabel), ui.deltaLabel);

const opened = await c.js(`(() => { document.querySelector('.sheet[data-id="${repoId}"] .diff').click(); return true; })()`);
await sleep(1400);
const pane = await c.js(`(() => {
  const q = (s) => document.querySelector(s);
  const rows = [...document.querySelectorAll('#diffPane .dline')];
  return {
    open: !q('#diffScrim').classList.contains('hidden'),
    files: [...document.querySelectorAll('#diffList .dfile .f')].map(n => n.textContent),
    current: q('#diffList .dfile[aria-current="true"] .f')?.textContent || "",
    head: q('#diffPane .dpane-meta b')?.textContent || "",
    adds: rows.filter(r => r.classList.contains('add')).length,
    dels: rows.filter(r => r.classList.contains('del')).length,
    hunks: document.querySelectorAll('#diffPane .dhunk').length,
    gut: rows[0]?.querySelector('.dgutter')?.textContent || "",
    note: q('#diffNote')?.textContent || "",
    sub: q('#diffSub')?.textContent || "",
    patchErrs: (window.__patchErrors || []).length,
  };
})()`);
ok("clicking the Δ opens on a file that has a patch to read", opened && pane.open && pane.head !== "" && pane.adds + pane.dels > 0, JSON.stringify(pane).slice(0, 160));
ok("the patch renders as rows with gutters, not one text blob", pane.hunks >= 1 && pane.adds >= 1 && /^\s*\d/.test(pane.gut), JSON.stringify(pane.gut));
ok("the file list shows every changed path, unquoted", pane.files.length >= 8 && !pane.files.some((f) => f.startsWith('"')), JSON.stringify(pane.files).slice(0, 130));
ok("the context line names the branch and the head commit", /mine|other/.test(pane.sub) && /[0-9a-f]{7}/.test(pane.sub), pane.sub.slice(0, 90));
ok("the rest-of-the-repo note appears only when it is true", /rest of/.test(pane.note) === (pk.json.outsidePrefix > 0), pane.note.slice(0, 120));

/* one file of each awkward kind, clicked through the list */
const clickFile = async (p) => {
  await c.js(`(() => { const b = [...document.querySelectorAll('#diffList .dfile')]
      .find(x => x.dataset.path === ${JSON.stringify(p)}); if (!b) return false; b.click(); return true; })()`);
  await sleep(900);
  return c.js(`(() => { const q = s => document.querySelector(s);
    return { kind: [...document.querySelectorAll('#diffPane .dpane-note, #diffPane .dbinary')].map(n=>n.textContent).join(" / ") || "",
             rows: document.querySelectorAll('#diffPane .dline').length,
             adds: document.querySelectorAll('#diffPane .dline.add').length,
             dels: document.querySelectorAll('#diffPane .dline.del').length,
             meta: q('#diffPane .dpane-meta')?.textContent || "",
             cls: [...document.querySelectorAll('#diffPane .dline')].map(r => r.className + '|' + r.querySelector('.dtext')?.textContent),
             notes: [...document.querySelectorAll('#diffPane .dmeta, #diffPane .dpane-note, #diffPane .dbinary')].map(n => n.textContent) }; })()`);
};
const pBin = await clickFile("bin.dat");
ok("the binary row leads to a sentence, not a wall", pBin.rows === 0 && /binary file/i.test(pBin.kind), JSON.stringify(pBin).slice(0, 110));
const pSub = await clickFile("vendor/nested");
ok("the nested repo leads to its own sentence", pSub.rows === 0 && /repository of its own/i.test(pSub.kind), JSON.stringify(pSub).slice(0, 110));
const pMode = await clickFile("script.sh");
ok("a mode-only change explains itself instead of an empty pane", /mode changed|executable bit/i.test(pMode.kind) && pMode.adds === 0 && pMode.dels === 0, JSON.stringify(pMode).slice(0, 130));
const pMove = await clickFile("renamed/misnamed.txt");
const moveRow = await c.js(`(() => { const b = [...document.querySelectorAll('#diffList .dfile')].find(x => x.dataset.path === "renamed/misnamed.txt"); return b ? b.textContent : ""; })()`);
ok("the moved row names its old name instead of a phantom +0 −0", /from\s+misnamed\.txt/.test(moveRow), JSON.stringify({ moveRow, pMove }).slice(0, 150));
const pDel = await clickFile("gone.txt");
ok("a deleted file opens as a removal, additions and all", pDel.dels > 0 && pDel.adds === 0, JSON.stringify(pDel).slice(0, 130));
const pConf = await clickFile("merge.txt");
ok("the conflicted file says we won't touch it", pConf.rows === 0 && /middle of a merge/i.test(pConf.kind), JSON.stringify(pConf).slice(0, 110));
const pNew = await clickFile("untracked.txt");
ok("an untracked file's pane reads as an addition", pNew.adds >= 1 && pNew.rows === pNew.adds, JSON.stringify(pNew).slice(0, 110));
const pSpace = await clickFile("with space.md");
ok("a path with a space opens its own patch", /a title/.test(pSpace.meta + pSpace.kind) || pSpace.rows > 0, JSON.stringify(pSpace).slice(0, 110));

const esc = await c.js(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  return document.querySelector('#diffScrim').classList.contains('hidden'); })()`);
ok("Escape closes the peek", esc === true);

/* the Δ must not follow a sheet into a memo it is not */
const memoUi = await c.js(`(() => {
  const m = document.querySelector('.sheet.memo') || [...document.querySelectorAll('.memo-entry')][0];
  if (!m) return { skipped: true };
  m.click();
  return {
    opened: !document.querySelector('#viewerScrim').classList.contains('hidden'),
    diffHidden: document.querySelector('#viewerDiff').classList.contains('hidden'),
    termHidden: document.querySelector('#viewerTerm').classList.contains('hidden'),
  };
})()`);
ok("a memo in the reader shows no Δ and no terminal", memoUi.skipped || (memoUi.opened && memoUi.diffHidden && memoUi.termHidden), JSON.stringify(memoUi));

/* patch.js is a classic script: every top-level name it declares is shared with app.js. One global
   is the whole defence — a second `metaLine` silently replaced app.js's and printed "Invalid Date"
   where a file mode belonged, with nothing thrown anywhere to say so. */
const leaked = await c.js(`(() => {
  const seen = ["patchToDom", "metaLine", "cutRow", "patchMetaLine", "patchCutRow", "startFile", "row", "countFiles"];
  return { declared: seen.filter((n) => n === "patchToDom" ? typeof window[n] === "function" : typeof window[n] !== "function" && typeof window[n] !== "undefined"),
    metaIsAppOwn: /turn/.test(String(window.metaLine)) || typeof window.metaLine === "function" };
})()`);
ok("patch.js leaks exactly one global", leaked.declared.length === 0, JSON.stringify(leaked.declared));
const noDate = await c.js(`(() => {
  const f = document.createElement("div");
  const one = ["diff --git a/x b/x", "index 6dca920..0a5ce8e 100644", "--- a/x", "+++ b/x", "@@ -1 +1 @@", "-old", "+new"].join(String.fromCharCode(10));
  f.appendChild(patchToDom(one, {}));
  return { metas: [...f.querySelectorAll(".dmeta")].map(n => n.textContent), heads: f.querySelectorAll(".diff-file-head").length };
})()`);
ok("an index header renders as itself, never as a date", noDate.metas.every((t) => !/Invalid Date/i.test(t)) && noDate.heads === 0, JSON.stringify(noDate));

const consoleBad = c.logs.filter((l) => /EXCEPTION|patch:/.test(l));
ok("the page threw nothing while all of this ran", consoleBad.length === 0, JSON.stringify(consoleBad).slice(0, 200));

/* ---------------- cleanup ---------------- */
await api(`/api/workspaces/${id}/delete`, "POST").catch(() => {});
// KEEP_FIXTURE=1 leaves the repo and the desk standing, for eyeballing the panel by hand
if (!process.env.KEEP_FIXTURE) await fs.rm(FIX, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILURE(S)` : "\nall git-peek verdicts passed");
process.exit(fails ? 1 : 0);
