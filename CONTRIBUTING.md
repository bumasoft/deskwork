# Contributing

Thanks for wanting to work on this. DeskWork is one person's desk turned into an app, and it is opinionated
on purpose; the fastest way to get a change merged is to match the voice of the code you are touching.

## Set up

You need **Node 22.19 or newer**. macOS 13+ on Apple silicon is needed only for the desktop shell,
dictation and the Electron probes; the server and the Chrome probes run anywhere.

```bash
git clone https://github.com/bumasoft/deskwork.git
cd deskwork
npm install
npm run fetch:pi      # the pinned assistant (~7 MB download, 27 MB unpacked, gitignored)
npm start             # server + page on http://127.0.0.1:8787, token printed
npm run app:start     # the real desktop window (needed for folder drops)
```

To build the desktop app yourself, `npm run app:dist` — it prints a signing line you can ignore;
[docs/installing.md](docs/installing.md) explains what it means.

`npm start` prints the URL with its one-time token. The token lives in `workspaces/.server.lock`; for `curl`
use `-H "x-deskwork-token: …"`.

## Tests before you push

```bash
npm run check          # node --check on every source file + build/version sanity
npm run lint           # ESLint: undefined names, duplicate keys, unreachable code
npm test               # Chrome-free suites — this is what CI runs on every push
npm run test:ui        # item-smoke through the rig, in headless Chrome
npm run test:probe -- <probe>.mjs   # any single probe
npm run test:assistant # seats the vendored assistant over RPC, no model, no network
```

The **probe rig** is the test story, and [`tools/probe/README.md`](tools/probe/README.md) is its manual; a
shorter orientation is in [docs/probes.md](docs/probes.md). The one rule that matters: a probe must fail on
the commit *before* your fix. Run it there once. A probe that passes both ways is a comment with a
`VERDICT` prefix.

If you touch the UI, run the relevant probes in a real window (`npm run app:start`) as well — the headless
rig cannot see everything.

## Style

- **No reformatting.** The codebase has one voice and one layout. `npm run lint` catches bugs, not taste;
  Prettier is deliberately absent so a diff shows the change and nothing else.
- **Comments explain why, in prose**, not what. The existing files are the model: a comment earns its place
  by recording a decision, a bug that was fixed, or a measurement.
- **No runtime npm dependencies.** The shipped app has zero. If you cannot do it with node's standard
  library, say so in the PR and we will argue about it.
- **No new network calls** without a paragraph in the PR explaining what leaves the Mac and why. See
  [docs/privacy.md](docs/privacy.md).
- **Plain words in the UI.** The audience is a person at a desk, not a developer reading logs. If a message
  says "invalid payload", it is wrong; say what to do instead.
- Keep `CHANGELOG.md` current for user-visible changes; the release check refuses a tag whose version has no
  section there.

## The documentation site

The docs are the Markdown in `docs/` and the top-level sheets a reader opens (`README.md`, `SECURITY.md`,
`ROADMAP.md`, …). **Write prose in the Markdown, never in `site/`** — the site is generated from those files.

```bash
npm run site:build     # renders site/dist/ and fails on a broken internal link or anchor
npm run site:serve     # http://127.0.0.1:4173, for looking at it
```

`site/content/home.html` is the one hand-written page (the landing page); `site/theme/` holds the layout,
stylesheet and the client-side behaviour; `scripts/build-site.mjs` is the generator and the link checker. The
site has no runtime dependencies, so `npm run site:build` works without `npm install`. A push to `main` on the
public repository deploys `site/dist/` through `.github/workflows/pages.yml` to
<https://bumasoft.github.io/deskwork/>. Add a new page by giving it a row in `site/config.mjs`.

## Publishing (maintainers)

The public repo at `github.com/bumasoft/deskwork` has **one commit**, and that is deliberate: the working
history contains assistant session transcripts and other personal blobs that must never leave this machine.
So `git push` to it is refused — correctly — and publishing goes through one command:

```bash
npm run publish        # rebuilds the single public commit from HEAD and pushes it
npm run publish:dry    # builds it and proves the tree matches, pushes nothing
```

The script refuses a dirty tree, a machine path, a credential and a non-noreply author email, and says
"already published" when there is nothing to do. If you see `! [rejected] main -> main (non-fast-forward)`,
you used `git push`; that is the guard working, not a broken remote.

## Sign your work (DCO)

This project uses the [Developer Certificate of Origin 1.1](https://developercertificate.org/) instead of a
CLA. Sign off every commit:

```bash
git commit -s -m "fix: a dropped folder is linked, not copied"
```

That appends `Signed-off-by: Your Name <you@example.com>`, which is your statement that you have the right to
submit the change under the project's MIT licence. If you forgot, `git rebase --signoff HEAD~n` fixes it. A
PR with unsigned commits will be asked to amend; there is no paperwork beyond that line.

## Pull requests

Small and single-purpose. In the description:

1. **What breaks today** — the sentence a person would say, not the function name.
2. **What you changed** — the smallest thing that fixes it.
3. **How you proved it** — which probe, which verdicts, and what it did on the old code.
4. **What you did not do** — the edge you left, so a reviewer is not surprised.

If the change is visual, include a screenshot (of a desk with no real project names on it). If it changes the
API, update `skills/deskwork-desk/references/api.md` in the same PR — that file is what the assistant itself
reads.

Good entry points: issues labelled `good first issue`, `docs/troubleshooting.md` gaps, and probes that are
slow or flaky.

## Where to ask

[SUPPORT.md](SUPPORT.md). Security problems go to the private channel in [SECURITY.md](SECURITY.md), never to
an issue.