# Troubleshooting — symptom, cause, fix

Start with **Settings ▸ Diagnostics**: it says which version of the app and of the assistant is running, and
what else is installed. *copy diagnostics* puts the redacted report on your clipboard.

## macOS says it cannot check the app for malicious software

**Cause:** the app is quarantined — you downloaded it or it came from someone else — and nobody notarized it,
because DeskWork is not distributed as a notarized build. See [installing.md](installing.md).
**Fix:** right-click the app ▸ **Open** ▸ **Open** the first time, or
`xattr -dr com.apple.quarantine /Applications/DeskWork.app`. An app you built on your own Mac is not
quarantined and does not show this.

## `codesign --verify` or `spctl` complains about my build

**Cause:** nothing is wrong. A build with no Developer ID is ad-hoc signed, and those two tools judge whether
a build is *distributable*, not whether it runs.
**Fix:** none needed — it runs. `codesign --force --deep --sign - dist/mac-arm64/DeskWork.app` makes the
verify pass and, more usefully, gives the app its real identifier so Privacy & Security lists it as DeskWork
rather than Electron.

## `npm run app:start` says "Electron failed to install correctly"

Newer npm versions do not run a dependency's install script until you approve it, so `npm install` can leave
`node_modules/electron` without its binary. The DMG build is unaffected (`npm run app:dist` fetches Electron
itself), but the dev run needs it:

```bash
npm install-scripts approve electron   # or: node node_modules/electron/install.js
```

If the file `node_modules/electron/path.txt` is missing, this is what happened.

## The microphone asks for permission again after every rebuild

**Cause:** the grant is tied to the build's signature, and an ad-hoc build gets a new one every time.
**Fix:** allow it once per build. It is the price of not notarizing; nothing about your data or the model
changes.

## "The assistant could not take a seat"

**Cause:** the assistant is missing, broken, or the wrong version for this build.
**Fix:** Settings ▸ Diagnostics ▸ **re-fetch the assistant**. That writes a fresh copy into your data folder and
never touches the signed app. If it still fails, the log will name the reason; the app runs fine without an
assistant (you just cannot summon).

## The assistant says it cannot see a picture

**Cause:** the runtime's image decoder (`@silvia-odwyer/photon-node`) is missing from its folder, so pi
drops every image before the model sees it and puts `[Image omitted: could not be resized below the inline
image size limit.]` in the transcript instead. A copy of pi fetched by an older build never had it.
**Fix:**

```bash
npm run fetch:pi -- --deps-only       # in a checkout
```

In the app, Settings ▸ Diagnostics ▸ **re-fetch the assistant** fetches a complete one. `npm run fetch:pi
-- --check` says whether the decoder is in place. Nothing needs restarting: the next picture is read by a
fresh worker that sees the decoder where it now is.

## Setup accepted my key but nothing answers

**Cause:** the key is saved but invalid, out of credit, or the provider is unreachable. Setup says
*connected*, not *validated* — validity is proved by the first summon.
**Fix:** check the key at the provider's dashboard, then summon once. The activity trace shows the provider's
own error message; that is the one to act on.

## No models appear after I picked a provider

**Cause:** the model list is fetched from the provider; an offline Mac or a blocked domain shows none.
**Fix:** reconnect the network, then reopen the sheet (Settings ▸ *open the setup sheet*). Providers whose
catalog is huge (OpenRouter, 400+) take a few seconds.

## The microphone never records (dictation)

**Cause:** macOS never granted microphone access — the system prompt is skipped if the app's entitlements do
not ask for it, which was a real bug once.
**Fix:** System Settings ▸ Privacy & Security ▸ Microphone ▸ enable DeskWork, then quit and reopen. If the app
does not appear there at all, you are running a build without the audio-input entitlement.

## Dictation stays on "a one-time download"

**Cause:** the ~150 MB whisper model downloads on demand and the request failed (proxy, offline, disk).
**Fix:** Settings ▸ Dictation ▸ retry, and watch `logs/`. The app is fully usable without it; voice notes are
optional.

## A dropped folder only warns and points at 🗂

**Cause:** you are in a browser tab, not the desktop app. A browser cannot read a dropped folder's real path,
so copying it would be the only option — and copying a repo is exactly what DeskWork refuses to do.
**Fix:** use the 🗂 button to link the folder, or open the real app (`npm run app:start` when building from
source), where a drop links it directly.

## Nothing happens when I drag files in

**Cause:** the drop landed outside the desk surface, or the file type is not one the desk accepts for its stack.
**Fix:** drop onto the desk area itself. If the file is huge (over 24 MB) it is refused with a message; put it
in a folder and link the folder instead.

## A sheet is stale or the desk will not refresh

**Cause:** the event stream dropped (server restarted, sleep/wake).
**Fix:** the page reconnects on its own and re-reads the desk; if it does not, reload the window (⌘R). A `401`
in the log means the token rotated — reload is the answer, not a new key.

## "This desk could not be loaded"

**Cause:** the server answered with an error for that desk (moved data folder, a workspace deleted by hand).
**Fix:** use the Retry the toast offers; if it persists, check `workspaces/registry.json` still lists the desk
and that its folder exists.

## The assistant edited a file in my repo

**Cause:** it may write inside folders you linked — that is the point of linking — and it shows every command
it runs in the activity trace.
**Fix:** use git to see and revert (`git status`, `git diff`). To prevent it entirely, put files on the desk
instead of linking a folder: the desk's own subfolders are read-only to the assistant. If a *subagent* is
the one editing, you can have it work in an isolated git worktree instead — a dedicated branch it creates
itself per task, whose report names where the changes are
([The desk ▸ Teams](using-deskwork.md#teams-subagents-the-assistant-employs)).

## There is no DMG in Releases to download

**Cause:** by design. A notarized download costs $99/year and this project does not pay it.
**Fix:** [installing.md](installing.md) — ten minutes, one Terminal session, and you have the app. Or the
sixty-second browser try at the top of the README.

## Where is my data? How do I delete it?

[docs/privacy.md](privacy.md) has the map and the deletion table. The short answer:
`~/Library/Application Support/deskwork`, and deleting it removes everything.

## Still stuck

[SUPPORT.md](../SUPPORT.md) — include the diagnostics report and what you expected to happen.