/* ---- the side chat: a conversation that is not a turn ----
   The desk assistant is a turn machine — it surveys, posts a clipboard, writes papers, leaves a memo,
   and the desk keeps score of all of it. A chat is the opposite of that: the human wants to ask a
   question or have something looked up, and nothing should land anywhere.

   So this is its own session with its own event vocabulary (`chat-*`) and its own pi process, not an
   AgentSession with the sharp parts switched off. The sharp parts are the majority of that class, and
   a subclass whose job was to *not* do them would be a list of overrides with a bug surface attached.

   What it is allowed to touch is the part worth reading twice:

     - It never writes to the desk: not the manifest, not memos, not the plan, not the trace, not the
       attention ledger. There is no call to any of those anywhere in this file, which is a stronger
       promise than a check.
     - Its pi process is seated without the desk skill and without DESKWORK_DESK, so the helper that
       puts sheets on the desk is neither taught to it nor handed the desk id. That is a strong
       discouragement, not a wall: `bash` is one of its tools by the human's choice, and
       `skills/deskwork-desk/scripts/desk.mjs` can fall back to the server lock file and the folder
       name to find a desk anyway. The honest statement is that a determined chat *could* place a
       sheet — and that a stray sheet is ordinary paper, puttable-away like any other.
     - Its history lives in `.desk/chat/log.jsonl`, which the desk never reads back: not into a
       summoning brief, not as a leftover, not as a paper. */

import path from "node:path";
import {
  CHAT_PROMPT, CHAT_FORGOTTEN, EXT, BROWSER_SKILL,
  hasDir, piEnv, piStatus, seatMessage, spawnRpc, onRpcLines, killRpc, setSessionAside,
  COMPUTER_SKILL,
} from "./pi.js";

// No write, no edit — and no update_plan, because the clipboard belongs to a desk the chat is not
// sitting at. `ask_user` comes from the same extension the desk loads.
const CHAT_TOOLS = "read,bash,grep,find,ls,ask_user";
const IDLE_KILL_MS = 30 * 60 * 1000; // an abandoned chat should not hold a pi process for a day
const LIVE_CAP = 12000; // characters of one block kept, the same trim the trace applies

