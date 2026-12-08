---
name: dev-browser
description: Drive a real browser for anything web-shaped — open a page, take a screenshot, click through a flow, fill a form, scrape a list, check a local dev server, verify your own UI or console errors. Use whenever the human asks you to look at, test, or automate a website or web app ("go to this URL", "take a screenshot of", "click the button", "does the form work", "check the page at mobile width", "why is this layout broken"), and whenever you have changed web UI you want to see with your own eyes.
---

# The browser at this desk

`dev-browser` is a CLI that keeps one Chrome open between calls, so you can navigate, look, act, and
verify without starting over each time. Scripts are short JavaScript programs run against real
Puppeteer pages. It is a separate program on this machine, not part of DeskWork.

## First, is it here?

```bash
node "<this skill's folder>/scripts/toolchain.mjs" check dev-browser
```

Exit 0 means ready. If it is missing, install it — **do not run a global `npm install` yourself**:

```bash
node "<this skill's folder>/scripts/toolchain.mjs" ensure dev-browser
```

That asks the DeskWork app to install it, which is the one installer whose job the human can watch:
the same progress appears in their Settings panel and the exact commands land in the server terminal.
It installs `dev-browser@next` — npm's `latest` tag is still the old 0.2 line, and `next` is the 1.x
line this file assumes. It never downloads a browser unless no Chrome exists on the machine
(`--cli-only` refuses even then). If it says it cannot install, tell the human what it said — Settings
→ *Toolchains on this machine* has the button and the reason.

## The guide is the CLI's own help, not this file

The API moved once (0.2's QuickJS helpers → 1.x's Puppeteer refs) and will move again. Whatever is
installed answers for itself:

```bash
dev-browser --help            # the whole guide, for the version actually on this machine
dev-browser help workflow     # one topic: quickstart scripts pages snapshot refs screenshots waiting forms errors connect chrome config json mcp examples tips
```

Read `--help` before non-trivial browser work. This file covers only what the CLI cannot know about
the desk you are sitting at.

If `--help` mentions **QuickJS**, this machine is still on the 0.2 line (the Settings row offers the
upgrade). Same loop, other spellings:

| 1.x, used in every example here | 0.2.x |
| --- | --- |
| `await page.snapshot({ interactive: true })` | `await page.snapshotForAI()` |
| `page.click("ref/e12")`, `page.ref("e12")` | `page.getByRole/getBySelector`, or `page.domCua` node ids |
| `(await page.shot()).path` | `await saveScreenshot(await page.screenshot(), "name.png")`, or `page.cua.screenshot()` |
| `~/.dev-browser/v1/tmp/` | `~/.dev-browser/tmp/` |

## The loop, and the cheapest check that ends it

Each call is one decision-sized step: **look → act → verify**. The cheapest thing that answers your
question wins: `url`/`title` → an incremental snapshot → an interactive snapshot → a full snapshot →
a screenshot. Never dump HTML.

```bash
dev-browser --headless <<'EOF'
const page = await browser.getPage("koin");            // a named tab: it survives to your next call
await page.goto("http://localhost:8787");
await page.waitForLoad();
(await page.snapshot({ interactive: true, track: "koin" })).full
EOF

dev-browser --headless -e 'const p = await browser.getPage("koin"); await p.click("ref/e12"); await p.waitForLoad(); ({ url: p.url(), title: await p.title() })'

dev-browser --headless -e 'const p = await browser.getPage("koin"); (await p.shot({ name: "after-click.png" })).path'
```

Named pages are the point: `getPage("koin")` resumes wherever the last script — or the last failure —
left it, and an error prints `[page koin] url "title"` so you can pick it up instead of starting over.

## A screenshot you did not copy is a screenshot nobody sees

`page.shot()` writes under `~/.dev-browser/v1/tmp/`. DeskWork only registers papers that live in
`findings/` and `output/` — everything there becomes a sheet on the desk the human can open, and a
path in your reply that points into `~/.dev-browser/` is a dead link on their machine's notebook. So
copy it, name it, and cite the copy:

```bash
cp ~/.dev-browser/v1/tmp/after-click.png findings/login-broken-at-900.png
```

Put the relative path in the paper (`![900 px](login-broken-at-900.png)`), and say in your closing
message which images appeared. For a run of screenshots, `mkdir -p findings/shots` and drop them
there in one go; the desk picks up the whole folder at the end of the turn.

Snapshots, not screenshots, are the default evidence: an ARIA tree with `ref/eN` refs is cheaper,
diffable, and quotable in a findings paper. Screenshot when the question is visual — spacing, colour,
a broken grid — and say what the image is supposed to show.

## What needs the human's say-so

- **Their own browser.** `dev-browser chrome` + `--connect` attaches a real Chrome with their
  profile, tabs and logins, and only the tabs your script touches are extended. That is the right
  tool for a site that blocks automation or needs their session — and it is their browsing, so ask
  before reaching for it. `--headless` (or a plain `getPage`) on dev-browser's own profile is the
  default: nothing of theirs is touched.
- **Logging in anywhere.** A script that types credentials, or a profile you would leave cookies in,
  is theirs to approve. Ask for the account, or ask them to sign in once in the profile you named.
- **Anything that posts, buys, deletes or publishes on the web.** Read-only browsing needs no
  permission; an action with consequences does.

## Traps that cost a turn

- End lines with `;`. A line that starts with `(` continues the previous one, so `getPage("x")` on
  the next line becomes a *call* on the page you just fetched.
- Return an object as `({ a, b })` — a bare `{ … }` at the end is the block/literal ambiguity.
- `click`, `fill`, `type` **never wait**. If it might not be on screen yet: `waitForSelector(sel, { visible: true, timeout: 3000 })` first.
- Refs (`e12`) die on navigation. Re-snapshot after anything navigates or re-renders.
- `--headless` and headed are **different Chromes with different profiles and different named pages**. Pick one lane per task.
- No `require`, `import`, `process`, `fs`, `page.waitForTimeout` inside a script; no parallel scripts on one named page.
- Keep `-t 15` or so on anything that can hang, so a failure comes back fast instead of at the 30 s default.
- `status`/`pages`/`stop` are the daemon's: `dev-browser pages` shows what is open, `dev-browser stop` closes it when you are finished.

## When it fails

| Message | What it really means |
| --- | --- |
| `No Chrome found` | no browser to drive: `node scripts/toolchain.mjs ensure dev-browser`, or ask the human to point `DEV_BROWSER_CHROME` at one |
| `command not found: dev-browser` | the CLI is not installed — `ensure`, never a private `npm i -g` |
| `TimeoutError: Timed out after Ns (deadline)` | your `-t` deadline; the page stayed where it stopped — re-read the named page and continue |
| `profile … is in use by another Chrome (pid N)` | a hand-started Chrome holds that profile; use another `-b NAME` or ask the human |
| `DeskWork is not answering at http://…` | the app is closed, so nothing can install anything. Tell the human |

`node "<this skill's folder>/scripts/toolchain.mjs" status` names every toolchain DeskWork can manage
and what it is waiting for. If it says there is no package manager here to install with, that is the
human's call to make — tell them the command (`npm install -g dev-browser@next`) rather than finding
another way in. `references/recipes.md` has worked examples: checking a local dev server, a responsive
sweep, and reading console errors off a page.
