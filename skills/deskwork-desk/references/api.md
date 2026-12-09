# The DeskWork HTTP API, as seen from one desk

Plain JSON over HTTP on the human's own machine. It is the app's front door:
every route below is what the DeskWork window itself calls, so anything you do shows up there, live.

```
BASE   http://127.0.0.1:8787        (what DESKWORK_API says; it is the truth, the default is a guess)
```

## The token

The server mints a token at boot and refuses every `/api` request that does not carry it — a page in
the same browser cannot read the desk's HTML, and a stray script cannot write to the desk. When
DeskWork seats you, `DESKWORK_API_TOKEN` is in your environment and the desk helper sends it for you.
If you call the API with `curl`, send it yourself:

```bash
curl -s -H "x-deskwork-token: $DESKWORK_API_TOKEN" "$DESKWORK_API/api/state?ws=$DESKWORK_DESK" | head -c 400
```

The event stream (`/api/events`) is the one route that takes it as `?token=` — EventSource cannot set
a header. A `401` means the token is missing, or the server restarted and minted a new one: read it
from `workspaces/.server.lock` (the same file that carries the port) rather than guessing.

## How a request finds *your* desk

Every desk is addressed per request: `?ws=<desk-id>` on the query string. Without it the server
uses the registry's "active" desk, which is whatever the human last clicked — **never rely on that
omission**; you can end up writing to a different desk's papers.

- `DESKWORK_DESK` / the desk folder's own name is your desk id (`export-api-mtms1h7i`, `my-first-desk-mtkgh2bt`, …).
- `GET /api/boot` lists every desk on the server, and `404 workspace not found` is what an unknown id gets you.
- One route takes the id in the body instead: `POST /api/workspaces/reveal`.

## Responses, errors, limits

- Errors are JSON: `{ "error": "say which sheets: stack (or null for the whole desk), or ids" }`
  with a 4xx status. The message is written for a human — read it, it names the fix.
- Bodies are JSON (except `/api/asr`, which takes raw audio). Request cap 80 MB, per-file cap 24 MB.
- `404 not found` on an item id means the sheet left the desk while you were working (the human
  shelved it, or cleared the stack). Nothing is destroyed by a shelf action — but it is not yours to reach.
- `410 the sheet vanished` / `the sheet is no longer on disk`: the manifest knows a file that is gone.

## What the desk is made of

```
<desk folder>/            ← your cwd
├── desk/{specs,notes,files,images,folders}/   the human's context (write only through the API)
├── findings/  output/                          your papers (every file there becomes a sheet at turn end)
└── .desk/                                      the app's ledgers — READ-ONLY to you
    ├── manifest.json   the sheets, in the order they lie on the desk
    ├── plan.json       what you pinned to the clipboard
    ├── memos.json      one memo per finished turn (+ the turn counter)
    ├── touched.json    what changed in the human's own folders, measured on disk
    ├── trace.jsonl     the activity log the window scrolls through
    ├── session.json    this desk's pi session id
    └── trash/ trash.json   the shelf: a sheet put away, with its file moved here
```

An item (a "sheet") as the manifest and every API response show it:

```json
{ "id": "3f9a1c22", "kind": "spec", "title": "export-api.md",
  "path": "desk/specs/export-api.md", "addedAt": 1788515700000,
  "source": "user", "size": 4213, "mime": "text/markdown",
  "meta": null, "turn": null }
```

`kind` → the stack it lies on: `spec`→specs, `note`/`voice`→notes, `file`→files, `image`→images,
`folder`→folders, `artifact`/`memo`→the assistant's stack. `turn` is the assistant turn that
produced a sheet, and `source: "agent"` marks it as yours — but both only ever get set on your
*papers* under `findings/` and `output/`. A sheet you place through these routes arrives exactly
like one the human placed (`source: "user"`, `turn: null`): the desk has no way to tell the two
apart, so name what you placed in your own words, and only once.

---

# Routes the helper uses (and the ones you should use)

