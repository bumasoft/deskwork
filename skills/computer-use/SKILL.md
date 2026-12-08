---
name: computer-use
description: Drive a real native app on this machine — open it, read its window's accessibility tree, click a named element, type, drag, scroll, screenshot, verify what changed. Use whenever the human wants something done in a desktop app rather than in a file or a browser ("open the Downloads folder", "turn on Dark Mode in System Settings", "screenshot the iPhone Simulator", "click Save in that dialog", "check the app's menu looks right"), and whenever a task can only be finished by touching the GUI. Not for websites — that is the dev-browser skill.
---

# The desktop at this desk

`cua-driver` is Cua Driver's CLI: it drives **one chosen window** — by accessibility element, not by
moving the mouse — so the human keeps their own cursor and focus while you work. It is a separate
program on this machine, not part of DeskWork, and it is the only thing here that may touch their
desktop. Every command is one-shot and prints JSON:

```bash
cua-driver call list_windows '{"pid": 4242}'
cua-driver click '{"pid":4242,"window_id":10725,"element_token":"…"}'   # `call` is optional
```

## First, is this allowed, and is it here?

```bash
node "<this skill's folder>/scripts/toolchain.mjs" check cua-driver
```

Exit 0 means allowed, installed, daemon answering, permissions granted. If it is not ready, ask the
app to make it ready — **never fetch the installer yourself**:

```bash
node "<this skill's folder>/scripts/toolchain.mjs" ensure cua-driver
```

That is the one installer whose job the human can watch: the same progress shows in their Settings
panel and every command lands in the server terminal.

If it says **Computer Use is switched off**, that is the whole answer. It is the human's switch —
Settings ▸ Computer Use — and DeskWork also refuses the driver's CLI while it is off. Tell them in one
line and stop. Do not look for another way to move a cursor or type into an app: `osascript`,
` System Events`, AppleScript, `xdotool`, a Python `Quartz` script, a "temporary" build you write
yourself — all of those are the same act done sideways, and the switch exists to be respected.

## The live reference beats this file

The tool names, arguments and coordinate rules change between releases. What is installed answers
for itself, and it is authoritative:

```bash
cua-driver list-tools                 # every tool this version has, one line each
cua-driver describe click             # full description + JSON input schema for one tool
cua-driver doctor                     # install layout and platform probes
cua-driver skills path                # the vendor's own skill pack, if the human installed it
```

`describe` before using a tool you have not used in this session. If `skills path` prints a folder,
read its `SKILL.md` (and `MACOS.md` / `LINUX.md` / `WINDOWS.md`, `BROWSER.md`) — it is a deeper
reference than anything here, for the version on this machine.

## The loop — snapshot before, verify after, every time

Element handles are **per snapshot and per window**: the driver replaces its element cache on every
`get_window_state`, so a token from your last call is dead, and an index from window A never resolves
against window B of the same pid.

```bash
cua-driver call launch_app '{"bundle_id":"com.apple.finder","urls":["~/Downloads"],"session":"desk-1"}'
#   → { pid, windows:[{window_id,title,…}] }  — no foreground, no stolen focus; read the window_id here
cua-driver call get_window_state '{"pid":4242,"window_id":10725,"session":"desk-1","screenshot_out_file":"findings/finder.png"}'
#   → the accessibility tree AND a screenshot; every actionable element is an element_token + element_index
cua-driver call click '{"pid":4242,"window_id":10725,"element_token":"…","session":"desk-1"}'
cua-driver call verify_state '{"pid":4242,"window_id":10725,"session":"desk-1","expect":[
  {"element":{"selector":{"role":"AXButton","label_contains":"New Folder"},"exists":true}}]}'
cua-driver call end_session '{"session":"desk-1"}'
```

- **Prefer `element_token` over `x,y`.** The AX path works on hidden/backgrounded windows, is the only
  path the driver can verify, and tells you what you are clicking. Pixels are for canvas, video,
  WebGL and custom-drawn surfaces — and for when the tree demonstrably lies.
- **`get_window_state` returns both** the tree and the screenshot. Cross-check them: the tree knows
  *what is clickable*, the screenshot knows *which one*. `degraded: true` means the tree came back
  empty (Chromium/Electron/canvas) — act by pixels off the screenshot you already have.
- **Verify.** `verify_state` returns `satisfied` / `unsatisfied` / `unknown`, and `unknown` is never
  success. For a postcondition it cannot express, take a fresh snapshot and judge it yourself. An
  action's own `effect` describes the *actuator*: `confirmed`, `partial`, `unverifiable`,
  `suspected_noop`, `refused` — none of them says the task is done.
