# Testing

DeskWork has no mocks of itself. Every test either calls the real store, or drives a real Chrome against a
real server. The suite lives in `tools/probe/`; the inventory with one line per probe is
[`tools/probe/README.md`](../tools/probe/README.md).

## Four ways to run it

| Command | What runs | Needs |
| --- | --- | --- |
| `npm test` | the Chrome-free suites (`run-unit.mjs`): git writes, mark anchoring, the reply bubble, the stream bridge, the API token, the team gate and worktree spawns | node only — this is what CI runs on every push |
| `npm run test:ui` | `item-smoke.mjs` through the rig, in a real headless Chrome | macOS or Linux + Chrome |
| `npm run test:probe -- <probe>.mjs` | any single probe, by name, through the same rig | Chrome |
| `npm run test:assistant` | seats the vendored assistant over RPC and asks for its state, then puts a real PNG through its image pipeline — no model, no network | `npm run fetch:pi` first |

Two more suites are not probes and are run by hand:

- `npm run check` — `node --check` over every source file, plus a refusal to ship if `build.files` drops
  `vendor/**` or a version stops matching `CHANGELOG.md`.
- `npm run lint` — ESLint over the whole tree. It is a bug light (undefined names, duplicate keys,
  unreachable code), not a style police: nothing is reformatted.

## What the probes are for

Each probe guards a **contract**, not a function: "a dropped folder is linked, not copied", "a mark survives
a rewrite", "Escape closes one level, not two". They are named after the human-visible promise, and their
verdict lines quote it. If you change behaviour on purpose, change the probe in the same commit and say why
in the verdict text.

The rig (`tools/probe/kick.sh`) copies `server/` and `public/` from the working tree into `/tmp/kw-rig`,
generates synthetic desks, boots its own server on `:8899`, and runs the probe. Nothing reads the live
`workspaces/` and no fixture mentions a real project, client or person. The rig server runs with
`DESKWORK_ALLOW_ANON=1` so probes can call the API without a token; that switch is for the rig only.

## Writing a probe

1. Copy the closest existing probe — `item-smoke.mjs` for a client contract, `item2-probe.mjs` for a
   server one. The shape is: boot → provoke → `VERDICT PASS|FAIL — <promise>` per assertion → exit code.
2. Never read or write `workspaces/`. If you need a desk, create it with the API and delete it at the end.
3. Make the failure loud: a probe that passes against the broken commit is worthless. Run it against the
   commit *before* your fix at least once.
4. If it needs no browser, put it in `run-unit.mjs` so CI runs it.