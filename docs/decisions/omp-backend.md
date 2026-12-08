# Decision: an alternative assistant backend (`omp`) and a terminal button

> **Status: proposal, not implemented.** This is the research record for a feature that is planned but
> absent from 0.1.0. It is kept because the protocol facts below cost a day to establish and any future
> attempt starts here. Nothing here is a promise for a release.


## Context

DeskWork seats one `pi --mode rpc` child per desk (server/agent.js `AgentSession.ensure`) and one per side chat (server/chat.js `ChatSession.ensure`), with shared spawn/env/kill helpers in server/pi.js. Two asks:

1. **Use the `omp` CLI (Oh My Pi, v18.1.16, `~/.bun/bin/omp`) as an alternative backend**, chosen by a new machine-wide "Assistant CLI" row in the Settings dialog (decided: global, not per desk; values `"pi"` default / `"omp"`).
2. **A `>_ terminal` button in the Activity trace drawer header** that opens the desk assistant's session in a real terminal via resume args, so a power user can watch the full session (subagents, background jobs) in the CLI. Activity trace panel only — no side-chat button (decided).

Everything below is verified this session against omp v18.1.16 (`~/node_modules/@oh-my-pi/pi-coding-agent` src + dist), pi 0.85.1 (`@earendil-works/pi-coding-agent`), and the DeskWork sources.

### Verified protocol facts the implementation relies on

