# The desk — everything you can do with it

DeskWork has one surface: the desk. Your material lies in stacks on the left, the assistant's work lands on
the right, and every action is a gesture on paper — dropping, picking up, writing in the margin, putting
something away. This page is the tour of that surface, in the order you are likely to meet it.

If you have not run it yet, [the quickstart](getting-started.md) is sixty seconds long.

## The window, at a glance

```
┌ top bar ─ desk switcher · desk folder · assistant status · tidy · shelf · archive · out-tray · trace · chat · ⚙ · ☾ ┐
│                                                                                                                     │
│  + Spec  Note  Voice          ┌──────────────────────────────────────────────┐        ┌─────────────────────────┐  │
│  ────────────────             │  folders · specs · notes · files · images    │        │  the assistant's papers  │  │
│  your stacks of sheets        │  the sheets you placed on the desk           │        │  memo, then its work     │  │
│                               └──────────────────────────────────────────────┘        └─────────────────────────┘  │
│                                                    the clipboard                                                     │
│                                                                                                                     │
│  note box (optional instruction) · 🎙 · ☆ · 🔥 · mark your doubts · check assumptions · step back · Summon           │
└─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

The **pill** in the top bar is the assistant's state: *not at the desk*, *working*, or *done — read the memo*.
The lamps are honest; there is no spinner pretending to be work.

## Putting things on the desk

| Gesture | What it makes | What it is for |
| --- | --- | --- |
| Drag anything onto the desk | file or image | A file you want read, a screenshot of the bug, a CSV to analyse. |
| **📎 + → Folder** (or drop a folder in the app) | a **link** to a folder | The repo you are actually working in. Never copied; deleting the sheet removes the link only. |
| **📐 Spec** | a Markdown sheet | What you want built, with a live preview and a title. Saved under `desk/specs/`. |
| **✏️ Note** | a Markdown sheet | A thought, a constraint, a half-formed question. Saved under `desk/notes/`. |
| **🎙️ Voice note** | a transcript sheet | Speak; fix the transcript before saving. Files under `desk/notes/` like any other note. |

Every sheet lands in the stack for its kind. Pick one up to read it in the viewer: `←` and `→` walk the pile
you lifted it out of, **margin** folds the marks away, **edit** changes a spec or note in place, **open** hands
a file to its default app, and **take off the desk** (or <kbd>Delete</kbd>) sends it to the shelf.

> [!NOTE]
> A spec is a sheet like any other. The assistant reads it, quotes it in the margin, and treats it as the
> brief — but it never edits your sheets. It writes only into `findings/` and `output/`.

## The note box, and the two opt-ins

The box above **Summon the assistant** is one free line of instruction for this turn: *"the export must stay
backwards compatible"*, *"ask before you touch the migration"*, *"here is where I got stuck"*. Enter makes a
new line; nothing is sent until you press the button (or <kbd>⌘</kbd><kbd>↵</kbd>).

Two checkboxes sit beside it, and they are not actions — they are terms of this summoning:

- **mark your doubts** — ask the assistant to pencil a mark in the margin beside every claim in its papers
  that it assumed, guessed or could not check. [Marginalia](marginalia.md) explains what you can do with
  those marks. It starts from what the desk's Settings say.
- **check assumptions** — before it starts building, the assistant puts the assumptions it is about to
  depend on in front of you, and waits for your verdict on each. Your notes become instructions. It asks
  again if new assumptions turn up mid-turn.

Both are per-turn overrides. The defaults live in **Settings** (global, or per desk).

**☆** keeps what you typed in the prompt library; **📚** opens it, searchable, one click from either the note
box or the side chat. **🎙** dictates into the box. **🔥** fires the assistant — see [putting it away](#putting-a-session-away).

## Summoning

Press **Summon the assistant**. What happens, in order:

1. The assistant reads the desk — the sheets, their content, the margin, its own papers, its plan.
2. Its plan is pinned to **the clipboard** on the right, with one line of status. You can watch it change.
3. The **activity trace** (the *Trace* button) shows every tool call, every thinking block, every message.
   The chips filter to *words*, *tools* or *thinking*; **✂️ prune tool calls** slims the context it carries
   without erasing the conversation.
4. It writes papers into `findings/` and `output/`, and may ask you a question (**a question card** appears
   above the box) or open an assumption review.
5. It finishes with a **memo**, and the pill says *done — read the memo*.

**step back** ends the turn early. Nothing is unsaved, nothing is broken: the assistant stops where it is and
leaves the memo it has.

What the assistant can do, plainly: read every sheet on the desk and the files in linked folders, run shell
commands on this Mac, read and write files, search, use the desk's own API — which is how it places a paper
it wrote — and, on a desk whose Team switch is on, [employ a team](#teams-subagents-the-assistant-employs)
of subagents. It cannot edit your sheets, cannot delete anything of yours, and cannot read another desk.
It writes into `findings/` and `output/` because that is where its papers live, and the desk's own tools refuse
the rest. [Architecture](architecture.md) has the mechanism; [Security](../SECURITY.md) has the threat model.

## The memo

A finished turn leaves one memo on top of the pile. It is a paper, not a toast, and it holds:

| | |
| --- | --- |
| **headline** | the outcome in one line — the same line you see on the pill |
| **what it did** | the short version, with the papers it wrote |
| **assumptions** | what it decided you meant, named so you can disagree |
| **open items** | the marks still owed, the things it could not settle |
| **questions** | anything it needs from you |

Opening a memo marks it read. Unread memos, unanswered marks and answers the assistant has not acknowledged
are collected in **the out-tray** — across every desk, oldest first, because what has waited longest is what
you most nearly missed.

## Papers, piles, and linked folders

The assistant's work is grouped by turn: the memo is the cover, the papers it produced are under it. There is
no separate "files" browser; the pile *is* the history, and every paper is a real file in the desk folder.

For a linked folder that is a git repository, the viewer gains three things:

- **Δ diff** — what changed since the last commit, read from `git`, with whitespace-insensitive and wrap
  toggles, and a copy button for the file's patch.
- **stage / commit** — stage all or unstage all, write a message, commit locally (<kbd>⌘</kbd><kbd>↵</kbd>).
- **push** — asks once more, out loud, and names the branch it means before anything leaves the Mac.

**`>_ terminal`** opens a terminal at the folder. **📂 desk folder** opens the desk's own folder in Finder.

> [!WARNING]
> The assistant works in your linked folder with the same hands you have: if you ask it to edit code, it
> edits code. There is no sandbox between it and a shell. Point it at a repository you would point a
> colleague at, and read the diff before you commit — the Δ button exists for exactly that.

## Putting a session away

Four gestures, each progressively more final:

| Gesture | What it does | Reversible? |
| --- | --- | --- |
| **tidy** | Lets you tap sheets to take them off the desk, or *clear the whole desk* (which also clears the assistant's memory of it). | Yes — the sheets go to the shelf. |
| **shelf** | Where taken sheets wait. *put it all back* restores them; *empty the shelf for good* destroys the files. | Until you empty it. |
| **archive** | Packs the whole session — sheets, papers, memos, the assistant's memory — into one file in the desk's archive folder, then clears the desk. Folder references stay. | Yes — returning to a session puts the desk back exactly as it was packed. |
| **🔥 fire** | Destroys the assistant's papers, its turn memos, the shelf and its memory of this desk. Your own sheets stay. It always asks first. | **No.** |

A fifth gesture lives in the desk switcher: **burn the desk** deletes the desk folder and everything in it.
The linked folders it pointed at are untouched. It asks first, and it is the only action that removes a desk
from the list.

## Several desks

The chip in the top bar is the desk switcher: **＋ new desk**, **rename this desk**, **burn the desk**, and a
list of every desk. Switching is a sweep — this desk's papers go off one side, the next desk's come on from
the other. <kbd>Alt</kbd><kbd>←</kbd> and <kbd>Alt</kbd><kbd>→</kbd> do the same thing without the menu.

A desk is a folder. It has its own sheets, its own assistant memory, its own marks and memos, and it can pick
its own model. Use one per project, or one per mood; the assistant never reads across desks.

## The side chat

**💬 chat** opens a separate conversation that is not the desk assistant: it seats nobody, leaves nothing on
the desk, and keeps its own history. It is for the question that does not deserve a summoning — *"what is the
difference between these two flags"*, *"go and look at how that function is used elsewhere"*. Enter sends,
<kbd>⇧</kbd><kbd>Enter</kbd> makes a line. **collapse** folds it away without losing a word; **clear** erases
the log and makes it forget the conversation.

## Teams — subagents the assistant employs

A desk can put a **team** of subagents at the assistant's disposal. The assistant stays the manager: it
interviews you to define the team, then employs its roles as background workers — each a fresh, independent
conversation that works a task in a folder you both can see, reports back, and gets out of the way.

Teams are **opt-in per desk**, and the switch is honest: a desk that never turned them on seats its
assistant with no team tools and no mention of teams at all.

**Defining a team.** Two ways, same library:

- **By conversation** — flip the desk's Team switch on (Settings ▸ This desk), summon the assistant and say
  *I want a team*. It interviews you role by role — name, responsibilities, what the role should never do,
  model preference — then saves the team and places it at this desk. The switch can be on with an empty
  library; that is the point.
- **By hand** — **Settings ▸ Teams** is the library every desk draws from. **new team** opens the editor:
  name, id, description, and each role's responsibilities and prompt, with an optional model and reasoning
  effort override (leave them empty and the role inherits the desk's).

**Employing the team.** The assistant spawns a role for a task when it judges the work is worth handing
off — and it tells you when it does. A subagent:

- works in the background, in the folder the assistant chose (the desk, a scratch folder, or a named one);
- cannot talk to you — if it is blocked, it ends its turn with the question and the assistant relays it;
- **wakes the assistant on its own** when it finishes or fails, with a report — nobody polls;
- costs real tokens: a spawn is a full conversation, and handing an idle worker a follow-up starts a turn.

**On a repo, the work happens either on the current branch or in an isolated worktree** — the
assistant decides per spawn and tells you which. Small changes that should land on the branch you are
on are worked directly; parallel or risky work on the same repo gets its own **git worktree**: a
dedicated branch (`deskwork/<runId>`) cut from the repo's current HEAD, which the subagent creates
itself and works in alone. Uncommitted changes in your checkout are not part of it, and it never
touches your branch. Its report names the branch and the folder where its changes are, and the
worktree stays put until you decide: merge it, or delete it (the assistant can walk you through
either, or you can do it in a terminal). **🔥 fire** on the desk removes the desk's worktrees along
with its run folders; nothing else cleans them up behind your back.

**Watching it.** While a subagent runs, a sticky banner sits at the top of the desk — *the team at work —
N subagents* — with a chip per running worker (role and task — and the branch, for a worktree run) and a **stop** button on each. A chip opens
that worker's trace; **traces →** opens the trace drawer, where the team strip lists every run — who is
working, who finished, what they last said. Clicking a run opens its trace, painted like the main trace and
streaming live while it works. The banner and the strip hide when the desk goes quiet.

**The limits, plainly:** up to five subagents at once per desk (`DESKWORK_TEAM_MAX`), a worker idle for 30
minutes steps away, a server restart marks running workers *interrupted* (they do not survive it), and
**🔥 fire** or **clear traces** stand the desk's workers down. Turning the team switch off also stands them
down — it asks first.

## Settings

**⚙** opens one sheet with four groups:

- **Global** — the default every desk sits down with: model, reasoning effort, *mark your doubts*, *check the
  assumptions*.
- **This desk** — the same four, each able to say *same as global*, or take its own value. A desk that picks
  its own model keeps it. The **Team** switch lives here too — it is desk-only by design: there is no global
  default to inherit, and a desk that never turned it on is never told about teams.
- **This browser** — notifications. **Knock now** tests the permission. *Hide the words* keeps the desk's
  content out of a lock-screen notification. Notifications are a browser permission and only arrive while
  DeskWork is open somewhere.
- **Computer Use** — machine-wide, off by default. When on, the assistant may drive a chosen window in the
  background: open apps, click, type, take a screenshot. It does not take your cursor or your focus. The two
  macOS grants behind it (Accessibility and Screen Recording) are yours to give to **Cua Driver** in System
  Settings, and the guard refuses a call while the switch is off.
- **Toolchains on this machine** — separate programs DeskWork can use but does not ship: whisper.cpp for
  dictation, dev-browser, Cua Driver for Computer Use. Nothing installs until you ask, except a toolchain
  whose own switch is on.
- **Teams** — the library of subagent teams every desk can draw from: list, **new team**, edit, delete.
  Deleting a team turns off every desk that had it — a desk never points at a ghost.
- **Diagnostics** — versions, what is installed, **copy diagnostics** (redacted: no papers, no keys, no
  paths), **re-fetch the assistant**, and **open the setup sheet**.

## Dictation

Dictation is optional and local. **🎙️ Voice note** opens the recorder. The browser's own engine works out of
the box; **install whisper** downloads and builds whisper.cpp (~150 MB) once, on this Mac, and **dictate with
it** switches to the local model — no audio leaves the machine either way. macOS asks for the microphone once
per build. A rebuild with an ad-hoc signature may ask again; that is the price of not notarizing.

The transcript is editable before you save it. **copy log** exists for the day the engine misbehaves and you
want to send the evidence to someone.

## Notifications and the out-tray

DeskWork can knock when a desk needs an answer or a memo is waiting, but only if you let it: the first
summoning asks once through a small primer, then the browser's permission is the browser's. A pinned tab or
an installed DeskWork app keeps listening; a discarded tab hears nothing until you return.

The **out-tray** does not knock — it waits. It lists, across every desk, the marks you made, the answers the
assistant is holding, and the memos you have not read. Clearing a mark is the only way to settle it, which is
the right way round: seeing it is not the same as having dealt with it.

## Where it all lives

Every sheet, paper, memo, mark and setting is a plain file under `~/Library/Application Support/deskwork`.
There is no database and no sync. **[Your data](privacy.md)** maps every path and says exactly what leaves the
Mac — which is the model request, and nothing else.

## Next

- [Marginalia](marginalia.md) — the margin, and the two pens.
- [Keyboard](keyboard.md) — the five shortcuts worth learning.
- [Troubleshooting](troubleshooting.md) — when a gesture does nothing.