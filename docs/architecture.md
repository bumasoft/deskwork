# How DeskWork is put together

One person, one Mac, one desk. Nothing here talks to a server of ours, because there is no server of ours.

## The two processes

```
┌───────────────────────────── Electron main (electron/main.js) ─────────────────────────────┐
│  spawns the server as a child node process, owns the window, the tray, the app menu,        │
│  and the native file/folder dialogs.                                                        │
│                                                                                             │
│   ┌──────────────── server/server.js (plain node) ────────────────┐                        │
│   │  HTTP on 127.0.0.1:<port>  ·  SSE on /api/events              │                        │
│   │  store.js   the desk on disk                                  │                        │
│   │  agent.js   one `pi --mode rpc` child per desk                │                        │
│   │  chat.js    one child per side chat                           │                        │
│   │  marks.js   marginalia and the memo                           │                        │
│   │  team.js    subagent runs: spawn, trace, wake                 │                        │
│   │  worktree.js  worktree checks + cleanup for team runs                   │                        │
│   └───────────────────────────────────────────────────────────────┘                        │
│                                                                                             │
│   ┌──────────────── renderer (public/) ───────────────────────────┐                         │
│   │  index.html + app.js: the desk itself. Talks to the server    │                         │
│   │  only over /api/* with the token from a <meta> tag.           │                         │
│   └───────────────────────────────────────────────────────────────┘                        │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

The renderer has **no node integration** (`contextIsolation: true`, `sandbox: true`). Its only bridge to
the main process is `electron/preload.cjs`, which exposes exactly one thing: turning a dropped `File`
into a real path, so a folder dropped on the desk can be *linked* rather than copied.

## Boot

1. `electron/main.js` picks a port (default `8787`) and spawns `server/server.js`.
2. The server creates or reads `workspaces/.server.lock` (mode `0600`) that holds the API token, prints
   the URL, and starts answering.
3. It serves `public/index.html` with the token injected as `<meta name="deskwork-token" content="…">`.
4. The page's first call is `GET /api/boot`: everything the desk needs to paint itself in one response.
5. `public/net.js` (loaded before anything else) owns `dwFetch` / `dwEventSource`, which add the token to
   every request and re-read it once after a `401` — so a server restart under an open window does not
   silently stop the desk from saving.

Every `/api/*` call is gated, including `/api/boot`. `/api/events` (Server-Sent Events) also accepts
`?token=` because `EventSource` cannot set headers. `DESKWORK_ALLOW_ANON=1` disables the gate for the
probe rig only; it is not a user setting.

## The assistant

`server/pi.js` resolves *which* assistant runs:

1. `DESKWORK_PI_BIN` (power users, probes),
2. `DATA/vendor/pi` — a copy fetched later by "re-fetch assistant", so repair never writes inside the
   app bundle,
3. `vendor/pi` — the copy shipped in the app bundle,
4. `pi` on `PATH` (dev checkouts).

It runs on Electron's own node via `ELECTRON_RUN_AS_NODE=1`, so the app never needs a second interpreter
installed. `server/pi-version.js` pins the version and the accepted range; a mismatch is reported as
`assistant_version` instead of failing in the middle of a turn.

pi is one bundle with one runtime dependency left outside it: `@silvia-odwyer/photon-node`, the WASM
decoder its image pipeline imports. A missing decoder does not throw — pi reads it as "no pictures this
turn" and hands the model `[Image omitted: …]` — so `scripts/fetch-pi.mjs` installs that one package
into `vendor/pi/node_modules`, `build:check` refuses to build without it, and `test:assistant` pushes a
real PNG through pi's own `resizeImage` to prove the assistant can see.

`server/agent.js` seats **one** child per desk, `server/chat.js` one per side chat. Both speak pi's RPC
protocol over stdio (`prompt`, `steer`, `abort`, `get_state`; events `message_update`, `tool_execution_*`,
`extension_ui_request`, …). Sessions persist in the desk's `.desk/session.json` and are resumed on the
next summon. An idle seat is released; the transcript is what persists.

The assistant's own skills and system prompts live in `server/prompt.md`, `server/chat-prompt.md`,
`server/deskwork.ts` (the desk tools it may call) and `skills/`.

## The team

A desk can opt in to a **team** of subagents (`server/team.js`, the `TeamManager`). The desk assistant
stays the manager: it defines the team by interview, then employs its roles as background workers. Each
run is one more `pi --mode rpc` child, seated the way `chat.js` seats the side chat — fresh session,
restricted tools (`read,write,edit,bash,grep,find,ls`), no desk skill, no `DESKWORK_DESK` — with the
subagent contract (`server/team-prompt.md`) plus the role's prompt as its system prompt. A subagent
cannot talk to the human and cannot place sheets; its outputs are its files and its trace.

The parts that matter:

- **The off-state is the default.** `DESKWORK_TEAM=off` — the desk's `.desk/settings.json` `team` field,
  desk layer only, no global inheritance — means the seated assistant gets no `team_*` tools, no prompt
  clause and no mention: the same gating Computer Use uses. `team-probe` asserts it on the seating args
  and the prompt text, not on good intentions.
- **Wake.** Every terminal outcome of a run wakes the desk assistant on its own: `steer` if it is
  mid-turn, `prompt` if seated-idle, seat-then-`prompt` if off. A finished or failed subagent is news;
  an idle-killed one is not.
- **Lifecycle.** Up to `DESKWORK_TEAM_MAX` (default 5) concurrent runs per desk; a run idle for 30
  minutes steps away; a server restart marks running runs `interrupted` (no wake storm after a crash).
  Fire and clear-traces stand the desk's runs down.
- **Records.** Each run is a folder under the desk's `.desk/team/runs/<runId>/` — `meta.json`,
  `trace.jsonl`, `sessions/` — the same event vocabulary as the desk trace. See
  [data-model.md](data-model.md).
- **Worktrees.** `team_spawn` takes `worktree: true` for a subagent that should work in an isolated
  git worktree instead of on the repo's current branch. The server never runs `git worktree add`:
  it checks the base folder is inside a repo with commits (refusing the spawn early otherwise),
  records the plan — branch `deskwork/<runId>`, path under the run folder — and the subagent's task
  carries the instruction block that tells it to create the worktree itself, work only there, and
  report where its changes are. `server/worktree.js` is the server's half: a read-only repo check,
  `worktree list` for status, and the fireDesk cleanup (`worktree remove` + `prune`) — with its own
  allowlist, because `git.js`'s write door stays the four words its header promises. Finished runs
  keep their worktree for review; merging or deleting it is the human's call.

## The desk on disk

Everything the app owns is under one data folder (`DESKWORK_DATA`, default
`~/Library/Application Support/deskwork`). The desk itself — `desk/`, `findings/`, `output/`, `.desk/` —
is a workspace folder inside it. See [data-model.md](data-model.md).

## Deliberate choices a reader might otherwise "fix"

- **`asar: false`.** The app must be able to `spawn` its assistant, its skill scripts and its probe
  helpers from real paths. Packing them into an asar archive breaks `execFile`. The cost is a slower first
  launch; the benefit is that the machinery is inspectable with `ls`.
- **The vendored assistant is 27 MB unpacked.** It is the price of "no second install". It is pinned,
  hash-verified at fetch time (`scripts/fetch-pi.mjs`), and MIT licensed — see `THIRD-PARTY-NOTICES.md`.
- **Whisper is not downloaded at boot.** Dictation is opt-in: the download starts when a person asks for
  it (`DESKWORK_ASR_AUTOINSTALL=1` restores the old behaviour for a probe machine).
- **The window never navigates to a remote origin** and the CSP forbids inline scripts. `style-src` keeps
  `'unsafe-inline'` because each sheet carries its own CSS custom properties.

## Where to add a thing

| You want to… | Touch |
| --- | --- |
| add a desk item kind | `server/store.js` (`stackOf`, `addItem`), `public/app.js` (`KIND_META`), a probe |
| add an API route | `server/server.js` (route table near the top), `skills/deskwork-desk/references/api.md` |
| add a UI surface | `public/index.html` + `public/app.js`; give the modal `role="dialog" aria-modal="true"` and an accessible name — the focus trap is automatic |
| change the assistant's instructions | `server/prompt.md`, `server/chat-prompt.md` |
| add a team tool | `server/team.js` (the manager), `server/deskwork.ts` (the gated tool), `tools/probe/team-probe.mjs` |
| add a git verb for teams | `server/worktree.js` (its own allowlist — `git.js`'s doors stay as they are), a probe |
| add a probe | `tools/probe/`, then register it in `tools/probe/run-unit.mjs` if it is Chrome-free |

## Testing

See [probes.md](probes.md). The short version: `npm test` is Chrome-free and runs in CI on every push;
the browser probes drive a real Chrome through a self-contained rig.