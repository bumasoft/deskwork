# Roadmap

What is shipped, what is next, and what is deliberately not planned. Dates are not promised; order is.

## 0.1.0 — the first public build

Shipped: the desk (sheets, stacks, folders as links), the assistant seated on a bundled and pinned `pi`,
the first-run sheet, dictation (opt-in), marginalia, the memo, the tray, the shelf and archive, the release
pipeline (signed, notarized, verified).

## Next

- **A README a stranger can follow all the way through** — a short screen recording of the first five
  minutes, on a desk with nothing private on it.
- **Screenshots and a getting-started page** for people who will not read the architecture doc.
- **The terminal button** — open the assistant's live session in a real terminal, for people who want to
  watch subagents work. Research is in [docs/decisions/omp-backend.md](docs/decisions/omp-backend.md).
- **An alternative assistant backend** (`omp`), from the same decision note.
- **A universal binary**, once there is a reason to support Intel Macs.
- **Faster first launch**: the app ships unpacked files so the assistant can be spawned; a warm-up pass is
  cheaper than it looks.
- **More probes for the things people break first**: drag-and-drop of a mixed selection, a desk with 500
  sheets, a provider that answers slowly.

## Not planned

- **Telemetry, accounts, or sync.** The app is local. That is the product.
- **A Linux or Windows build before someone asks with a patch.**
- **A plugin API.** The skills the assistant loads are the extension point.
- **Reformatting the codebase to satisfy a linter.** Lint here catches bugs, not taste.

## How to move something up

Open an issue with the sentence you would want to read in the changelog, and say what you would trade for it.
A patch moves faster than a request.