- omp honors `PI_CODING_AGENT_DIR` as its whole agentDir override (dist/cli.js `agentDirOverride` path; src/cli/help-extra.ts:57). Sessions land in `<agentDir>/sessions/<sanitised-cwd>/<ts>_<uuid>.jsonl` plus a companion directory `<ts>_<uuid>/` per session. Skills are discovered from `<agentDir>/skills`. Credentials/config live in `<agentDir>/agent.db` (SQLite, `auth_credentials` table — verified via sqlite3) + `models.db` + `config.yml`.
- omp RPC vocabulary matches pi for everything DeskWork uses: commands `prompt`/`steer`/`abort`/`get_state`, answer frames `extension_ui_response` ({id,value}/{id,cancelled}), event frames `agent_start`, `message_update` (`assistantMessageEvent.{type,contentIndex,content,delta}`), `message_end` (`message.stopReason/errorMessage`), `tool_execution_start/end`, `extension_ui_request` (methods select/input/confirm/notify with id/title/options/message), `response` (`success`, `command`, `data`, `error`), `extension_error`. Differences that matter:
  - **No `agent_settled` event.** omp emits `agent_end` when a run completes (its own rpc-client waits on `agent_end` for idle); it also emits `ready` and `available_commands_update` frames at startup (DeskWork's `default:` case ignores them; `negotiate_protocol` is optional).
  - **No `--session-id` flag.** omp generates its own session UUID; `get_state`'s `response.data` is `RpcSessionState` containing `sessionId` (and `dumpTools`) — that is the capture point. omp `--resume <idPrefix>` resumes by id prefix; there is also `--session` = same setResume semantics.
  - omp flags DeskWork uses that exist: `--mode rpc`, `--session-dir`, `--no-extensions` (explicit `-e` still loads), `-e <file>`, `--tools <list>`, `--append-system-prompt <path-or-text>`, `--model <fuzzy|provider/model>`, `--thinking` (same ladder as pi: off/minimal/low/medium/high/xhigh/max), `--no-title`, `--resume <prefix>`. Flags DeskWork uses that **do not exist** on omp: `--session-id`, `--name`, `-nc`, `-na`, `--skill <path>`, `--list-models`.
  - omp built-in tools: `read,bash,edit,write,grep,glob,lsp,python,notebook,browser,computer,task,todo,web_search,ask` — **no `find`/`ls`**. Extension tools may be named in `--tools`.
  - omp extension API is compatible with server/deskwork.ts as-is: `registerTool({name,label,description,parameters (TypeBox/plain JSON OK),execute(toolCallId,params,signal,onUpdate,ctx)})`, `ctx.ui.select(title, options)` / `ctx.ui.input(title, placeholder)`, and `on("tool_call")` returning `{block:true, reason}` — identical contract (src/extensibility/extensions/types.ts:604-654, 905-933, shared-events.ts:310-332). omp-only optional prop `loadMode:"essential"` keeps an extension tool top-level (extension tools default to "discoverable"); pi 0.85.1 has no `loadMode` and ignores the extra key.
- pi 0.85.1 `--resume` takes **no value** (opens an interactive picker, per its help formatting) — the direct-resume flag is `--session <path|partial-uuid>`.
- server.js already opens native terminals: `termCandidates` (server.js:292-332, Ghostty preferred via `open -na Ghostty --args --working-directory=<dir> --window-save-state=never`, Terminal.app fallback `open -a Terminal <dir>`, module-level `ghosttyBroken` latch + re-detect at :343-347) and `openTerminal` (:337-350). execFile argv arrays only, never shell strings.
- Settings plumbing: `SETTINGS_FIELDS=["model","thinking"]` and `PI_DEFAULT="pi"` sentinel (store.js:26-27); Computer Use is the precedent for a **global-only** field outside SETTINGS_FIELDS (store.js:28-36 `COMPUTER_USE_FIELD`/`computerUseOf`, validated in POST /api/settings at server.js:474-480); `effectiveSettings` (store.js:411-433) flattens layers and returns `from` provenance; `AgentManager.staleSettings`/`reseat` (agent.js:891-914) re-seat seated desks when `spawnedWith` no longer matches. Session ids persist per desk in `.desk/session.json` (store.js:1600-1619) and per chat in `.desk/chat/session.json` (store.js:1691-1704+). `sessionFilesFor(sessionId, sessionsDir)` (pi.js:147-164) walks 4 levels deep matching `_<sid>.jsonl`; `setSessionAside` (pi.js:169-182) renames matches into the forgotten pile.

## Approach

Order: store.js → pi.js → agent.js → chat.js → server.js → public/ → prompt.md/deskwork.ts → verify. agent.js/chat.js/server.js/public are independent of each other once 1-2 land; keep the tree green after each numbered group.

### 1. server/store.js — agent field + session-id capture helpers

- Near `COMPUTER_USE_FIELD` (store.js:33-36) add, in the same comment style:
  ```js
  export const AGENT_FIELD = "agent";
  export const AGENT_CLIS = ["pi", "omp"]; // machine-wide: which CLI seats the assistants
  export function agentOf(settings) {
    return settings?.[AGENT_FIELD] === "omp" ? "omp" : "pi"; // absent key is "pi", never "omp"
  }
  ```
  Comment: the CLI is machine-wide like Computer Use — one binary writes the desk's memory, so a per-desk choice would fork the desk's own history.
- `effectiveSettings` (store.js:411-433): after the `out.computerUse`/`out.from.computerUse` lines add `out.agent = agentOf(g); out.from.agent = "global";`.
- Desk session-id helpers, next to `getOrCreateSessionId` (store.js:1600-1608):
  ```js
  async peekSessionId(id) // read .desk/session.json, return s?.sessionId || null; never creates
  async saveSessionId(id, sessionId) // read-modify-write; no-op when unchanged; writeJsonAtomic({...s, sessionId})
  ```
  (`saveSessionId` preserves `clearedAt`/`clearedFrom` keys written by `rotateSessionId`.) Mirror both for the chat: `peekChatSessionId` / `saveChatSessionId` beside `getOrCreateChatSessionId` (store.js:1691).

### 2. server/pi.js — omp credentials, skill discovery, spawn binary

- `ensurePiHome` symlink loop (pi.js:35-52): extend the file list with `["config.yml", "agent.db", "agent.db-wal", "agent.db-shm", "models.db", "models.db-wal", "models.db-shm"]` sourced from `~/.omp/agent` — same try/access/lstat/symlink pattern, each skipped when the source is missing. Comment: omp keeps credentials in SQLite (`auth_credentials` in agent.db); the db/-wal/-shm trio must be linked together so both paths share one WAL.
- New export `async function syncSkills(computerUse)`: ensure `PI_HOME/skills/` exists; for each of `[SKILL, BROWSER_SKILL, COMPUTER_SKILL]`: if the source dir exists and (it is not COMPUTER_SKILL or `computerUse`) → ensure a symlink `PI_HOME/skills/<basename>` → source (create when missing); when the switch is off, `fs.unlink` the computer-use symlink (ignore ENOENT). Call it from `piEnv()` (pi.js:93-111) right after `ensurePiHome()` — `piEnv` already receives `computerUse`, and omp (re)reads skills at spawn.
- `spawnRpc` (pi.js:113-115): add `cmd = "pi"` first destructured param → `spawn(cmd, args, ...)`. Both callers updated in steps 3-4; no other callers exist.

### 3. server/agent.js — desk seating on omp

- `AgentSession.ensure` (agent.js:164-232):
  - `const agentCli = settings.agent;` store `this.backend = agentCli;` and add `agent: agentCli` to `this.spawnedWith` (agent.js:185).
  - Branch the args (keep the existing pi array byte-identical):
    ```js
    const args = agentCli === "omp" ? [
      "--mode", "rpc",
      "--no-extensions", "-e", EXT,
      "--tools", "read,bash,edit,write,grep,ask_user,update_plan",
      "--append-system-prompt", PROMPT,
      "--no-title",
      ...(settings.model ? ["--model", String(settings.model)] : []),
      ...(settings.thinking ? ["--thinking", String(settings.thinking)] : []),
    ] : [ /* existing pi array unchanged */ ];
    ```
    Rationale for each delta from pi's list: no `--session-id` (omp generates its own; captured in `handle`), no `--name`/`-nc`/`-na` (flags don't exist on omp), no `--skill` (skills arrive via `PI_HOME/skills` discovery), `--no-title` (omp's auto-title would make a surprise model call; pi's `--name deskwork` has no omp equivalent).
  - `spawnRpc({ cmd: agentCli, args, cwd: wsDir, env })`.