| Method | Route | Body | Returns |
| --- | --- | --- | --- |
| `GET` | `/api/boot` | — | `{ activeId, workspaces: [{ id, name, createdAt }] }` |
| `GET` | `/api/state` | — | `{ workspace, items, plan, agent, trace, shelf, memos, touched, markCounts }` — the whole desk in one call |
| `POST` | `/api/items/spec` | `{ title?, body, meta? }` | the new item. Title gets `.md`; an existing name gets `-2`, `-3` |
| `POST` | `/api/items/note` | `{ title?, body, meta?, kind?: "voice" }` | the new item. `kind: "voice"` marks a voice-note transcript |
| `POST` | `/api/items/upload` | `{ kind: "file"\|"image", files: [{ rel, data: base64, mime? }] }` | `{ items: [...] }`. Per file, the extension decides file vs image; `rel` may hold `sub/dirs` |
| `POST` | `/api/items/folder` | `{ path }` (absolute; server expands `~/…`) | the link item, `meta: { ref, files }`. An empty `path` opens a folder **picker on the human's screen** — leave it filled in |
| `PUT` | `/api/items/:id` | `{ title?, body? }` | the item, re-read from the manifest. `body` only for `spec`/`note`/`voice`/`artifact`; anything else takes `title` only |
| `GET` | `/api/items/:id/content` | — | `{ item, content }` — `{kind:"text",text}` / `{kind:"folder",entries,total,ref,missing?}` / `{kind:"image",url}` / `{kind:"binary",size}` |
| `GET` | `/api/items/:id/raw` | — | the bytes, whatever they are |
| `GET` | `/api/memos` | — | `{ memos, touched }` — the memos still on the desk |
| `GET` | `/api/marks?sheet=<id\|memo:N>` | — | `{ marks, counts }` — the margin: every mark on this desk (or on one sheet). Each mark carries a derived `awaiting`: the human's answer, in their own words, that the assistant has not acknowledged by closing the mark itself. `counts` is what is owed TO the human: `open` includes `orphaned`, `awaiting` counts unanswered-back answers |
| `POST` | `/api/marks/add` | `{ sheetId, kind, author, body, anchor }` | `{ mark }` **201**. `kind`: `doubt` for `author:"agent"`, one of `objection\|query\|keep\|attention` for `"human"` — the desk refuses the other way round. `anchor` = `{ quote }` (a span of a sheet) or `{ type:"field", field, index? }` (a memo). A `quote` not in the sheet is accepted and arrives `orphaned`, never silently dropped. A `doubt` on a clause the human has already answered is **409** and the error quotes their answer — use it, don't re-mark it |
| `POST` | `/api/marks/edit` | `{ id, body, author? }` | the mark, for fixing your own mis-worded sentence. `author:"agent"` on a mark the human wrote is **refused 403** — the assistant may work their sentence, not rewrite it |
| `POST` | `/api/marks/status` | `{ id, status, note?, author? }` | the mark. `status`: `open\|worked\|answered\|declined\|seen\|orphaned`; `answered`/`declined` **require** `note`, and a human settling a `doubt` owes a `note` too (that sentence is the answer the pencil asked for). The desk records `resolution.by` and appends the human's note to an append-only `answers[]`, so their words survive you closing the mark afterwards. `author:"agent"` is refused 403 for `open`/`orphaned` — the assistant's door closes marks, it does not un-close them |
| `GET` | `/api/tray` | — | `{ desks: [{ id, name, rows: [{ kind:"mark"\|"memo", ws, label, … }] }], count }` — everything waiting on the human, across every desk. Read-only; seeing it never changes anything |

Titles are sanitized (slashes become `-`, 120 chars) and filenames are made unique, so a title is a
wish and `item.path` in the response is the fact. Read the response, then quote the path.

## `/api/state`, field by field

