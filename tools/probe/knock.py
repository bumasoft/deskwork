#!/usr/bin/env python3
# Re-apply the probe knobs to the freshly-copied rig server (repo source stays untouched).
# Two knobs live here, and only here:
#   SLOW_STATE_MS / FAIL_STATE_WS / FAIL_STATE_N — the /api/state race and failure windows
#   /api/probe/need — raise or clear one desk's attention need without seating a pi process
#   LEGACY_SW=1   — also plant the pre-ledger /sw.js worker the old app registered
import os
import sys

# ---- the legacy worker this app used to register: a plain script that cannot import anything ----
# The upgrade probe needs the world the old app left behind: a classic service worker parked at
# /sw.js, whose registration's `type` is frozen at "classic". The repo no longer ships that file,
# so the rig plants it after kick.sh has copied public/ in.
LEGACY = """/* rig fixture: the pre-ledger DeskWork worker — classic script, no imports possible. */
self.addEventListener("message", (e) => {
  const src = e.source || (e.ports && e.ports[0]);
  if ((e.data || {}).type === "hello" && src) src.postMessage({ type: "sw-pong", module: false });
});
"""
if os.environ.get("LEGACY_SW") == "1":  # only the upgrade probe asks for the old world
    open("/tmp/kw-rig/public/sw.js", "w").write(LEGACY)

p = "/tmp/kw-rig/server/server.js"
s = open(p).read()
changed = False

# ---- /api/state knobs ----
if "SLOW_STATE_MS" not in s:
    anchor = 'if (method === "GET" && p === "/api/state") {\n    const id = await deskOf(url);'
    assert anchor in s, "state route anchor missing"
    knob = '''if (method === "GET" && p === "/api/state") {
    const id = await deskOf(url);
    // ---- rig knobs (probe rig only; the repo server never carries this) ----
    if (process.env.SLOW_STATE_MS) await new Promise(r => setTimeout(r, Number(process.env.SLOW_STATE_MS)));
    if (FAIL_STATE_WS && id === FAIL_STATE_WS && failStateCount < FAIL_STATE_N) { failStateCount++; return json(res, 500, { error: "probe: state unavailable" }); }
    // ---- end rig knobs ----'''
    s = s.replace(anchor, knob, 1)
    s = s.replace("const ROOT = path.resolve(import.meta.dirname, \"..\");",
      "const ROOT = path.resolve(import.meta.dirname, \"..\");\nconst FAIL_STATE_WS = process.env.FAIL_STATE_WS || \"\";\nlet failStateCount = 0;\nconst FAIL_STATE_N = Number(process.env.FAIL_STATE_N || 1);", 1)
    changed = True

# ---- the attention knob ----
NEED_ROUTE = '''  // ---- rig knob PROBE_NEED: the attention ledger, driven by hand (probe rig only) ----
  // What a seated assistant would cause on its own: an open question, a memo nobody has read, a
  // process that died mid-turn, and the moment any of those stops being true.
  if (method === "POST" && p === "/api/probe/need") {
    const id = await deskOf(url);
    const b = await readJsonBody(req).catch(() => ({}));
    const kind = String(b.need || "");
    if (kind === "question") {
      const s2 = agent.session(id); // the questions a seated assistant holds, without seating pi
      s2.questions.set(String(b.qid || "probe-q"), { title: String(b.title || "which one?"), options: [] });
      await agent.touchAttention(id, s2.openQuestions());
    } else if (kind === "answer") {
      const s2 = agent.peek(id);
      s2?.questions.delete(String(b.qid || "probe-q"));
      await agent.touchAttention(id, s2 ? [...s2.questions.values()] : []);
    }
    else if (kind === "memo") {
      await store.addMemo(id, { turn: Number(b.turn || 1), endedAt: Date.now(), headline: String(b.headline || "the assistant finished the thing"), sheets: [], files: [], unread: true });
      await agent.touchMemos(id);
    } else if (kind === "error") await agent.touchAttention(id, [], { need: "error", headline: String(b.headline || "the assistant stepped away mid-task") });
    else if (kind === "clear") await agent.touchAttention(id, [], false);
    else return json(res, 400, { error: "need must be question|answer|memo|error|clear" });
    return json(res, 200, { attention: await store.attentionFor(id) });
  }

'''
if "/api/probe/need" not in s:
    anchor = "  // ---- SSE ----\n"
    assert anchor in s, "SSE route anchor missing"
    s = s.replace(anchor, NEED_ROUTE + anchor, 1)
    changed = True

if changed:
    open(p, "w").write(s)
    print("knock.py: knobs applied")