- `handle` (agent.js:518-667):
  - Extract the `agent_settled` body (agent.js:645-654) into a private `settle()` method. `agent_settled` calls it unconditionally; `agent_end` (currently `return;` at agent.js:643-644) calls it only when `this.backend === "omp"`.
  - `case "response":` (agent.js:655-660) — before the failure check add:
    ```js
    if (ev.success && ev.command === "get_state" && typeof ev.data?.sessionId === "string" && this.backend === "omp")
      this.store.saveSessionId(this.wsId, ev.data.sessionId).catch(() => {});
    ```
- `AgentManager.staleSettings` (agent.js:891-901): add `|| s.spawnedWith.agent !== now.agent` to the comparison and `agent: now.agent` to the `now` object. The existing re-seat offer flow then covers backend switches for seated desks with no further changes.

### 4. server/chat.js — side chat on omp

- `ChatSession.ensure` (chat.js:86-134): same shape as step 3 — `this.backend = settings.agent;`, `agent` into `spawnedWith` (chat.js:93), omp args branch:
  ```js
  ["--mode", "rpc",
   "--session-dir", sessionsDir,
   "--no-extensions", "-e", EXT,
   "--tools", "read,bash,grep,ask_user",
   "--append-system-prompt", CHAT_PROMPT,
   "--no-title",
   ...(settings.model ? ["--model", String(settings.model)] : []),
   ...(settings.thinking ? ["--thinking", String(settings.thinking)] : [])]
  ```
  (`--session-dir` keeps chat memory under `.desk/chat/sessions` on omp exactly as on pi.) `spawnRpc({ cmd: agentCli, ... })`.
- `handle`: `agent_settled` case (chat.js:248-252) — extract body to `settle()`; `agent_end` calls it when `this.backend === "omp"`. `case "response":` (chat.js:256-258) — capture `ev.data?.sessionId` via `this.store.saveChatSessionId(this.wsId, …)` under the same conditions as step 3.

### 5. server/server.js — settings validation + `/api/agent/terminal`

