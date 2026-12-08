# Where your data lives, and what leaves your Mac

Short version: everything stays on this Mac, in plain files you can open. The only thing that leaves is the
conversation with the model provider you chose.

## What is stored, and where

`~/Library/Application Support/deskwork/` (the app's data folder; `DESKWORK_DATA` overrides it):

| Path | What it holds |
| --- | --- |
| `workspaces/<desk>/desk/` | the sheets you placed: notes, specs, files, images, and **links** to folders |
| `workspaces/<desk>/findings/`, `output/` | the papers the assistant wrote |
| `workspaces/<desk>/.desk/` | the desk's own bookkeeping: item list, marks, memos, plan, activity trace, session id, per-desk settings, and — when the desk has a team — its subagent runs under `.desk/team/` |
| `workspaces/registry.json` | which desks exist |
| `workspaces/settings.json` | your global assistant defaults |
| `workspaces/prompt-library.json` | prompts you saved |
| `workspaces/teams/` | the library of subagent teams — opt-in per desk, nothing runs unless a desk switched it on |
| `workspaces/.server.lock` | the token the local API requires (mode `0600`) |
| `.setup.json` | whether the first-run sheet was completed |
| `server/pi-home/` | the assistant's own folder: credentials, its settings, its session transcripts |
| `logs/` | server log |
| `models/` | the dictation model, if you installed it |
| `vendor/pi/` | a repaired copy of the assistant, if you asked for one |

A **folder on the desk is a symlink**, not a copy. DeskWork never copies your repo into its own folder, and
deleting the sheet removes the link, never the folder.

## What leaves the Mac

- **Model requests.** Your prompt, the desk context the assistant reads, and its replies go to the provider
  behind the API key you pasted — OpenRouter, Anthropic, OpenAI, Google, Z.ai, MiniMax, Kimi or DeepSeek,
  whichever you chose. Their retention rules are theirs; DeskWork has no say and no intermediary.
- **`git` and `npm`, when you ask for them.** If the assistant runs a command in a linked repo (or you do),
  that command does whatever it would do in a terminal.
- **Web pages it reads**, if a turn fetches one.

Nothing else. There is no analytics, no crash reporting, no update check, no account, no sync, no
third-party SDK in the bundle. `npm audit --omit=dev` in CI keeps runtime dependencies at zero.

## How to delete things

| To remove | Do this |
| --- | --- |
| one sheet | ✕ on the sheet, then empty the shelf |
| one desk, with its papers and history | the desk menu → *burn the desk* (the linked folders on it are untouched) |
| the assistant's memory of a desk | *clear traces* on that desk |
| the assistant's credentials | delete `server/pi-home/auth.json`, or use the provider's dashboard to revoke the key |
| the dictation model | delete `models/` |
| everything | quit DeskWork and delete `~/Library/Application Support/deskwork` |

## Backups

It is a folder of files. Copy it, or let Time Machine do it. A desk is portable: `workspaces/<desk>/` can be
moved to another Mac's data folder and will open, links included (the link targets must exist there).