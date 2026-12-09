# The data model — plain files, no database

Everything DeskWork knows is a file you can open in an editor. There is no database, no cache to rebuild,
no migration to run by hand. This page is the map of what lives where and what shape it takes.

## Where the data lives

`DESKWORK_DATA` (packaged app: `~/Library/Application Support/deskwork`) holds everything the app writes:

```
workspaces/
  registry.json            which desks exist, in order
  settings.json            global assistant defaults (model, thinking, computerUse, markDoubts…)
  prompt-library.json      saved prompts, shared by every desk
  teams/                    the library of subagent teams every desk draws from
    <team id>/team.json     name, description, roles — see Teams below
  .server.lock             the API token (mode 0600), written at boot
  <desk id>/
    desk/{notes,specs,files,images,folders}/   what the human placed
    findings/  output/                          what the assistant wrote
    .desk/
      manifest.json        the items on the desk
      marks.json           marginalia — the human's marks, the assistant's doubts
      memos.json           one memo per finished turn (the hand-over notes)
      plan.json            the last clipboard plan posted by an assistant
      trace.jsonl          the activity trace, one JSON object per line
      touched.json         what changed in the human's linked folders, read from disk
      assumptions.json     the assumption review a turn was built on
      session.json         the pi session id for this desk
      settings.json        this desk's overrides of the global settings
      chat/                the side chat's own corner: log, session, screenshots
      team/                the team at this desk: runs/<runId>/ per subagent run
    trash.json?            (top level) what was thrown away, restorable from the archive
```

`server/pi-home/` is the assistant's own folder — credentials, sessions, its settings. It is deliberately
separate from the desk: clearing a desk must never clear a login.

## An item (a sheet on the desk)

`manifest.json` is `{ items: [ … ] }`. One item:

```json
{
  "id": "40bfb453",
  "kind": "note",              // note | voice | spec | file | image | folder
  "title": "Instructions.md",
  "path": "desk/notes/Instructions.md",
  "addedAt": 1790066507115,
  "source": "user",            // "user" | "agent"
  "size": 880,
  "mime": "text/markdown",
  "meta": { "editedAt": 1790084872664 },
  "turn": null                 // the turn that dropped it, for agent items
}
```

Two rules matter more than the fields:

- **A folder item is a link, never a copy.** `desk/folders/<title>` is a symlink and `meta.ref` is the real
  path. Deleting the item removes the link, never the folder.
- **`path` is always relative to the desk**, so a desk can be moved or archived and still open.

Files under `desk/` belong to the human and are read-only to the assistant. It writes only to `findings/`
and `output/` — that is a policy enforced in the prompt, the tools (`server/deskwork.ts`) and the probes,
not a file permission.

## Marks (marginalia)

`marks.json` holds `{ marks: [ … ] }`. A mark is one anchored sentence about one span of one sheet:

```json
{
  "id": "m_8f31",
  "sheetId": "40bfb453",
  "kind": "objection",          // objection | query | keep | attention (human) · doubt (assistant)
  "status": "open",             // open | worked | answered | declined | seen
  "quote": "the folder is copied onto the desk",
  "note": "…",
  "anchor": { "before": "…", "text": "…", "after": "…", "rev": "…" },
  "orphaned": false,            // the paper moved and the span was not found
  "createdAt": 1790066507115
}
```

Anchors are text spans with context (`server/marks.js`), re-found after every rewrite. `keep` marks are
re-checked afterwards and reported as kept / rewritten / gone. The assistant may only write `doubt`; the
other four kinds are the human's pen and the API refuses them from the assistant.

## Settings, in layers

```json
{ "model": "openrouter/anthropic/claude-sonnet-4", "thinking": "medium" }
```

- `workspaces/settings.json` — the default for every desk.
- `workspaces/<id>/.desk/settings.json` — this desk's override.
- `null` means "nobody chose here": the global layer falls through to pi's own config, a desk falls
  through to the global layer.
- `"pi"` at desk level is the sentinel for "ignore the global default, let pi decide for this desk".
- `computerUse` has **no desk layer** — the driver and the macOS grants belong to the machine.
- `markDoubts` and `reviewAssumptions` are opt-in at both layers; absent means off.
- `team` has **no global layer** either — the per-desk switch is the opt-in — and `enabled` stands alone:
  a desk can be on with no team yet, and the assistant then interviews you and saves the first one there.

`Store.effectiveSettings(id)` is the only place these are flattened.

## Memos, traces, plans

- `memos.json` — one memo per finished turn. This is what the human reads on coming back: what the
  assistant did, what it assumed, which marks it left open, what it wrote none of.
- `trace.jsonl` — append-only activity: assistant messages, tool calls, plan events. "Clear traces"
  rotates the session id and empties the plan, so the assistant starts from a clean slate without the
  human's papers being touched.
- `plan.json` — the last plan the assistant pinned to the clipboard (`update_plan`).

## Sessions

`.desk/session.json` holds `{ "sessionId": "…" }`; `chat/session.json` does the same for the side chat.
The assistant's transcripts themselves live in `server/pi-home/` (or `DATA/vendor/pi`'s home) as JSONL.
A session is resumed on the next summon; "clear traces" moves the old file aside rather than deleting it.

## Teams

`workspaces/teams/<teamId>/team.json` is one team:

```jsonc
{
  "id": "eng-squad",
  "name": "Engineering Squad",
  "description": "One sentence on what this team is for.",
  "roles": [
    { "id": "architect", "name": "Architect",
      "responsibilities": "What this role owns, one paragraph.",
      "prompt": "The full role prompt, appended to the subagent contract.",
      "model": null,        // "provider/modelId" or null → the desk's effective model
      "thinking": null }    // "low|medium|high" or null → the desk's effective thinking
  ]
}
```

Saving replaces the whole team (validation: unique role ids, non-empty name and prompt); deleting a team
turns off every desk that had it — a desk never points at a ghost.

A desk's assignment is `{ "team": { "enabled": true, "id": "eng-squad" } }` in its `.desk/settings.json`.
Its runs live under `.desk/team/runs/<runId>/`: `meta.json` (role, task, cwd, model, status, wake — and,
for a worktree run, the `worktree` plan: the repo behind the base folder, the branch `deskwork/<runId>`,
and the absolute path of the worktree the subagent creates itself), `trace.jsonl` (the run's activity,
the same event vocabulary as the desk trace) and `sessions/` (the subagent's pi session). Runs do not
survive a server restart; ones found `running` at boot are marked `interrupted`. Firing the desk deletes
`.desk/team/` and removes the desk's worktrees best-effort (`git worktree remove` + `prune`, so no repo
keeps records of folders that are gone); clearing traces kills the runs but keeps the files.

## What is never in here

No analytics, no identifiers beyond file paths on this Mac, no network queue. `GET /api/diagnostics`
renders the same picture in redacted form, which is also what the "copy diagnostics" button puts on the
clipboard — read it before sharing; it deliberately contains no keys.