/* Firing the assistant — the one action that destroys paper instead of shelving it.

   Server-side contract, no browser and no pi process: what the inventory counts, what a firing
   actually removes, what it leaves alone, the frames a watching tab empties itself from, and the
   things it must never do — reset the turn counter, shelve instead of destroy, or reach outside
   findings/ and output/ to delete. The dialog quotes the same read the assertions check.

   Run it through the rig — it writes and destroys real desk files, in the rig's copy of workspaces/:
     ./kick.sh fire-probe.mjs                                                   */
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { Store } from "./server/store.js";

const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };
const api = (p, method = "GET", body, ws) =>
  fetch(`${BASE}${p}${ws ? `?ws=${ws}` : ""}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  }).then((r) => (r.ok ? r.json() : Promise.reject(Object.assign(new Error(`${r.status}`), { status: r.status }))));

/* Watch the real stream while the probe works, so what is asserted is what a tab would receive. */
const frames = [];
async function watch(wsId) {
  const ac = new AbortController();
  const p = (async () => {
    const res = await fetch(`${BASE}/api/events?ws=${wsId}`, { signal: ac.signal });
    const rd = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 1);
        const data = chunk.split("\n").find((l) => l.startsWith("data: "));
        if (data) frames.push(JSON.parse(data.slice(6)));
      }
    }
  })().catch(() => {});
  return { frames, stop: () => { ac.abort(); void p; } };
}

const store = new Store();
const desk = await api("/api/workspaces", "POST", { name: "Fire Drill" });
const id = desk.id;
await store.loadRegistry(); // the rig's own copy: the server owns the registry, this one only reads it
const dir = store.wsDir(id);
const P = (...p) => path.join(dir, ...p);
const read = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };
const write = (p, txt) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, txt); };

/* ---- seed a desk that looks like a turn has happened ---- */
const note = await api("/api/items/note", "POST", { title: "the human's note", body: "placed by hand, must survive" }, id);
await store.addItem(id, { kind: "artifact", title: "analysis.md", relPath: "findings/analysis.md", size: 11, source: "agent", meta: { fresh: true }, turn: 4 });
write(P("findings", "analysis.md"), "# analysis\n");
await store.addItem(id, { kind: "artifact", title: "deliverable.md", relPath: "output/deliverable.md", size: 5, source: "agent", turn: 4 });
write(P("output", "deliverable.md"), "done\n");
write(P("findings", "stray.txt"), "written by a redirect, never became a sheet\n"); // a leftover, by design
await store.addMemo(id, { turn: 4, startedAt: Date.now() - 9000, endedAt: Date.now(), headline: "analyzed the thing", sheets: [], files: [], assumptions: [], questions: [], openItems: [], unread: true });
await store.savePlan(id, { status: "analyzing", items: [{ label: "analyze", status: "done" }] });
await store.appendTrace(id, { t: "status", ts: Date.now(), text: "a turn happened" });
await store.saveTouched(id, { at: Date.now(), since: Date.now() - 9000, folders: [{ id: "x", folder: "DeskWork", changedCount: 3, changed: ["a.js"] }] });

// a sheet the human took off the desk, so the shelf holds something for the firing to destroy
const shelved = await api("/api/items/note", "POST", { title: "draft to shelve", body: "on the shelf, not the desk" }, id);
await api(`/api/items/${shelved.id}`, "DELETE", undefined, id);

// pi's memory of this desk, faked: an id in .desk/session.json and a session file named after it
const previous = await store.getOrCreateSessionId(id);
const piHome = path.resolve(import.meta.dirname, "server/pi-home");
const sessDir = path.join(piHome, "sessions", "--fire-probe--");
mkdirSync(sessDir, { recursive: true });
const sessFile = path.join(sessDir, `2026-01-01T00-00-00-000Z_${previous}.jsonl`);
writeFileSync(sessFile, '{"type":"session"}\n');
const forgottenDir = path.join(piHome, "sessions-cleared", id);
rmSync(forgottenDir, { recursive: true, force: true });

ok("the seeded desk holds a human sheet and two papers",
  existsSync(P("desk", "notes", "the human's note.md")) && existsSync(P("findings", "analysis.md")) && existsSync(P("output", "deliverable.md")));

/* ---- the inventory: the numbers the dialog will quote ---- */
const inv = await api("/api/fire/inventory", "GET", undefined, id);
ok("inventory counts the papers and not the human's sheet", inv.papers === 2, JSON.stringify(inv));
ok("inventory counts the leftover the manifest never saw", inv.leftovers === 1, JSON.stringify(inv));
ok("inventory counts the memo and the shelf sheet", inv.memos === 1 && inv.shelf === 1, JSON.stringify(inv));
ok("inventory names what survives", inv.kept === 1, JSON.stringify(inv));
ok("inventory is read-only — it destroyed nothing", existsSync(P("findings", "analysis.md")));

await store.recomputeAttention(id, []);
ok("an unread memo is a need before the firing", (await store.attentionFor(id))?.need === "turn");

/* ---- fire, watched ---- */
const watcher = await watch(id);
await new Promise((r) => setTimeout(r, 200));
frames.length = 0;
const r = await api("/api/agent/fire", "POST", undefined, id);
await new Promise((res) => setTimeout(res, 400));
watcher.stop();

ok("the answer reports the counts the dialog quoted",
  r.ok && r.counts.papers === 2 && r.counts.leftovers === 1 && r.counts.memos === 1 && r.counts.shelf === 1, JSON.stringify(r));

const mine = (t) => frames.filter((e) => e.w === id && e.t === t);
const order = frames.filter((e) => e.w === id).map((e) => e.t);
ok("every destroyed sheet arrives as an item removal", mine("item").length === 2, JSON.stringify(order));
ok("every memo arrives as a memo removal", mine("memo").length === 1, JSON.stringify(order));
ok("the shelf is emptied on the wire", JSON.stringify(mine("shelf")[0]?.items) === "[]");
ok("the clipboard comes off on the wire", mine("plan")[0]?.plan?.items?.length === 0);
ok("the drawer is emptied on the wire", mine("trace-cleared").length === 1);
ok("firing itself is announced once, with its counts", mine("fired").length === 1 && mine("fired")[0].counts.papers === 2);
ok("the paper goes before the memory, on the wire too",
  order.indexOf("item") < order.indexOf("trace-cleared") && order.indexOf("fired") > order.indexOf("trace-cleared"), JSON.stringify(order));

const mAfter = read(P(".desk/manifest.json"));
ok("the human's sheet is still on the desk", mAfter.items.length === 1 && mAfter.items[0].id === note.id, JSON.stringify(mAfter.items.map((x) => x.title)));
ok("its file is still there", existsSync(P("desk", "notes", "the human's note.md")));
ok("every paper is off the manifest", !mAfter.items.some((x) => x.kind === "artifact"));
ok("every paper's file is destroyed, not shelved", !existsSync(P("findings", "analysis.md")) && !existsSync(P("output", "deliverable.md")));
ok("the leftover is swept with them", !existsSync(P("findings", "stray.txt")));
ok("every memo is gone", (read(P(".desk/memos.json")).memos || []).length === 0);
ok("THE TURN COUNTER SURVIVES — turn 4 is not handed out twice", read(P(".desk/memos.json")).turn === 4, JSON.stringify(read(P(".desk/memos.json"))));
ok("the shelf is empty and its folder is gone", (read(P(".desk/trash.json")).items || []).length === 0 && !existsSync(P(".desk/trash")));
ok("the trace file is gone", !existsSync(P(".desk/trace.jsonl")));
ok("the clipboard is empty", (await store.getPlan(id)).items.length === 0);
ok("the Δ snapshot went with the memos", (await store.getTouched(id)).folders.length === 0);
ok("the session id rotated", read(P(".desk/session.json")).sessionId !== previous);
ok("the old session file was set aside, not deleted", existsSync(path.join(forgottenDir, path.basename(sessFile))));
ok("and it is out of pi's reach", !existsSync(sessFile));
ok("the ledger stopped knocking about work that no longer exists",
  (await store.attentionFor(id))?.need == null, JSON.stringify(await store.attentionFor(id)));

/* ---- the boundaries ---- */
ok("nothing under desk/ was reached", existsSync(P("desk")) && readdirSync(P("desk")).includes("notes"));
const humanSheets = await api("/api/items", "GET", undefined, id).catch(() => null);
void humanSheets; // the state route covers this below

/* a clean desk answers zero rather than erroring */
const again = await api("/api/agent/fire", "POST", undefined, id);
ok("a second firing is a no-op that answers zero",
  again.ok && again.counts.papers === 0 && again.counts.memos === 0 && again.counts.shelf === 0 && again.counts.leftovers === 0, JSON.stringify(again));

/* a manifest entry pointing outside the paper folders loses its place, not its bytes */
await store.addItem(id, { kind: "artifact", title: "somewhere-else.md", relPath: "desk/notes/somewhere-else.md", size: 3, source: "agent", turn: 5 });
write(P("desk", "notes", "somewhere-else.md"), "mine\n");
const odd = await api("/api/agent/fire", "POST", undefined, id);
ok("a paper outside the paper folders is dropped from the desk but left on disk",
  odd.counts.papers === 1 && existsSync(P("desk", "notes", "somewhere-else.md")) &&
  !read(P(".desk/manifest.json")).items.some((x) => x.path === "desk/notes/somewhere-else.md"), JSON.stringify(odd.counts));

/* a symlink in the paper folders goes as a link, never as its target */
const target = P("desk", "notes", "the human's note.md");
mkdirSync(P("output"), { recursive: true });
symlinkSync(target, P("output", "link-to-a-human-sheet.md"));
await api("/api/agent/fire", "POST", undefined, id);
ok("a symlink under output/ went as a link and its target survived", !existsSync(P("output", "link-to-a-human-sheet.md")) && existsSync(target));

/* the desk's state, as any tab would finally read it */
const st = await api("/api/state", "GET", undefined, id);
ok("a fired desk's own state shows only the human's sheets", st.items.length === 1 && st.items[0].kind === "note", JSON.stringify(st.items.map((x) => x.kind)));
ok("with no memos, no shelf and no clipboard", st.memos.length === 0 && st.shelf.length === 0 && st.plan.items.length === 0);
ok("and an empty trace", st.trace.length === 0, `${st.trace.length} rows`);

/* 404 before destruction, never after */
const gone = await fetch(`${BASE}/api/agent/fire?ws=no-such-desk`, { method: "POST" });
ok("an unknown desk is a 404, not a half-done wipe", gone.status === 404, String(gone.status));

console.log(fails ? `\n${fails} FAILURE(S)` : "\nall green");
process.exit(fails ? 1 : 0);
