---
name: deskwork-desk
description: Read and arrange the DeskWork desk through the app's own HTTP API — put a spec, note, voice-note transcript, file, image or folder reference on the desk, edit or retitle a sheet, and read the desk's live state (which sheets the human placed, the clipboard plan, the turn memos, the shelf count). Use whenever the human asks you to write or add a spec, take a note, save a transcript, put a file or an image on the desk, link a folder, update a sheet you placed, or asks what is on their desk right now. Never write into desk/ with the file tools — the API is the only door that actually puts a sheet on the desk.
---

# Working the DeskWork desk

The desk is not just a folder. Every sheet the human sees — the stacks in the window, the shelf,
the turn memos — comes from the app's manifest, and the app is the only thing that can add to it.
A file you drop into `desk/specs/` with the `write` tool is invisible: no card, no brief on the
next summoning, no way to put it away. **Anything that should appear on the desk goes through the
API.** Reading is the opposite: the desk folder is right there, so read it directly.

## Find the desk first

`DESKWORK_API` and `DESKWORK_DESK` are in your environment when DeskWork seats you; the helper also falls
back to `workspaces/.server.lock` and to the name of your cwd, so it works even if you lost the env.
Start with one call — it names the desk, the server, and how many sheets are down:

```bash
node "<this skill's folder>/scripts/desk.mjs" whoami
```

`scripts/desk.mjs` sits next to this file; call it by that absolute path and run it **from your
desk folder** (that is what tells it which desk you mean). Keep the folder in a variable so the
calls below read cleanly — `SKILL="<the folder this file is in>"`. If the app is not listening the
script says so plainly — tell the human, do not fall back to writing into `desk/` by hand.

## The commands

| Command | What it does |
| --- | --- |
| `desk.mjs whoami` | which desk, which server, is the app awake |
| `desk.mjs state` | the whole desk: sheets by stack, clipboard plan, recent memos, shelf count |
| `desk.mjs items [--kind spec] [--stack notes] [--json]` | the sheets with their short ids |
| `desk.mjs read <id\|path> [--raw out.bin]` | a sheet's content (or its entry list, if it is a folder) |
| `desk.mjs spec --title "…" --file output/draft.md` | put a spec on the desk |
| `desk.mjs note --body "…"`, `note --voice --file t.txt` | put a note (or a voice transcript) on the desk |
| `desk.mjs add <file…> [--as rel/name.csv]` | put files/images on the desk (extension decides which) |
| `desk.mjs folder ~/code/app` | link a folder elsewhere on the machine — a reference, never a copy |
| `desk.mjs edit <id\|path> [--title T] [--file F]` | rewrite a sheet in place; the human sees it change |
| `desk.mjs marks [--answers\|--all] [--sheet id\|path\|memo:N]` | **the margin**: the open marks AND the human's answers to your doubts that you have not acknowledged (`--answers` alone, `--all` for everything settled too) |
| `desk.mjs resolve <mark-id> --status worked\|answered\|declined\|seen [--note "…"]` | say what you did with a mark — and, on a mark the human answered, say that you read it |
| `desk.mjs doubt --sheet … --quote "…" --body "…" --resolve-with "…"` | **the pencil**: your own uncertainty, on the clause you doubt |

Long text belongs in `--file` (your paper arrives unmangled) or `--stdin` (a heredoc), not in
`--body` with shell quoting. `add` and `folder` take real files, so any path works — absolute,
`~/…`, or relative to where you are standing.

## Two ways to read, and when each is right

- **`read`/`grep`/`find` on the desk folder** — for content. `desk/specs/*.md`, `desk/notes/*.md`,
  images, and everything under a linked folder in `desk/folders/`. Fast, and it does not bother the app.
- **`desk.mjs state` / `items`** — for the desk as the human sees it: which sheets exist and what
  ids they answer to, which stack each lies on, its size, and whether it is still there at all;
  what is on the shelf; what the clipboard says; and whether the human placed or took away
  something since you looked. Re-run it rather than remembering when you are working "the notes on
  my desk".

## Recipes the human actually asks for

**Draft a spec, then lay it down.** Write the paper in `output/` first, so it is yours and the
human can read the draft, then place it:

```bash
node "$SKILL/scripts/desk.mjs" spec --title "Export API" --file output/export-api.md
# → placed spec: desk/specs/export-api.md (id 3f9a1c22)
```

**Take a note of a decision** made in conversation, so it survives the turn:

```bash
node "$SKILL/scripts/desk.mjs" note --title "Why we kept the shelf" --stdin <<'EOF'
Decided: nothing is destroyed until the shelf is emptied…
EOF
```

**Revise a sheet you placed** — same sheet, new body, id unchanged:

```bash
node "$SKILL/scripts/desk.mjs" edit desk/specs/export-api.md --file output/export-api.md
```

**Hand over a paper as a note for the next session**, or a repo as a folder link:

```bash
node "$SKILL/scripts/desk.mjs" folder ~/Documents/Projects/MyApp
```

Then say in your closing message what appeared on the desk, with the paths — the human watches the
stacks fill up and should never be surprised by a sheet.

## The margin (Marginalia)