| Field | What it is |
| --- | --- |
| `workspace` | `{ id, name, createdAt }` for the desk you asked about |
| `items` | every sheet on the desk, in the order they lie on it (last = in front) |
| `plan` | `{ status, items[] }` — the clipboard you write with `update_plan` |
| `agent` | `{ state: off\|idle\|working, streaming, questions, plan }` for this desk |
| `trace` | the last 400 activity lines (your tools, the human's messages, statuses) |
| `shelf` | what was put away, `{ id, kind, title, path, shelvedAt, at, file }` — memos ride here as `memo-<turn>` |
| `memos` | the last 20 memos still on the desk: `{ turn, headline, sheets[], files[], assumptions[], questions[], openItems[], unread }` |
| `touched` | `{ at, since, folders[] }` — measured changes in the human's linked folders (git when it is a repo) |
| `markCounts` | `{ open, orphaned, awaiting, bySheet }` — how many marks are owed on this desk and on which sheets (the card badges read `open`/`bySheet`); `awaiting` is the human's answers the assistant has not acknowledged |

`GET /api/state` is the cheapest way to answer "what's on my desk?" and the right way to notice the
human placed or took away a sheet while you were working.

---

# Routes the helper withholds — the human's side of the desk

They are listed here so you recognise them, not so you can call them. Each one either takes paper
away from under the human's hand, changes what the assistant is, or spends their money.

| Route | Why it is theirs |
| --- | --- |
| `DELETE /api/items/:id`, `POST /api/items/clear` (`{stack}` or `{ids}`), `POST /api/items/reorder` | removing and reshuffling sheets. The shelf is reversible, but it is the human's gesture |
| `POST /api/marks/delete` (`{id}`) | erasing a mark. Closing one is `POST /api/marks/status`; wiping the human's sentence off is their hand on the desk, and unlike a sheet a mark has no shelf — the sentence was the whole of it |
| `POST /api/shelf/(restore\|throw\|empty)` | `restore` is undo; `throw` and `empty` (with `sweep: true`) destroy files for good, including untracked papers under `findings/` and `output/` |
| `POST /api/memo/shelve`, `POST /api/memo/read` | putting a turn's card away, and marking it read — the human's act of having seen it |
| `POST /api/workspaces`, `/api/workspaces/(select\|rename\|delete)`, `/:id/(select\|rename\|delete)` | creating, switching and deleting desks. `delete` destroys the desk folder and seats its assistant out |
| `GET/POST /api/settings`, `POST /api/settings/reseat` | which model and reasoning effort desks are seated with; reseating sends assistants away mid-thought |
| `POST /api/agent/(summon\|message\|abort\|stop\|clear-traces)` | the buttons on the window. On your own desk: `abort`/`stop` end your turn, `clear-traces` makes you forget the desk, `summon`/`message` speak as the human |
| `POST /api/items/:id/open`, `/:id/terminal`, `POST /api/workspaces/reveal` | open files and terminals on the human's desktop. Harmless, but visible and theirs to press |
| `GET /api/events` | the SSE stream every window listens to. It is the app's wire, not a data source; poll `/api/state` instead |
| `POST /api/asr`, `/api/asr/install`, `GET /api/asr`, `/api/voice-log`, `POST /api/voice-log` | the microphone: local whisper install, transcription, the dictation flight recorder |

If the human asks for something in this half of the table, do it the way an assistant at a desk does:
say exactly which button to press, or ask them to confirm and do the least of it that needs doing.

## The Team routes

These exist only when the desk has the team switch on (Settings ▸ This desk ▸ Team). They are the
assistant's own tools — `team_list`, `team_save`, `team_delete`, `team_spawn`, `team_status`,
`team_message`, `team_abort`, `team_trace` — and the human's read-only view over them. A desk with the
switch **off** is seated with none of the tools and no mention of them. A desk switched **on** is seated
with them even before a team exists — that is the bootstrap: the assistant interviews the human and
`team_save`s the first team, which is then placed at the desk. The spawn routes refuse a desk with no
team yet.

| Method | Route | Body | Returns |
| --- | --- | --- | --- |
| `GET` | `/api/teams` | — | `{ teams: [{ id, name, description, roles: [{ id, name, responsibilities }], updatedAt }] }` — the library, every desk's. `roles` carries each role's id and responsibilities (what `team_list` renders); the full prompt is only in `/api/teams/get` |
| `GET` | `/api/teams/get?id=` | — | `{ team }` — one team, roles and prompts whole |
| `POST` | `/api/teams/save` | `{ team: { id, name, description, roles: [{ id, name, responsibilities, prompt, model, thinking }] }, assign? }` | `{ team, assigned }` — validated; replaces the team with the same id. `model` is `provider/modelId` or null (inherit the desk's); `thinking` is `low\|medium\|high` or null. `assign: true` (the assistant's tool sets it) places the team at the calling desk when that desk is on with no team yet; the manual UI never sets it |
| `POST` | `/api/teams/delete` | `{ id }` | `{ ok }` — and every desk that had it is turned off |
| `GET` | `/api/team/desk?ws=` | — | `{ team: { enabled, id } }` — this desk's assignment |
| `POST` | `/api/team/desk?ws=` | `{ enabled, id? }` | `{ team }` — the toggle. Enabling with no `id` is allowed (the bootstrap: the assistant defines the first team by interview); an `id`, when given, must be real. Turning it off stands the desk's running subagents down |
| `GET` | `/api/team/runs?ws=[&runId=]` | — | `{ runs: [{ runId, roleName, task, state, status, lastReport, error, … }] }` — newest first |
| `GET` | `/api/team/trace?ws=&runId=&tail=40` | — | `{ runId, total, entries: [...] }` — a subagent's activity; the full file is `.desk/team/runs/<runId>/trace.jsonl` |
| `POST` | `/api/team/spawn?ws=` | `{ roleId, task, cwd?, worktree? }` | `{ run }` — employs a role. `cwd` is `desk`, `sandbox`, or an absolute folder. `worktree: true` has the subagent work in an isolated git worktree (branch `deskwork/<runId>` cut from HEAD, which it creates itself and reports); refused (400) when the folder is not inside a repo with commits. Refused (400) with no team; (429) over the concurrency cap |
| `POST` | `/api/team/message?ws=` | `{ runId, text }` | `{ ok, delivered: "steer"\|"prompt" }` — steers a working subagent, or starts an idle one's next turn |
| `POST` | `/api/team/abort?ws=` | `{ runId }` | `{ ok, status }` — stops a running subagent; no wake |

A finished or failed subagent wakes the desk's assistant on its own — a `[team]` message carrying its
report — so the assistant does not poll `team_status` to learn a task ended.

## What the server does with a sheet you placed

`POST /api/items/spec` (and its siblings) write the file under the desk, append to
`.desk/manifest.json`, and broadcast an SSE event (`{t:"item", phase:"add", item, w}`), which is why
the card appears in the window in the moment you place it. That broadcast is the whole point: the API
is not a formality, it is what makes the desk real. It also means the human's own additions arrive the
same way — which is why `items` is worth re-reading rather than remembering.
