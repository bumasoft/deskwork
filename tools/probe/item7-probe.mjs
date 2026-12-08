/* Item 7 route probe: the terminal route follows meta.ref, refuses non-folders, 410s a dead target.
   Also lets the real Ghostty spawn run once against a folder name full of shell-hostile characters. */
import fs from "node:fs/promises";
import path from "node:path";
let fails = 0;
const ok = (n, c, x = "") => { console.log(`VERDICT ${c ? "PASS" : "FAIL"} — ${n}${x ? " · " + x : ""}`); if (!c) fails++; };
const BASE = "http://127.0.0.1:8899";
async function api(p, method = "GET", body) {
  const r = await fetch(BASE + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const boot = await (await fetch(BASE + "/api/boot")).json();
const desk = (await api("/api/workspaces", "POST", { name: "probe-term" })).json;
const id = desk.id;
const D = `/tmp/kw-rig/workspaces/${id}`;

// a folder whose name would break any shell-string implementation
const target = "/tmp/kw-rig/term-targets/half `written` \"folder\"; ls";
await fs.mkdir(target, { recursive: true });
await fs.writeFile(path.join(target, "work.md"), "# the work\n");
const add = await api(`/api/items/folder?ws=${id}`, "POST", { path: target });
ok("folder sheet added", add.status === 200 && add.json?.kind === "folder" || add.json?.item, JSON.stringify(add.json)?.slice(0, 80));
const items = (await api(`/api/state?ws=${id}`)).json.items;
const folder = items.find((i) => i.kind === "folder");
ok("sheet carries meta.ref to the real target", folder?.meta?.ref === target, String(folder?.meta?.ref));

const t = await api(`/api/items/${folder.id}/terminal?ws=${id}`, "POST");
ok("terminal launch on the real Ghostty returned 200", t.status === 200 && t.json?.dir === target, JSON.stringify(t.json));

// a note gets a refusal, not a terminal
const note = await api(`/api/items/note?ws=${id}`, "POST", { title: "n1", body: "x" });
const noteId = note.json?.id || note.json?.item?.id;
const bad = await api(`/api/items/${noteId}/terminal?ws=${id}`, "POST");
ok("non-folder sheet refused", bad.status === 404, JSON.stringify(bad.json));

// the real folder vanishes — the sheet must say 410, not spawn a terminal at a ghost path
await fs.rm(target, { recursive: true, force: true });
const gone = await api(`/api/items/${folder.id}/terminal?ws=${id}`, "POST");
ok("dead target → 410", gone.status === 410, JSON.stringify(gone.json));

// a hand-forged sheet whose path tries to crawl out of the desk
await fs.mkdir(path.join(D, "desk/folders"), { recursive: true });
const manifest = path.join(D, ".desk/manifest.json");
const mf = JSON.parse(await fs.readFile(manifest, "utf8"));
mf.items.push({ id: "deadbeef", kind: "folder", title: "escape", path: "../../../etc", meta: { ref: "/etc" } });
await fs.writeFile(manifest, JSON.stringify(mf));
const esc = await api(`/api/items/deadbeef/terminal?ws=${id}`, "POST");
ok("a sheet outside the desk refused", esc.status === 400 || esc.status === 410 || esc.status === 404, JSON.stringify(esc.json));

await api(`/api/workspaces/${id}/delete`, "POST");
await fs.rm("/tmp/kw-rig/term-targets", { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILURE(S)` : "\nall item-7 verdicts passed");
process.exit(fails ? 1 : 0);
