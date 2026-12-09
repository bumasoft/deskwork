# Changelog

DeskWork is versioned by `package.json`, and this file must carry a matching `## x.y.z` section before
a release can be built (`npm run build:check` enforces it).

## 0.1.0

First public release.

### The desk

- Sheets for specs, notes, files, images and folder references; a folder on the desk is a link to the
  real folder, never a copy.
- Drag and drop onto the desk files a copy; dropping a folder links it.
- Papers: the assistant's work lands in `findings/`, deliverables in `output/`, both as sheets.
- Shelf, archive and restore; margin marks for review; memos for turns that need a human answer.
- Desk switching, a persistent tray, and per-desk assistant state.

### The assistant

- pi is bundled (pinned, MIT) and runs on the app's own Node — no Node, Homebrew or `pi` install needed.
- First-run setup: connect a model provider with an API key, choose a model, optionally install
  dictation, and start.
- A version gate and a one-click re-fetch if the bundled runtime is missing or incompatible.

### The team

- Opt-in, per desk: a desk that never turned the switch on seats its assistant with no team tools and no
  mention of teams at all.
- The assistant stays the manager: it interviews you to define a team — or you edit one by hand in
  Settings ▸ Teams — then employs its roles as background subagents that report back on their own.
- On a repo, a subagent can work in an isolated git worktree instead of on the current branch — a
  dedicated branch cut from HEAD that the subagent creates itself — and its report names where the
  changes are. Merging or deleting the worktree stays the human's call; firing the desk cleans them up.
- A sticky banner on the desk shows the team at work — who is running, what they are doing, and a stop
  lever — and the trace drawer streams each subagent's trace live, painted like the main trace.
- Up to five subagents per desk, a 30-minute idle kill, and fire or clear-traces stand them down. Nothing
  leaves the Mac.

### Privacy and security

- Everything local: the API listens on loopback only and requires a per-boot token; the page runs under
  a strict CSP; nothing is sent anywhere except the model provider you connect.
- No telemetry.
- Optional toolchains (whisper.cpp, dev-browser, Computer Use) install only when asked; dictation does
  not download itself at launch.
- Diagnostics are redacted: versions and states, never papers, paths or keys.

### Documentation

- A generated documentation site at <https://bumasoft.github.io/deskwork/>: quickstart, install guide, the
  desk, marginalia, keyboard, privacy, architecture, data model, HTTP API, probes, troubleshooting and the
  project pages — plus client-side search, light and dark themes, and no third-party assets.
- New user guides in `docs/`: `getting-started.md`, `using-deskwork.md`, `marginalia.md`, `keyboard.md`.

### Platform

- macOS 13 or later, Apple silicon. Built and installed by you — [docs/installing.md](docs/installing.md).
  There is no notarized download: that would cost $99/year and the project does not pay it.

[Earlier private history is not part of this repository.]