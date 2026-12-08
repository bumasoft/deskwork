/* Spike S2 + the resync contract: a tab that lost the wire must not lose what happened while it was
   gone, and must not be lied to by a replay that had already forgotten it.

   The server keeps the last 400 frames with an `id:` on each. A tab that comes back names the last
   one it read: the gap is replayed, and if the gap is wider than the ring the server says `resync`
   out loud instead of quietly swallowing the middle. Both halves are measured here without a browser,
   because what is being tested is the wire.

     ./kick.sh replay-probe.mjs                                    */
const BASE = "http://127.0.0.1:8899";
let fails = 0;
const ok = (name, cond, extra = "") => { console.log(`VERDICT ${cond ? "PASS" : "FAIL"} — ${name}${extra ? " · " + extra : ""}`); if (!cond) fails++; };

const desk = async (name) =>
  (await fetch(BASE + "/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) })).json();
const A = await desk("Replay A");
const B = await desk("Replay B");
const boot = await (await fetch(BASE + "/api/boot")).json();
for (const w of boot.workspaces) {
  if (w.id === A.id || w.id === B.id) continue;
  const m = await (await fetch(`${BASE}/api/memos?ws=${w.id}`)).json();
  for (const memo of m.memos || []) {
    if (memo.unread) await fetch(`${BASE}/api/memo/read?ws=${w.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn: memo.turn }) });
  }
}

/* Read the SSE stream as {id, ev} records until told to stop. */
async function listen({ lastEventId = null, until } = {}) {
  const headers = lastEventId != null ? { "Last-Event-ID": String(lastEventId) } : {};
  const res = await fetch(`${BASE}/api/events`, { headers });
  const dec = new TextDecoder();
  const seen = [];
  let buf = "";
  const reader = res.body.getReader(); // one reader for the whole stream: a second one locks the body
  const deadline = Date.now() + (until || 2000);
  while (true) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    /* Racing the read against the clock: an idle stream reads nothing until its next heartbeat 15 s
       from now, and a probe that waits for it is a probe that looks hung. */
    const got = await Promise.race([reader.read(), sleep(left).then(() => null)]);
    if (!got || got.done) break;
    const { value } = got;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const idLine = frame.split("\n").find((l) => l.startsWith("id: "));
      const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
      if (!dataLine || !idLine) continue;
      try { seen.push({ id: Number(idLine.slice(4)), ev: JSON.parse(dataLine.slice(6)) }); } catch { /* a comment line, a heartbeat */ }
    }
  }
  res.body.cancel().catch(() => {});
  return seen;
}

/* raise/clear a need on a desk: every change is one frame on the wire */
const flip = async (ws, on) =>
  fetch(`${BASE}/api/probe/need?ws=${ws}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(on ? { need: "question", qid: `q-${Date.now()}`, title: "what now?" } : { need: "clear" }),
  });

/* ---- every frame carries an id, and the ids only ever grow ---- */
const stirring = (async () => {
  for (let n = 0; n < 3; n++) { await flip(A.id, true); await sleep(120); await flip(A.id, false); await sleep(120); }
})();
const first = await listen({ until: 2200 });
await stirring;
const withIds = first.filter((r) => Number.isFinite(r.id));
ok("every frame on the wire carries an id", withIds.length === first.length && first.length > 0, `${withIds.length}/${first.length}`);
ok("and the ids run forward without ever going back", withIds.every((r, i) => i === 0 || r.id > withIds[i - 1].id), JSON.stringify(withIds.slice(0, 4).map((r) => r.id)));

/* ---- a gap the ring still remembers is replayed ---- */
const lastSeen = withIds[withIds.length - 1].id;
for (let n = 0; n < 6; n++) { await flip(B.id, true); await flip(B.id, false); }
await sleep(300);
const replayed = await listen({ lastEventId: lastSeen, until: 1200 });
const missed = replayed.filter((r) => r.id > lastSeen);
ok("a tab that reconnects is told what it missed", missed.length >= 6, `${missed.length} frames after #${lastSeen}`);
ok("and the replay starts at the frame after the one it read, not at the one it read",
  missed.every((r) => r.id > lastSeen) && Math.min(...missed.map((r) => r.id)) === lastSeen + 1,
  `${lastSeen} → ${Math.min(...missed.map((r) => r.id))}`);
ok("nothing from before the reconnect is served twice", replayed.filter((r) => r.id <= lastSeen).length === 0);

/* ---- a gap wider than the ring is admitted, not hidden ---- */
for (let n = 0; n < 460; n++) { await flip(n % 2 ? A.id : B.id, n % 4 < 2); }
await sleep(400);
const longAgo = await listen({ lastEventId: 1, until: 2500 });
const saidResync = longAgo.some((r) => r.ev.t === "resync");
ok("a gap wider than the ring is announced as a resync, not quietly shortened",
  saidResync, JSON.stringify(longAgo.slice(0, 3).map((r) => r.ev.t || r.id)));
const resyncRow = longAgo.find((r) => r.ev.t === "resync") || {};
ok("and it says how much was lost, so the tab reloads its state instead of trusting the gap",
  Number.isFinite(resyncRow.ev.dropped) && resyncRow.ev.dropped > 0, JSON.stringify(resyncRow.ev));
ok("while the frame that admits the loss is ided at the head, so the cursor leaves the hole",
  resyncRow.id >= Math.max(...longAgo.map((r) => r.id)) - 1, JSON.stringify(resyncRow.id));

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

console.log(fails ? `\n${fails} FAIL` : "\nall passed");
process.exit(fails ? 1 : 0);