- Imports (server.js:10-11): add `agentOf, AGENT_CLIS` to the store.js import; add `import { sessionFilesFor, SESSIONS } from "./pi.js";`.
- POST `/api/settings` (server.js:462-507): after the `markDoubts` block (:482-489) add, mirroring the Computer Use block:
  ```js
  if (val.agent !== undefined) {
    if (scope !== "global") return json(res, 400, { error: "the assistant CLI is a machine-wide choice — it has no per-desk layer" });
    if (!AGENT_CLIS.includes(val.agent)) return json(res, 400, { error: `agent must be one of ${AGENT_CLIS.join(", ")}` });
    patch.agent = val.agent;
  }
  ```
- New route in the agent-routes region (after the `/api/agent/fire` route, ~server.js:1083):
  ```js
  if (method === "POST" && p === "/api/agent/terminal") {
    const id = await deskOf(url);
    const wsDir = store.wsDir(id); // 404 for unknown desks
    const backend = agentOf(await store.getGlobalSettings());
    const sid = await store.peekSessionId(id);
    if (!sid) return json(res, 409, { error: "this desk has no session yet — summon the assistant once first" });
    if (!(await sessionFilesFor(sid, SESSIONS)).length)
      return json(res, 409, { error: "this desk's session file is not under server/pi-home (forgotten?)" });
    const agentDir = path.join(ROOT, "server/pi-home");
    const cmd = `env PI_CODING_AGENT_DIR=${shQuote(agentDir)} ${backend === "omp" ? "omp --resume" : "pi --session"} ${sid}`;
    let terminal;
    try { terminal = await openTerminalCommand(wsDir, cmd); }
    catch (e) { return json(res, 502, { error: `could not open a terminal: ${e.message}` }); }
    return json(res, 200, { ok: true, backend, sessionId: sid, terminal });
  }
  ```
- Terminal plumbing next to `openTerminal` (server.js:337-352):
  - Extract the candidate selection (probe + `ghosttyBroken` latch + re-detect) from `openTerminal` into `async function pickTerminal()` returning the candidate; `openTerminal(abs)` becomes `pickTerminal()` + existing execFile. Both old and new callers share one detection.
  - New `shQuote(s)` helper (single-quote with `'\''` escaping) near it.
  - New `async function openTerminalCommand(dir, cmd)`:
    - darwin only; other platforms throw `{ message: "opening a terminal at a session is only implemented on macOS" }` (caller maps to 502).
    - Ghostty candidate: `execFileP("open", ["-na", "Ghostty", "--args", `--working-directory=${dir}`, "--window-save-state=never", `--command=/bin/zsh -lc ${shQuote(cmd)}`], { timeout: 8000 })` — the whole `--command=...` is one argv element, so spaces inside survive; wrapping in `zsh -lc` makes quoting shell-correct regardless of how ghostty tokenizes the value. On any failure: set the `ghosttyBroken` latch, re-pick, fall through to Terminal.
    - Terminal.app candidate: `execFileP("osascript", ["-e", `tell application "Terminal" to do script ${appleStr(`cd ${shQuote(dir)} && ${cmd}`)}`], { timeout: 8000 })` where `appleStr` backslash-escapes `\` and `"` for the AppleScript double-quoted string; `do script` opens a new window and runs via the user's shell.
    - Returns the candidate `name` ("Ghostty" / "Terminal").

### 6. public/index.html — button + settings row

- Drawer header: insert between `btnTraceBottom` (:138) and `btnTraceClear` (:139):
  ```html
  <button id="btnTraceTerminal" class="ghost" title="Open this desk's conversation in your terminal (pi --session / omp --resume): watch everything, including subagent and background-job activity. While the assistant is seated, watch but don't type there — two writers on one memory.">&gt;_ terminal</button>
  ```
- Settings dialog, global section — after the `setGThinking` row (:305):
  ```html
  <div class="setrow"><label for="setGAgent">Assistant CLI</label><select id="setGAgent"></select></div>
  ```
- Model rows get text-input twins for omp (free-text fuzzy match; the pi catalog dropdown does not apply). Inside the `setGModel` setrow (:304), after the select: `<input type="text" id="setGModelText" class="hidden" placeholder="e.g. opus, gpt-5.2, openai/gpt-5.2" spellcheck="false" />`; same twin `id="setModelText"` in the desk `setModel` row (:313).

### 7. public/app.js — dialog logic + drawer handler

