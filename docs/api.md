# The HTTP API, in one page

The window is a client of the same API you are. There is no private channel: if you can do it over
`/api/*`, the human sees it on the desk, live.

Full route reference: [`skills/deskwork-desk/references/api.md`](../skills/deskwork-desk/references/api.md).
That file is also what the assistant reads when it works a desk, so it is the one that stays current.

```
BASE   http://127.0.0.1:<port>        printed at boot; DESKWORK_API in a seated assistant
```

## The token

The server mints a token at boot, writes it to `workspaces/.server.lock` (mode `0600`) and injects it
into the page it serves as `<meta name="deskwork-token">`. Every `/api/*` call needs it:

```bash
curl -s -H "x-deskwork-token: $DESKWORK_API_TOKEN" "$DESKWORK_API/api/state?ws=$DESKWORK_DESK"
```

`/api/events` is the exception that proves the rule: `EventSource` cannot set a header, so the stream
takes `?token=`. A `401` means the token is missing or the server restarted; re-read the lock file.
`DESKWORK_ALLOW_ANON=1` turns the gate off for the probe rig, and nothing else.

## Which desk

Every request names its desk with `?ws=<desk-id>`. Without it you get the last desk the human clicked —
never rely on that. `GET /api/boot` lists the desks.

## The event stream

`GET /api/events?ws=<id>` is Server-Sent Events. It carries what happened: assistant messages, tool
activity, plan changes, new sheets, marks, memos. The page uses it for everything that is not a direct
answer to a click.

## Errors

`{ "error": "…" }` with a 4xx status, written for a person: the message says what to do, not which
invariant was violated. `404` on an item id usually means the sheet left the desk while you were
working — re-read the manifest rather than retrying blindly.

## Teams

The library itself — `/api/teams`, `/api/teams/get`, `/api/teams/save`, `/api/teams/delete` — is
machine-wide; every desk draws from it. The desk's switch is the gate on employment: `/api/team/desk`
(the toggle and picker), `/api/team/runs` and `/api/team/trace` (what is running and what it did),
`/api/team/spawn`, `/api/team/message`, `/api/team/abort` (the levers the assistant's tools pull) — and
spawn refuses a desk with no team. A desk that never turned the switch on seats its assistant with no
team tools at all; the full table — shapes, validation, the bootstrap rules — is in the skill reference
above.

`/api/team/spawn` takes an optional `worktree: true`: the subagent then works in an isolated git
worktree — a branch `deskwork/<runId>` cut from the repo's current HEAD, which the subagent creates
itself and reports back with the branch and path. The spawn is refused (400) when the folder is not
inside a repo with commits; runs carry the plan in their `meta.json` and in `/api/team/runs`.

## Limits

Request body 80 MB; one file 24 MB. Audio for `/api/asr` is raw, everything else is JSON.