- **Escalate only on a real signal**, in this order: AX element → pixel off the current screenshot →
  `delivery_mode:"foreground"`. The last one takes the human's focus, so it needs their explicit OK:
  ask, do not assume.
- **Typing**: `type_text` with an `element_token`; on Electron/Catalyst the AX layer can echo the
  write without rendering it (`effect:"unverifiable"` + `escalation.target:"pixel"`) — then use the
  pixel form `type_text({pid, window_id, x, y, text})`, which focuses and types in one call.
- A named `session` passed on every call gives you one cursor and one lifecycle to clean up with
  (`end_session`). It is not sticky: omit it and that call is someone else's session.

## A screenshot nobody can open is a screenshot that was not taken

Your working directory *is* the desk, and DeskWork only registers papers under `findings/` and
`output/`. So always send the image there — never let it come back as base64 in your own context:

```bash
cua-driver call get_window_state '{"pid":4242,"window_id":10725,"screenshot_out_file":"findings/finder.png"}'
```

Then cite the copy in the paper (`![Downloads open](finder.png)`) and name the images in your closing
message. A whole tree dumped into your context is the other way to lose a turn: Finder's is ~190 KB.
Shrink it at the source — `"query":"sidebar"` projects `tree_markdown` and the element list down to
matching rows plus their ancestors (indices unchanged, everything still actionable), and
`"include_screenshot":false` skips the image when you only need to re-index before an element action.
`| jq -r '.structuredContent.elements' | grep -i sidebar` is the fallback for a tree you already took.

## What needs the human's say-so

You are working **beside** them, on their machine, in the apps they use for real things.

- **Only the windows the task is about.** Their editor has unsaved work; their mail is theirs. If the
  task needs a window you were not pointed at, say which and ask.
- **Anything that leaves the machine or cannot be undone**: sending, posting, buying, submitting,
  deleting, emptying, closing a document, `kill_app`, turning a setting on that they did not ask for.
  Read-only looking needs no permission; a consequence does — for *that specific* step, not inferred
  from the original request.
- **Never launch apps on a hunch.** If the request clearly implies the app, go; otherwise ask first.
- **Their clipboard, their passwords, their private windows.** `clipboard_read` returns
  privacy-sensitive text and the driver can see what is on screen: do not go reading for things you
  were not asked for.
- **Not the DeskWork window.** Their desk UI is the desk, and the desk has an API — use the
  deskwork-desk skill, not clicks.
- Tell them what you opened and what you changed, including where you left an app. They are the one
  who has to live with the desktop afterwards.
- Telemetry: the driver sends content-free product telemetry by default. Mention it if they ask what
  it does; `cua-driver telemetry disable` is theirs to run, not yours to decide.

## Traps that cost a turn

- **Exit code 0 can be a refusal.** `cua-driver call …` prints *"daemon is not running on …"* and
  still exits 0. Read the text, not the status.
- `No cached AX state for pid X window_id W` → you skipped `get_window_state` this turn, or clicked a
  different `window_id` than the one you snapshotted.
- `stale_element_token` / `snapshot_id_required` → re-snapshot; a new snapshot kills the old tokens.
- `window_id W belongs to pid P, not …` → `list_windows '{"pid":P}'` for *that* pid's own windows.
- `ambiguous_window_target` → several eligible windows; pick one `window_id` explicitly.
- Clicks that "succeed" and change nothing → `effect:"suspected_noop"`, or the tree disagreed with the
  pixels: look at the screenshot you already have, then act by pixels, then verify. Reporting success
  on a silently-dropped action is the classic failure; if it will not land, say what you tried and
  what you saw.
- Minimized windows: AX actions still fire, but keystrokes are silently dropped and pixel clicks have
  no on-screen bounds. Use `set_value`, or ask them to un-minimize.
- Screenshot pixels ≠ points: coords are the pixels of the PNG `get_window_state` returned (capped at
  1568 px long side by default — the same resolution you are looking at, so no scaling math).
- `launch_app` is idempotent, so two runs that launch the same app get the *same* instance and
  clobber each other.

| Message | What it really means |
| --- | --- |
| `command not found: cua-driver` | the driver is not on this machine — `ensure cua-driver`, never your own installer |
| `Computer Use is switched off…` | the human's Settings switch is off. One line to them; stop |
| `daemon is not running on …` | installed but not started — `ensure cua-driver` asks the app to start it |
| macOS says accessibility/screen-recording is not granted | the grant belongs to **Cua Driver** (`com.trycua.driver`), not to a terminal: the Settings row has the grant button, and only the human can click the dialogs |
| `DeskWork is not answering at http://…` | the app is closed, so nothing can be installed or started. Tell the human |

`node "<this skill's folder>/scripts/toolchain.mjs" status` names every toolchain DeskWork manages and
what each is waiting for.