function oneLine(s, n = 200) {
  s = String(s || "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n) + "…" : s;
}

class ChatSession {
  constructor(manager, wsId) {
    this.manager = manager;
    this.store = manager.store;
    this.wsId = wsId;
    this.emit = (ev) => manager.emit({ ...ev, w: wsId });
    this.proc = null;
    this.spawnedWith = null;
    this.state = "off"; // off | idle | working
    this.stderrTail = "";
    this.questions = new Map(); // pi request id -> {title,options}: ask_user answered inside the panel
    this.msgGen = 0;
    this.idle = null;
  }

  // The one write this class makes to the desk's files. It is a log line the panel paints, and no
  // prompt in the app ever reads it.
  line(role, text) {
    const rec = { ts: Date.now(), role, text: String(text ?? "") };
    this.store.appendChatLine(this.wsId, rec).catch((e) => console.error("[chat] could not log:", e.message));
  }

  fail(text) {
    const t = oneLine(text, 300);
    this.line("error", t);
    this.emit({ t: "chat-error", text: t });
  }

  openQuestions() {
    return [...this.questions.entries()].map(([id, q]) => ({ id, ...q }));
  }

  snapshot() {
    return { state: this.state, questions: this.openQuestions() };
  }

  armIdle() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.state !== "working") this.dismiss().catch(() => {});
    }, IDLE_KILL_MS);
    this.idle.unref?.(); // a chat nobody is using must not keep the server alive
  }

  async ensure() {
    if (this.proc) return;
    const sid = await this.store.getOrCreateChatSessionId(this.wsId);
    const wsDir = this.store.wsDir(this.wsId);
    const sessionsDir = this.store.chatSessionsDir(this.wsId);
    const settings = await this.store.effectiveSettings(this.wsId); // the desk's model, or the global default
    const computerUse = settings.computerUse === true; // the machine-wide switch — the chat has no desk of its own, but it runs on the same machine and the same `bash`
    this.spawnedWith = { model: settings.model, thinking: settings.thinking, computerUse }; // what a settings change has to beat
    const pi = await piStatus();
    if (!pi.ready) {
      this.state = "off";
      this.emit({ t: "chat", state: "off" });
      this.emit({ t: "toast", kind: "error", text: `the side chat could not start — ${seatMessage(pi)}`, code: pi.reason || "assistant_missing" });
      return;
    }
    const env = await piEnv({ apiBase: this.manager.apiBase, apiToken: this.manager.apiToken, computerUse }); // no desk id — see the note at the top
    const args = [
      "--mode", "rpc",
      "--session-id", sid,
      "--session-dir", sessionsDir, // its memory stays out of server/pi-home/sessions entirely
      "--name", "deskwork-chat",
      "--no-extensions",
      "-e", EXT,
      "-nc",
      "-na",
      "--tools", CHAT_TOOLS,
      ...(await hasDir(BROWSER_SKILL) ? ["--skill", BROWSER_SKILL] : []),
      ...(computerUse && (await hasDir(COMPUTER_SKILL)) ? ["--skill", COMPUTER_SKILL] : []), // not seated while the switch is off: an assistant that was not given the capability is not told about it
      "--append-system-prompt", CHAT_PROMPT,
      ...(settings.model ? ["--model", String(settings.model)] : []),
      ...(settings.thinking ? ["--thinking", String(settings.thinking)] : []),
    ];
    const proc = spawnRpc({ args, cwd: wsDir, env });
    this.proc = proc;
    this.state = "idle";
    this.stderrTail = "";
    proc.on("error", (err) => { // spawnRpc's net keeps the server alive; the chat just goes offline
      if (this.proc !== proc) return;
      this.proc = null;
      this.state = "off";
      this.emit({ t: "chat-state", state: "off" });
      console.error("[chat] seating pi failed:", err.message);
    });
    proc.stderr.on("data", (c) => {
      this.stderrTail = (this.stderrTail + c.toString("utf8")).slice(-4000);
    });
    onRpcLines(proc, (ev) => {
      try { this.handle(ev); } catch (e) { console.error("[chat] handler error", e); }
    });
    proc.on("exit", (code, sig) => {
      if (this.proc !== proc) return; // intentionally killed — stay silent
      this.proc = null;
      this.state = "off";
      this.questions.clear();
      this.emit({ t: "chat-state", state: "off" });
      if (this.stderrTail) console.error("[chat pi stderr]", this.stderrTail.slice(-1500));
      void code; void sig; // a chat that stepped away is not news; the next message seats another
    });
    this.send({ type: "get_state" }, true);
    this.emit({ t: "chat-state", state: "idle" });
    console.log(`[deskwork] seated a chat at ${this.wsId}${settings.model ? ` model=${settings.model}` : ""}`);
    this.armIdle();
  }

  send(cmd, quiet) {
    if (!this.proc) return false;
    this.proc.stdin.write(JSON.stringify(cmd) + "\n");
    void quiet;
    return true;
  }

  async message(text) {
    await this.ensure();
    const streaming = this.state === "working";
    this.line("you", text);
    this.emit({ t: "chat-you", text });
    this.send(streaming ? { type: "steer", message: text } : { type: "prompt", message: text });
    this.armIdle();
  }

  answer({ id, value, cancelled }) {
    const q = this.questions.get(id);
    this.questions.delete(id);
    if (!q) return false;
    this.send(cancelled
      ? { type: "extension_ui_response", id, cancelled: true }
      : { type: "extension_ui_response", id, value: String(value ?? "") });
    const said = cancelled ? "(dismissed)" : String(value ?? "");
    this.line("answer", said);
    this.emit({ t: "chat-answer", id, value: said });
    return true;
  }

  stop() {
    if (this.proc) this.send({ type: "abort" });
  }

  kill() {
    const p = this.proc;
    clearTimeout(this.idle);
    if (!p) return;
    this.proc = null;
    killRpc(p);
    this.state = "off";
    this.questions.clear();
  }

  // step away and wait until the process has really gone: pi holds its session file open, and
  // setting it aside while pi is still writing invites a second copy of the memory
  async dismiss() {
    const p = this.proc;
    if (!p) return;
    this.kill();
    if (p.exitCode !== null || p.signalCode !== null) return;
    await new Promise((res) => {
      const t = setTimeout(res, 4000);
      p.once("exit", () => { clearTimeout(t); res(); });
    });
  }

  // ---------- event translation ----------
  /* Every frame here is `chat-*` for one reason: the desk's drawer renders whatever the stream
     carries under the plain names, so a chat riding those names would end up in the human's activity
     trace, which is the one thing this feature promises never to do. */
  handle(ev) {
    switch (ev.type) {
      case "agent_start":
        this.state = "working";
        this.emit({ t: "chat-state", state: "working", activity: "" });
        return;
      case "message_start":
        this.msgGen = (this.msgGen || 0) + 1;
        return;
      case "message_update": {
        const ae = ev.assistantMessageEvent || {};
        const i = typeof ae.contentIndex === "number" ? ae.contentIndex : 0;
        const done = typeof ae.content === "string" ? ae.content.slice(0, LIVE_CAP) : "";
        const kind = ae.type?.startsWith("thinking") ? "think" : "text";
        if (ae.type === "text_delta" || ae.type === "thinking_delta") {
          if (ae.delta) this.emit({ t: "chat-delta", k: kind, d: ae.delta, i, g: this.msgGen });
        } else if (ae.type === "text_start" || ae.type === "thinking_start") {
          this.emit({ t: "chat-delta", k: kind, ph: "open", i, g: this.msgGen });
        } else if (ae.type === "text_end" || ae.type === "thinking_end") {
          this.emit({ t: "chat-delta", k: kind, ph: "end", i, g: this.msgGen, e: done });
        }
        return;
      }
      case "message_end": {
        const msg = ev.message;
        if (!msg || msg.role !== "assistant") return;
        const text = (msg.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
        if (text) {
          this.line("waka", text);
          this.emit({ t: "chat-say", text });
        }
        if (msg.stopReason === "error") this.fail(msg.errorMessage || text || "the assistant hit an error");
        return;
      }
      case "tool_execution_start":
        // no tool log here — but a pill that says nothing for two minutes reads as a hung window,
        // so the one word of what it is doing now is worth sending
        this.emit({ t: "chat-state", state: "working", activity: ev.toolName || "" });
        return;
      case "extension_ui_request": {
        const method = ev.method;
        if (method === "select" || method === "input" || method === "confirm") {
          const options = method === "confirm" ? ["Yes", "No"] : Array.isArray(ev.options) ? ev.options : [];
          const title = ev.title || ev.message || "the assistant has a question";
          this.questions.set(ev.id, { title, options });
          this.line("ask", title);
          this.emit({ t: "chat-ask", id: ev.id, title, options });
        } else if (method === "notify") {
          this.emit({ t: "chat-error", text: ev.message || "" }); // the only channel the panel has for asides
        }
        return;
      }
      case "agent_settled":
        this.state = "idle";
        this.emit({ t: "chat-state", state: "idle", activity: "" });
        this.armIdle();
        return;
      case "auto_retry_end":
        if (!ev.success) this.fail(`retry failed: ${oneLine(ev.finalError, 200)}`);
        return;
      case "response":
        if (ev.success === false && ev.command !== "get_state") this.fail(`${ev.command}: ${oneLine(ev.error, 240)}`);
        return;
      case "extension_error":
        this.fail(`extension error: ${oneLine(ev.error, 200)}`);
        return;
      default:
        return; // everything else a chat has no surface for — and no business writing anywhere else
    }
  }
}

