import { promises as fs } from "node:fs";
import path from "node:path";
const BASE = "http://127.0.0.1:8899";
const call = async (method, p, b) => {
  const r = await fetch(BASE + p, { method, headers: b === undefined ? {} : { "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const post = (p, b) => call("POST", p, b || {});
const ws = await post("/api/workspaces", { name: "Shelf Probe" });
const id = ws.body.id;
const dir = `/tmp/kdbug/workspaces/${id}`;
const realTarget = "/tmp/kdbug/folder-ref-target";
await fs.rm(realTarget, { recursive: true, force: true });
await fs.mkdir(realTarget, { recursive: true });
await fs.writeFile(path.join(realTarget, "precious.txt"), "the human's source file");
await fs.mkdir(path.join(dir, "output"), { recursive: true });
await fs.writeFile(path.join(dir, "output/report.md"), "# report");
await fs.mkdir(path.join(dir, "findings"), { recursive: true });
await fs.writeFile(path.join(dir, "findings/notes.md"), "# notes");
await fs.symlink(realTarget, path.join(dir, "desk/folders/linked-folder"));
const man = path.join(dir, ".desk/manifest.json");
const m = JSON.parse(await fs.readFile(man, "utf8"));
const now = Date.now();
m.items.push(
  { id: "aa1", kind: "artifact", title: "report.md", path: "output/report.md", addedAt: now, source: "agent", size: 8, mime: null, meta: null, turn: 1 },
  { id: "aa2", kind: "artifact", title: "notes.md", path: "findings/notes.md", addedAt: now, source: "agent", size: 7, mime: null, meta: null, turn: 1 },
  { id: "aa3", kind: "folder", title: "linked-folder", path: "desk/folders/linked-folder", addedAt: now, source: "user", size: null, mime: null, meta: { ref: realTarget, files: "1+" }, turn: null },
);
await fs.writeFile(man, JSON.stringify(m, null, 1));
const st = async (label) => {
  const rd = async (p) => { try { return await fs.readdir(p); } catch { return "<none>"; } };
  const s = await (await fetch(`${BASE}/api/state?ws=${id}`)).json();
  console.log(label,
    "\n   output:", JSON.stringify(await rd(path.join(dir, "output"))),
    "\n   findings:", JSON.stringify(await rd(path.join(dir, "findings"))),
    "\n   desk/folders:", JSON.stringify(await rd(path.join(dir, "desk/folders"))),
    "\n   .desk/trash:", JSON.stringify(await rd(path.join(dir, ".desk/trash"))),
    "\n   shelf rows:", JSON.stringify(s.shelf.map((x) => x.id + (x.file ? "" : "(no file)"))),
    "desk sheets:", JSON.stringify(s.items.map((x) => x.id)),
    "\n   REAL folder target holds:", JSON.stringify(await rd(realTarget)));
};
await st("1. on the desk");
await call("DELETE", `/api/items/aa1?ws=${id}`);            // shelve the output/ paper
await call("DELETE", `/api/items/aa3?ws=${id}`);            // shelve the linked folder
await st("2. shelved (report + folder)");
console.log("throw away the paper:", (await post("/api/shelf/throw", { id: "aa1" })).status, "(ws=" + id + ")");
await (await fetch(`${BASE}/api/shelf/throw?ws=${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "aa1" }) }));
await st("3. threw the paper away");
console.log("empty the shelf for good:", (await (await fetch(`${BASE}/api/shelf/empty?ws=${id}`, { method: "POST" })).status));
await st("4. emptied the shelf");
console.log("desk folder now:", await fs.readdir(dir));