The human reviews your papers by writing **in the margin of the sheet**, not by describing where it is
wrong. A mark is one anchored sentence about one span of one paper, held in the desk's own margin —
never inside the file. When `state` or the summoning brief names marks on a sheet, that sheet carries
work owed on it **in either direction**: the human's sentences waiting to be worked, and the answers they
have already written to your doubts that you have not built on yet.

- **Read the margin before you touch the paper.** `desk.mjs marks` says what is owed. A mark is
  `objection` (change it), `query` (answer it), `keep` (that clause must survive), `attention` (look
  here), or your own kind, `doubt`. It lists the open ones **and every answer the human wrote that you
  have not acknowledged** — an answer is not history, and reading the paper without it is the failure
  mode to avoid.
- **An answered doubt is an instruction.** The summoning brief flags it (`N ANSWERED: on "…" the human
  wrote "…"`) and `desk.mjs marks --answers` quotes it. Where they answered, their answer replaces your
  guess: implement it, never re-mark that clause (the desk refuses the duplicate and hands you the answer
  anyway), and close the mark yourself — `resolve <id> --status worked --note "used your answer"` — which
  is how the desk learns it was read. An answer you never acknowledged is counted on the turn memo.
- **Close what you worked.** `resolve <id> --status …`. `declined` and `answered` are refused without a
  `--note`, because an objection waved away without a word is the silence marks exist to end. The turn
  memo counts the marks you left open, in the human's own words — measured from the margin file, not
  from what you said.
- **`keep` is a promise the desk checks for you.** After a rewrite it re-finds the clause and reports
  *kept*, *rewritten* or *gone*. If you cannot honour one, say so and leave the mark open.
- **The red pen is theirs; yours is the pencil.** The desk refuses `objection`/`query`/`keep`/`attention`
  from you. `doubt` is yours: a claim you assumed, guessed or could not check, anchored to the clause,
  ending with what would settle it. Use it only when the summoning asked ("mark your doubts") — five a
  sheet is the limit — and writing none is a legitimate answer. A doubt with no clause to point at is not
  a doubt; put it in the memo as an assumption. A doubt is a question left on the paper: expect some of
  yours to come back answered, and treat those as instructions from then on.
- **`orphaned` means it lost its place**, because the paper moved. Its words still stand: work it, or
  tell the human where the passage lives now. Never read it as cleared.
- **Nothing here summons.** A mark is a queue, not a bell. It waits to be read at the next summoning —
  never send a message or start a turn because a mark appeared.

## Where this stops

The helper deliberately has no shelf, clear, reorder or settings commands, and never calls
`/api/agent/*`:

- **Taking sheets away is the human's hand on the desk.** Shelving, clearing a stack, emptying the
  shelf "for good", throwing a memo away — the human does those, and the standing rule holds: do
  not modify or remove anything under `desk/` unless they explicitly asked. Asked for that, say
  which button presses it, or ask first.
- **`/api/agent/*` is the summon button.** Calling `stop`/`abort`/`clear-traces` on your own desk
  ends your own turn and wipes your memory of it; `summon`/`message` puts words in the human's
  mouth. Never call them for any desk.
- **The margin is the human's, and the red pen is not yours.** There is no delete for a mark — wiping
  one off is their hand on the desk, same as throwing a sheet away. `objection`, `query`, `keep` and
  `attention` are refused from the assistant by the desk itself; `doubt` is the pen you are given.
- **Never write into `desk/**` with `write`/`edit`/`bash` redirects**, and never hand-edit
  `.desk/manifest.json`. Those are the app's ledgers; going around them produces papers on disk
  the desk has never heard of.

`references/api.md` lists every route, the ones the helper wraps and the ones it withholds, with
bodies and limits — read it when you need a shape the table above does not cover.

## When a call fails

| Message | What it really means |
| --- | --- |
| `DeskWork is not answering at http://127.0.0.1:8787` | the app is closed. Tell the human; never hand-write into `desk/` |
| `the app has no desk called "…"` | you ran it from the wrong folder, or the desk was deleted — pass `--ws <id>` |
| `400: empty body` | a sheet with no text is a blank page; put real content in it |
| `400: not an absolute path` | `folder` wants a real path (`~/…` and relative paths are expanded for you) |
| `413` / `file too large` | the desk takes 24 MB per file — link the folder instead, or trim |
| `404: not found` | the sheet is gone (the human shelved it mid-turn). Re-read `items` before retrying |
| `400: a mark is a sentence …` | the margin takes sentences with meaning in them; `--body` cannot be blank |
| `400: a mark that is declined/answered owes a line` | pass `--note` saying why — that note is the whole point |
| `400: the pencil writes doubts …` | you reached for the red pen; `doubt` is the kind you may write |
| `409: five open doubts is the limit` | the margin stays a signal — settle the ones already there first (an answer the human has not been acknowledged on still holds its slot) |
| `409: the human already answered that clause` | not a failure — read the answer in the error, build on it, and `resolve` that mark instead of re-marking it |
| `400: settling a doubt costs one line` | the human's side of the desk: a settled doubt with no answer written is refused, so ask them what the answer was |
| `409: that sheet carries no open mark` | already closed or the id is wrong; `desk.mjs marks` shows what is live |