export class ChatManager {
  constructor(store, emit, opts = {}) {
    this.store = store;
    this.emit = emit;
    this.chats = new Map(); // wsId -> ChatSession; one conversation per desk, like the desk's own
    this.apiBase = opts.apiBase || `http://127.0.0.1:${process.env.PORT || 8787}`;
    this.apiToken = opts.apiToken || "";
  }

  chat(id) {
    this.store.wsDir(id); // 404 for unknown desks, before anything is spawned
    let c = this.chats.get(id);
    if (!c) {
      c = new ChatSession(this, id);
      this.chats.set(id, c);
    }
    return c;
  }

  peek(id) {
    return this.chats.get(id) || null;
  }

  async state(id) {
    const c = this.peek(id);
    return {
      state: c?.state || "off",
      questions: c ? c.openQuestions() : [],
      messages: await this.store.getChatLog(id),
    };
  }

  async message(id, text) {
    await this.chat(id).message(text);
  }

  answer(id, q) {
    const c = this.peek(id);
    return c ? c.answer(q) : false;
  }

  stop(id) {
    this.peek(id)?.stop();
  }

  /* Empty this desk's side chat. The log is what the panel paints and the session file is what the
     model remembers, so both must go or "clear" is a cover-up: the conversation would still be
     sitting in the prompt. The forgotten session goes outside the workspace, for the same reason
     the desk's does — an amnesiac session must not be able to read its own memory off the desk. */
  async clear(id) {
    this.store.wsDir(id);
    const c = this.peek(id);
    if (c) await c.dismiss();
    const { previous, sessionId } = await this.store.rotateChatSessionId(id);
    const forgotten = await setSessionAside(previous, path.join(CHAT_FORGOTTEN, id), this.store.chatSessionsDir(id));
    await this.store.clearChatLog(id);
    if (c) { c.questions.clear(); this.emit({ t: "chat-state", state: "off", w: id }); }
    this.emit({ t: "chat-cleared", w: id, forgotten: forgotten.length });
    console.log(`[deskwork] cleared the side chat at ${id} (session ${previous || "none"} → ${sessionId}, ${forgotten.length} file(s) set aside)`);
    return { ok: true, sessionId, forgotten: forgotten.length };
  }

  // the desk is gone: its conversation goes with it, process and all
  remove(id) {
    const c = this.peek(id);
    this.chats.delete(id);
    c?.kill();
  }

  stopAll() {
    for (const c of this.chats.values()) c.kill();
  }
}
