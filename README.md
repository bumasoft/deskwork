# DeskWork

[![ci](https://github.com/bumasoft/deskwork/actions/workflows/ci.yml/badge.svg)](https://github.com/bumasoft/deskwork/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![platform: macOS 13+ · Apple silicon](https://img.shields.io/badge/macOS-13%2B%20%C2%B7%20Apple%20silicon-black.svg)]()
[![docs: bumasoft.github.io/deskwork](https://img.shields.io/badge/docs-bumasoft.github.io%2Fdeskwork-1d6a5f.svg)](https://bumasoft.github.io/deskwork/)

**Full documentation, with screenshots and the whole install story: <https://bumasoft.github.io/deskwork/>**

**A desk for one person and an assistant.** You put a spec, a note, a screenshot or a folder on the desk,
you summon the assistant, and it works at that desk — reading what you laid out, writing papers you can
re-read, and leaving a memo on your way out.

Nothing is sent to us, because there is no us: DeskWork runs entirely on your Mac, and the assistant talks
to the model provider whose key you paste in.

![The desk: a note, a spec, a csv and a linked folder on the left; the assistant's memo and the papers
it wrote on the right. A synthetic desk, of course.](docs/assets/desk.jpg)

> **There is no download to click.** DeskWork is free and open, and making it a double-click install means
> paying Apple $99 a year to notarize the build. This project does not do that. Instead it ships the recipe:
> **[docs/installing.md](docs/installing.md)** walks you through it in about ten minutes, one Terminal
> session, and the result is a normal app in your Applications folder.

## Try it in sixty seconds

No build, no DMG, no signing — a local server and your browser:

```bash
git clone https://github.com/bumasoft/deskwork.git
cd deskwork
npm install
npm run fetch:pi     # the assistant, MIT, pinned and hash-verified
npm start            # opens http://127.0.0.1:8787
```

The first-run sheet asks for one thing: **an API key** from OpenRouter, Anthropic, OpenAI, Google, Z.ai,
MiniMax, Kimi or DeepSeek. OpenRouter is the shortest path — one key, most models. It is saved in this Mac's
own folder and never leaves it.

In a browser tab you cannot drop a folder to link it (use the 🗂 button). For the real desktop window —
native drops, notifications, dictation — build the app: **[docs/installing.md](docs/installing.md)**.

## Using it

- Drag files, images, notes, specs — or **folders** — onto the desk. A folder is *linked*, never copied:
  you can point DeskWork at the repo you are actually working in.
- Press **summon** (or ⌘↵). The assistant reads the desk, works, and writes into `findings/` and `output/`.
  [The desk](docs/using-deskwork.md) is the full guide.
- It can write into the margin of your papers, and you can write in its: a mark is one sentence about one
  span, and it comes back as work.
- Come back later and read the **memo** at the top of the pile: what it did, what it assumed, what it left
  open.
- **Needs:** macOS 13 or newer on Apple silicon, Node 22.19+ to build, one API key, ~600 MB of disk while
  building. Dictation is a one-time ~150 MB local download, off until you ask for it.

## Your data

Everything lives under `~/Library/Application Support/deskwork` in plain files you can open: the desk, the
papers, the memo history, the assistant's own folder. Nothing is uploaded anywhere except the model
requests themselves, which go from your Mac to the provider you chose with the key you pasted. There is no
telemetry, no account, no sync.

Delete the folder and it is gone. See [docs/privacy.md](docs/privacy.md) for the full map.

## Development

```bash
npm test             # Chrome-free suites; what CI runs
npm run test:ui      # the browser probes, in a real headless Chrome
npm run lint         # a bug light, not a style police
npm run check        # syntax + build config + version/CHANGELOG agreement
npm run app:dist     # packages the desktop app (see installing.md about signing)
npm run publish      # the only way to publish to the public repo (see CONTRIBUTING.md)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/probes.md](docs/probes.md).

## Documentation

| | |
| --- | --- |
| **[the documentation site](https://bumasoft.github.io/deskwork/)** | all of it, rendered and searchable — generated from the files below |
| [docs/getting-started.md](docs/getting-started.md) | sixty seconds to a first summoning |
| [docs/installing.md](docs/installing.md) | run it, build it, sign it yourself — the whole install story |
| [docs/using-deskwork.md](docs/using-deskwork.md) | every button on the desk, and what the assistant can do |
| [docs/marginalia.md](docs/marginalia.md) | marks, doubts, answers — writing in the margin |
| [docs/keyboard.md](docs/keyboard.md) | the shortcuts worth learning |
| [docs/architecture.md](docs/architecture.md) | how the app, the server and the assistant fit together |
| [docs/data-model.md](docs/data-model.md) | every file the app writes, and its shape |
| [docs/api.md](docs/api.md) | the local HTTP API, including the token |
| [docs/troubleshooting.md](docs/troubleshooting.md) | symptom → cause → fix |
| [docs/privacy.md](docs/privacy.md) | what is stored where, and what leaves your Mac |
| [docs/probes.md](docs/probes.md) | the test suite, and how to write one |
| [docs/release.md](docs/release.md) | the two repositories, and how a release is cut |
| [docs/assets.md](docs/assets.md) | the images in the repo, and where they came from |

## Licence

MIT — see [LICENSE](LICENSE). Third-party components and their licences are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md); the assistant is `pi`, MIT, pinned and vendored.

Contributions are welcome under the [Developer Certificate of Origin](CONTRIBUTING.md#sign-your-work-dco);
there is no CLA. Be decent: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).