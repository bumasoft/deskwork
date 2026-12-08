# Quickstart — a desk in sixty seconds

DeskWork is a local server plus a page in your browser, and then a normal Mac app. This page gets you to the
first summoning the short way: no build, no DMG, no signing. When you want the real window — native folder
drops, notifications, dictation — [install the app](installing.md); it is the same program with a shell
around it.

## What you need

| | |
| --- | --- |
| **A Mac** | macOS 13 or newer. The built app is Apple silicon only; the browser path runs anywhere Node runs. |
| **Node 22.19+** | `node -v`. If it is older, install it from [nodejs.org](https://nodejs.org/) or with `brew install node`. |
| **One API key** | From OpenRouter, Anthropic, OpenAI, Google, Z.ai, MiniMax, Kimi or DeepSeek. OpenRouter is the shortest path: one key, most models. |
| **Disk** | About 30 MB for the server and the assistant; ~600 MB if you later build the app. |

You do **not** need an account, a subscription to DeskWork, a config file, a database, or a Developer ID.

## 1. Get the code

```bash
git clone https://github.com/bumasoft/deskwork.git
cd deskwork
npm install
npm run fetch:pi     # the assistant: MIT, pinned to a version, verified by SHA-512 (~7 MB)
npm start
```

`npm start` prints `DeskWork is open — http://127.0.0.1:8787` and opens the page. The address carries no
token; the page reads one from a `<meta>` tag the server injects, so a second tab is never a login form.

> [!NOTE]
> **A browser cannot link a dropped folder.** It cannot read a folder's real path, and copying a repository
> onto the desk is exactly what DeskWork refuses to do. Use the **🗂** button to link one. The desktop app
> links a dropped folder directly — that is the main reason to build it.

## 2. First run: one key

The setup sheet appears over an empty desk. It has four steps; only one of them requires you to know anything.

![The welcome step of the setup sheet, listing the providers and saying where the key goes.](assets/setup/1-welcome.webp)

1. **Welcome** — what DeskWork does with the key: it is saved on this Mac and sent only to the provider.
2. **Connect a model** — pick a provider, paste the key, then choose a model from the list the provider
   returns. The list is fetched live, so an offline Mac shows none.
3. **Connected** — the key is on disk. This says *connected*, not *validated*: validity is proved by the
   first summoning, and if the key is wrong the provider's own error is what you will see.
4. **Optional tools** — dictation and notifications are explained, and nothing is downloaded until you ask.

![The connect step: provider, key, and the live model list.](assets/setup/2-connect.webp)

![The connected step: the model is named, and the sheet says the key is saved on this Mac.](assets/setup/3-connected.webp)

![The ready step, naming the model and provider in plain words.](assets/setup/5-ready.webp)

Press **later** to dismiss the sheet any time. **Settings ▸ open the setup sheet** brings it back.

## 3. Arrange, then summon

The desk is empty and the assistant is *off duty*. Lay something out:

- **Drag a file or image** onto the desk — or use **📎 +** in the left rail.
- **Write a note** (**✏️ Note**) or a **spec** (**📐 Spec**). Both open a Markdown editor with a live preview;
  *Save to desk* files it in the stack it belongs to.
- **Link a folder** with **🗂**. It becomes a reference to the real folder, never a copy.
- **Dictate a voice note** with **🎙️ Voice note** — the first use of the microphone asks macOS for permission.

Then:

1. Optionally type a line in the note box at the bottom — *"read the spec and tell me what is underspecified"*.
   Nothing sends itself; Enter only adds a line.
2. Press **Summon the assistant** (or <kbd>⌘</kbd><kbd>↵</kbd>).
3. Watch the clipboard: its plan appears there, and the activity trace shows the tool calls. **step back**
   ends the turn; nothing is lost.
4. When it is done, the pill reads **done — read the memo**. Click the memo card on top of the pile.

The memo is the point. It says what the assistant did, what it assumed, which marks it left open, and what it
needs from you. The papers it wrote are under it in `findings/` and `output/` — files you can open, copy, and
re-read after the conversation is gone.

## 4. Make it an app

The browser tab is a real desk. The app adds the things a browser cannot do:

```bash
npm run app:dist     # packages DeskWork.app and a DMG in dist/
open dist/mac-arm64
cp -R dist/mac-arm64/DeskWork.app /Applications/
```

There is no notarization, so a build you make yourself opens without a Gatekeeper question. A build you send
to someone else will need one right-click. The whole story, including the signing line you will see and why it
is fine, is in **[Installing](installing.md)**.

## Where your stuff lives

Everything — the desks, the papers, the memos, the assistant's own memory, the key — is under
`~/Library/Application Support/deskwork` in plain files. Deleting that folder deletes the lot. Nothing is
uploaded anywhere except the model requests themselves. **[Your data](privacy.md)** has the full map.

## If it does not work

| Symptom | Where to look |
| --- | --- |
| `npm start` fails | [Troubleshooting](troubleshooting.md#nothing-happens-when-i-drag-files-in) — usually the port or Node's version. |
| The setup sheet accepts the key but nothing answers | The key is saved but invalid or out of credit; summon once and read the provider's error. |
| No models appear | The list comes from the provider. Check the network, then reopen the sheet. |
| "The assistant could not take a seat" | Settings ▸ Diagnostics ▸ **re-fetch the assistant**. The desk works without it; you just cannot summon. |

The full list — sixteen real symptom → cause → fix entries — is in **[Troubleshooting](troubleshooting.md)**.

## Next

- [The desk](using-deskwork.md) — every button, and what the assistant can actually do.
- [Marginalia](marginalia.md) — write in the margin of a paper and have it come back as work.
- [Keyboard](keyboard.md) — the five shortcuts worth learning.