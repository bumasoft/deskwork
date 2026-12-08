/* Item 2 probe — shelf emptying sweeps the leftovers and destroys nothing else.
   Server-level over HTTP + fs; no browser. Asserts, prints VERDICT lines, exits non-zero on failure. */
import { promises as fs } from "node:fs";
import path from "node:path";

const BASE = "http://127.0.0.1:8899";
const WS = "/tmp/kw-rig/workspaces";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };
const api = async (p, method = "GET", body) => {
  const r = await fetch(BASE + p + (p.includes("?") ? "&" : "?") + "ws=" + globalThis.TESTWS, {
    method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
};

// a fresh desk so nothing of the human's copies is touched
const ws = await (await fetch(BASE + "/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "probe-sweep" }) })).json();
globalThis.TESTWS = ws.id;
const dir = path.join(WS, ws.id);
console.log("desk:", ws.id);

// a real target folder for a linked-folder sheet (outside the workspace)
const target = "/tmp/kw-rig/target-folder";
await fs.mkdir(target, { recursive: true });
await fs.writeFile(path.join(target, "precious.txt"), "the human's work\n");

// (a) a paper written through the write tool → emulate the same registration the server does:
//     a sheet whose file lives under output/ comes from handleArtifact; we plant the file and
//     let the turn-end sweep or the API own it. Simplest deterministic route: note → desk/notes is
//     not output/, so use the manifest route the store itself uses: write file + register via API.
// The only client-side route to an output/ sheet is the agent's artifact path — instead exercise
// the shelf against a sheet the desk does register: a note. The sweep only cares about what is
// NOT in the manifest, so the sheet part is covered by the note, the leak part by these orphans:
await fs.mkdir(path.join(dir, "output", "probes"), { recursive: true });
await fs.writeFile(path.join(dir, "output", "settings-dialog.png"), "png-ish");
await fs.writeFile(path.join(dir, "output", "probes", "probe-client.mjs"), "// probe");
await fs.writeFile(path.join(dir, "output", "y.txt"), "cat wrote me");
await fs.writeFile(path.join(dir, "findings", "loose.md"), "loose finding");
await fs.writeFile(path.join(dir, "output", "nested-empty-dir-holder"), "x");
const note = (await api("/api/items/note", "POST", { title: "a real sheet", body: "# hello" })).body;

// sentinels that the sweep must NEVER touch
const sentinels = ["desk/files/keep.bin", "desk/images/keep.png", "desk/notes/keep.md", "desk/specs/keep.md"];
for (const s of sentinels) { await fs.mkdir(path.join(dir, path.dirname(s)), { recursive: true }); await fs.writeFile(path.join(dir, s), "keep"); }
// a symlink inside output/ pointing at the human's real folder — the classic rm -rf disaster test
await fs.symlink(target, path.join(dir, "output", "evil-link"));

// link the real target as a folder sheet, then shelve it (its symlink goes to the shelf)
const folder = (await api("/api/items/folder", "POST", { path: target })).body;
if (!folder?.id) { console.log("folder link failed", folder); process.exit(1); }

// leftovers named BEFORE anything is destroyed
let lr = await api("/api/shelf/leftovers");
const named = (lr.body.files || []).map((f) => f.rel);
ok("leftovers name the four orphans", ["output/settings-dialog.png", "output/y.txt", "output/probes/probe-client.mjs", "findings/loose.md"].every((p) => named.includes(p)), JSON.stringify(named));
ok("leftovers count the symlink as one entry", named.includes("output/evil-link"));
ok("leftovers do NOT name sheet paths", !named.includes(`desk/notes/${note.title}`) && !named.includes(`desk/folders/${folder.title}`));
ok("leftovers stay inside the paper folders", named.every((p) => p.startsWith("output/") || p.startsWith("findings/")));

// shelve the note sheet and the folder ref, then empty the shelf with sweep
await api(`/api/items/${note.id}`, "DELETE");
await api(`/api/items/${folder.id}`, "DELETE");
const er = await api("/api/shelf/empty", "POST", { sweep: true });
const swept = (er.body.swept || []).map((s) => s.rel);
ok("empty answers cleared + swept", er.status === 200 && er.body.cleared === 2 && swept.length >= 5, `cleared=${er.body.cleared} swept=${swept.length}`);

const gone = async (p) => { try { await fs.lstat(path.join(dir, p)); return false; } catch { return true; } };
ok("sheet file destroyed with the shelf (note)", await gone(`desk/notes/${note.title}`));
ok("note moved off the desk into trash before empty — desk/notes now clean", (await fs.readdir(path.join(dir, "desk/notes"))).length === 1 /* keep.md */);
for (const f of ["output/settings-dialog.png", "output/y.txt", "output/probes/probe-client.mjs", "findings/loose.md", "output/nested-empty-dir-holder"])
  ok(`orphan swept: ${f}`, await gone(f));
ok("output/evil-link unlinked as a LINK", await gone("output/evil-link"));
ok("the symlink's REAL target is untouched", await fs.readFile(path.join(target, "precious.txt"), "utf8").then((t) => t.includes("human's work")).catch(() => false));
ok("emptied output/probes dir pruned", await gone("output/probes"));
for (const s of sentinels) ok(`sentinel alive: ${s}`, await fs.stat(path.join(dir, s)).then(() => true).catch(() => false));
const shelf = await api("/api/shelf/leftovers");
ok("leftovers empty after the sweep", (shelf.body.files || []).length === 0, JSON.stringify(shelf.body.files));

// second order: leftovers when nothing is left → plain dialog shape server-side (empty files)
const er2 = await api("/api/shelf/empty", "POST", { sweep: true });
ok("emptying an empty shelf is a clean no-op", er2.status === 200 && er2.body.cleared === 0 && er2.body.swept.length === 0);

// throw-away keeps its one-file-only promise (no sweep on a single throw)
await fs.writeFile(path.join(dir, "output", "still-orphan.txt"), "x");
const n2 = (await api("/api/items/note", "POST", { title: "throw me", body: "# t" })).body;
await api(`/api/items/${n2.id}`, "DELETE");
const th = await api("/api/shelf/throw", "POST", { id: n2.id });
const orphanAlive = await fs.stat(path.join(dir, "output", "still-orphan.txt")).then(() => true).catch(() => false);
const thrownGone = await fs.stat(path.join(dir, "desk/notes", n2.title)).then(() => false).catch(() => true);
ok("throw destroys only its sheet", th.status === 200 && orphanAlive && thrownGone, `orphanAlive=${orphanAlive} thrownGone=${thrownGone}`);
await api("/api/shelf/empty", "POST", { sweep: true });

// cleanup the probe desk
await fetch(`${BASE}/api/workspaces/${ws.id}/delete`, { method: "POST" });
console.log(fails ? `\n${fails} FAILURE(S)` : "\nall item-2 verdicts passed");
process.exit(fails ? 1 : 0);