- `paintSettings` (:6098-6113): after the existing fills, fill `#setGAgent` (options `pi` → "pi — the coding agent CLI", `omp` → "omp — Oh My Pi"; select `settingsData.global?.agent || "pi"`) when `!settingsTouched`, then call a new `paintAgentUI()`:
  ```js
  function paintAgentUI() {
    const omp = $("#setGAgent").value === "omp";
    $("#setGModel").classList.toggle("hidden", omp);
    $("#setGModelText").classList.toggle("hidden", !omp);
    $("#setModel").classList.toggle("hidden", omp);
    $("#setModelText").classList.toggle("hidden", !omp);
    if (omp) { $("#setGModelText").value = settingsData?.global?.model || ""; $("#setModelText").value = settingsData?.settings?.model || ""; }
  }
  ```
  When omp is selected, skip `fillModelSelect` for the two selects (the catalog is pi's) but still fill `#setGThinking` (identical level vocabulary).
- `#setGAgent` change listener: set `settingsTouched = true`, call `paintAgentUI()`.
- `piLabel` (:6027-6031): agent-aware — when the dialog's CLI is omp, return `"omp's own config"` without the value (settingsData.piDefault is pi's settings, meaningless for omp); otherwise unchanged.
- Save handler (:6178+):
  - Guard (:6180): replace `!settingsData || !$("#setGModel").options.length` with `!settingsData` only (under omp the selects are legitimately unfilled).
  - Payload: `const omp = $("#setGAgent").value === "omp";` → `global: { agent: $("#setGAgent").value, model: (omp ? $("#setGModelText").value.trim() : $("#setGModel").value) || null, thinking: …, computerUse: …, markDoubts: … }`, desk layer analogous with `$("#setModelText")`. Empty text under omp means "inherit", same as `""` on the select.
  - The stale/re-seat block (:6205-6222) needs no changes: `r.stale` now carries agent mismatches.
- Drawer wiring block (~:2600, with the other drawer listeners):
  ```js
  $("#btnTraceTerminal").addEventListener("click", async () => {
    try {
      const r = await api("/api/agent/terminal", "POST");
      toast(`the session opened in ${r.terminal || "your terminal"}`, "info");
    } catch (err) { toast(`couldn't open the terminal: ${err.message}`, "error"); }
  });
  ```
- The `settings` SSE merge (:1726-1730) needs no edit: `effective.agent` rides along in the payloads and `paintSettings` repaints.

### 8. server/prompt.md + server/deskwork.ts — backend-neutral text, top-level tools

- prompt.md lines 40-41: replace ``Prefer `read`/`grep`/`find`/`ls` over `bash` for looking around; keep commands short and harmless.`` with ``Prefer the read-only tools over `bash` for looking around; keep commands short and harmless.`` (omp has no find/ls; pi behavior unchanged).
- deskwork.ts: add `loadMode: "essential",` to both `registerTool` definitions (after `executionMode` on ask_user, after `parameters` on update_plan). omp defaults extension tools to "discoverable"; `essential` keeps ask_user/update_plan always top-level. pi 0.85.1 has no `loadMode` and ignores the extra key (verified: 0 hits in pi's bundle).

## Critical files & anchors

- server/pi.js — `ensurePiHome` (:35-70), `piEnv` (:93-111), `spawnRpc` (:113-115), `sessionFilesFor` (no code change needed: omp's companion dirs are simply left in place by the existing walk; only files matching `_<sid>.jsonl` move — omp's per-session directory stays behind, which is acceptable because the .jsonl is the memory; do NOT extend the matcher).
- server/agent.js — `ensure` args (:185-203), `handle` cases `agent_end`/`agent_settled`/`response` (:643-660), `staleSettings` (:891-901).
- server/chat.js — `ensure` (:86-134), `handle` cases (:196-265).
- server/server.js — settings route (:451-528), terminal candidates/`openTerminal` (:278-352), agent routes (~:1042-1083).
- server/store.js — fields (:26-36), `effectiveSettings` (:411-433), session-id helpers (:1600-1619, :1691-1704).

## Verification

Prereqs: `omp` on PATH (v18.1.16 present), `pi` present, Ghostty installed (it is), node ≥ 20. All server work against an isolated instance: `PORT=8899 DESKWORK_ASR_AUTOINSTALL=0 node server/server.js` (kick.sh convention; never the real 8787).

1. Syntax: `node --check server/pi.js server/agent.js server/chat.js server/server.js server/store.js public/app.js` (app.js is a plain script; `node --check` accepts it).
2. **omp seat smoke (throwaway /tmp script, no model billing):** spawn `omp --mode rpc --no-extensions -e <repo>/server/deskwork.ts --tools read,bash,edit,write,grep,ask_user,update_plan --append-system-prompt <repo>/server/prompt.md --no-title` with `PI_CODING_AGENT_DIR=<repo>/server/pi-home`, cwd `<repo>/workspaces/<any desk>`, DeskWork's `piEnv` allow-list; write `{"type":"get_state"}\n`; read JSONL ~5s. Assert: `ready` frame appears; `response` for get_state has `data.sessionId` (uuid) and `data.dumpTools` includes `ask_user` and `update_plan`. SIGKILL child; delete the session file + companion dir it created under `server/pi-home/sessions/`. This proves env, credentials symlinks, extension load, and tool registration in one shot.
3. **Route probe (isolated instance, real spawn allowed once — item7-probe precedent):** create a desk; `POST /api/settings {"global":{"agent":"omp"}}`; `POST /api/agent/terminal` → 409 "no session yet". Seed `.desk/session.json` with a uuid and a fake file `server/pi-home/sessions/--probe--/<ts>_<uuid>.jsonl` → `POST /api/agent/terminal` → 200, body `{backend:"omp", terminal:"Ghostty"}`, and a real Ghostty window opens running the resume command (verify visually, close the window). Switch global agent to `"pi"` → 200 with `pi --session <uuid>` as the command (assert via the returned cmd fields by returning `cmd` in the 200 body — include `cmd` in the response for testability). `POST /api/agent/clear-traces` → seeded file moves to `server/pi-home/sessions-cleared/<id>/`. Add this as a permanent probe `tools/probe/agent-terminal-probe.mjs` following tools/probe/item7-probe.mjs's shape (409s, cmd shape, one real spawn).
4. **E2E omp turn (one cheap prompt, isolated instance):** global agent=omp; `POST /api/agent/summon` with "Say `seated` and nothing else." on the default omp model. Assert: SSE/trace shows `say`; `.desk/session.json` now holds omp's own uuid (differs from the pre-spawn uuid); `<ts>_<ompUuid>.jsonl` exists under `server/pi-home/sessions/`; then clear-traces moves it aside. Repeat once with global agent=pi on another desk: seated argv is pi's existing list (server log line `[deskwork] seated …`), behavior unchanged.
5. **UI (browser tool against the isolated instance):** Settings shows the "Assistant CLI" row; switching to omp swaps both Model selects for text inputs and back; drawer shows `>_ terminal`; clicking it toasts and opens Ghostty.

## Assumptions & contingencies

- **omp credentials by symlink** (`~/.omp/agent` SQLite trio → `server/pi-home`), mirroring how pi's auth.json is shared today. If an omp seat fails on auth (step 2/4 stderr), run `PI_CODING_AGENT_DIR=<repo>/server/pi-home omp` once interactively to see the error; fall back to copying the trio instead of symlinking, or to omp's `auth-broker`, based on what the stderr says.
- **Ghostty `--command` acceptance** is unverified until the real spawn in step 3; the `zsh -lc` wrapper makes quoting correct either way. If Ghostty opens a plain shell instead of the command (flag rejected), the Terminal.app path is the proven fallback — flip candidate order only if that reproduces.
- omp resume lookup requires the TUI's cwd to match the spawn cwd (workspace dir); the endpoint always passes `wsDir` as working directory, so this holds by construction.
- pi desks resume with `--session <id>` rather than the user-mentioned `--resume`, because pi's `--resume` takes no value and opens a picker (verified from pi --help); omp uses `--resume <id>` literally as asked.
- After "forget" (`clear-traces`/fire) the terminal button 409s until the next summoning seats a fresh session — intended, since the old file is intentionally out of reach.
