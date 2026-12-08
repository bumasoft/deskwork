# Support

DeskWork is maintained by one person in the open. There is no support contract and no SLA, but issues are read.

## Before you ask

1. **[docs/troubleshooting.md](docs/troubleshooting.md)** — the ten things that actually go wrong, with the fix.
2. **[docs/privacy.md](docs/privacy.md)** — where your data is, how to remove it, what leaves the Mac.
3. **Settings ▸ Diagnostics ▸ copy diagnostics** — paste that into your issue. It is redacted: no keys, no
   prompts, no file contents.
4. **The app's own log:** `~/Library/Application Support/deskwork/logs/`.

## Where to ask

| Kind | Where |
| --- | --- |
| "how do I install this?" | [docs/installing.md](docs/installing.md) — it is written for exactly that |
| a bug — something that should work and does not | [Issues](https://github.com/bumasoft/deskwork/issues/new?template=bug.yml) |
| an idea or a request | [Issues](https://github.com/bumasoft/deskwork/issues/new?template=feature.yml) |
| a question, or "is this supposed to do that?" | [Discussions](https://github.com/bumasoft/deskwork/discussions) |
| a security problem | private reporting — see [SECURITY.md](SECURITY.md), never a public issue |
| a contribution | [CONTRIBUTING.md](CONTRIBUTING.md) |

## What helps a bug report

- macOS version, DeskWork version (Settings ▸ Diagnostics), and the commit you built from (`git rev-parse --short HEAD`).
- What you did, what you expected, what happened. A screenshot of the desk is worth a lot — cover anything
  private.
- Whether it reproduces after *quit and reopen*, and whether it happens on a fresh desk.

## What is out of scope

- Windows and Linux builds. The architecture would port; nobody has done it.
- Help with a model provider's billing, quota or key. That is between you and them.
- Recovering a desk you deleted: delete the data folder and it is gone, by design. Time Machine is the answer.
