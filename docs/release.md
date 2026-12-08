# Releasing DeskWork

> **This is dormant, and that is a decision, not an oversight.** DeskWork does not pay for an Apple Developer
> Program membership, so there is no notarized download and no release workflow runs today. Users install by
> building it themselves — [installing.md](installing.md) is the guide, and it is the supported path.
>
> Everything below is kept because it is written, tested and correct: a maintainer who wants to pay for a
> signed download can add five secrets, tag, and have a notarized DMG published the same day. The workflow
> **refuses to run without them** rather than publishing an unnotarized DMG under a name that implies one.

A `v*` tag pushed without those five secrets is **skipped**, not failed: a small `guard` job says in the run
summary that no download exists and points at [installing.md](installing.md), and the release job never starts.
So tagging is harmless — but it also builds nothing, which is the whole situation this project is in on purpose.

Two things would ship a release: a **tag** and a **Developer ID**. The tag starts the workflow; the
certificate and Apple credentials make the DMG openable by someone who has never heard of Gatekeeper.

## One-time setup, if you ever pay for one

1. **Apple Developer Program** membership, then in Certificates, Identifiers & Profiles create a
   **Developer ID Application** certificate. Export it from Keychain as `.p12` with a password.
2. **Notarization credentials**: an Apple ID enrolled in the team, an **app-specific password**
   (appleid.apple.com → Sign-In and Security), and the **Team ID** (developer.apple.com → Membership).
3. **GitHub secrets** in `Settings → Secrets and variables → Actions`:

   | Secret | What it is |
   | --- | --- |
   | `CSC_LINK` | `base64 -i DeveloperID.p12 \| pbcopy` |
   | `CSC_KEY_PASSWORD` | the `.p12` export password |
   | `APPLE_ID` | the Apple ID used for notarization |
   | `APPLE_APP_SPECIFIC_PASSWORD` | the app-specific password (not the account password) |
   | `APPLE_TEAM_ID` | the 10-character team identifier |

   API-key notarization is supported too (`APPLE_API_KEY` as a path, `APPLE_API_KEY_ID`,
   `APPLE_API_ISSUER`) — the hook in `build/afterSign.cjs` prefers it when present.

## What the pipeline guarantees

`.github/workflows/release.yml`, on any `v*` tag:

1. syntax, unit probes, assistant smoke;
2. `npm run build:check` — package version = CHANGELOG section = tag; the app will contain `vendor/**`
   and will not contain `tools/**`;
3. `electron-builder --mac` with the hardened runtime and `build/entitlements.mac.plist`;
4. `build/afterSign.cjs` notarizes with Apple and **staples** the ticket; a build that is not
   Developer ID signed **fails** when credentials are set;
5. the workflow re-verifies with `codesign --verify --deep --strict`, `xcrun stapler validate` and
   `spctl --assess`, writes `SHA256SUMS.txt`, and opens a **draft** release.

## The two repositories

There are two, and the difference matters:

| | `github.com/bumasoft/KOINWork` | `github.com/bumasoft/deskwork` |
| --- | --- | --- |
| visibility | private | public |
| git remote here | `origin` | `public` |
| history | the real one, 60+ commits | **one commit**, rebuilt from `origin/main` |
| what it is for | the archive, and the working copy | what other people see |

The public repo has one commit on purpose. The private history holds files that must never leave this Mac:
assistant session transcripts from the developer's own use, a copy of the app under
`tools/probe/server/`, personal desk state — 55 MB of them, still in the object store after phase 0 removed
them from the tree. Publishing `origin` would publish those blobs even though no current file contains them.

`scripts/make-public-history.sh` is the whole procedure. It refuses a dirty tree, refuses a tracked file
naming a machine path or a credential, refuses an author email that is not a GitHub noreply address, builds
the commit with plumbing so the working tree is never touched, proves the result is byte-identical to the
source tree, and will not rewrite an already-published branch without `--force-with-lease`.

```bash
npm run publish:dry    # build the commit and prove the tree matches; push nothing
npm run publish        # build and push public:main (says "already published" if it is)
```

`git push` to the public remote is *supposed* to fail: local `main` and the published commit share no
history, and a normal push would upload the archive's blobs. The rejection is the guard, not a fault.

**The trade:** each republish replaces the public branch with a single new commit, so the public history
tells the story of the release rather than the story of the development. If you want the development story
visible, that is a different decision — rewrite the script to append commits, and accept that the archive's
blobs then have to be scrubbed from the tree first.

### The documentation site

The docs at <https://bumasoft.github.io/deskwork/> are generated from the same Markdown, by the same tree:

- `.github/workflows/pages.yml` runs `npm run site:build` on every push to `main` that touches the docs, and
  deploys `site/dist/` to GitHub Pages. There is no install step, because the site has no dependencies.
- Pages must be enabled with **Source: GitHub Actions**. One command does it:
  `gh api -X POST repos/bumasoft/deskwork/pages -f build_type=workflow`.
- The build **fails on a broken internal link or anchor**, so a red run is a real documentation defect — fix it
  in the Markdown, not in the generated HTML (which is gitignored and rewritten on every build).
- Publishing the repository and deploying the site are separate: `npm run publish` replaces the public tree;
  the push that lands it is what starts the Pages workflow.

## Cutting a release

Publish the tree first, then tag from the archive repo:

```bash
npm version patch --no-git-tag-version   # or minor / major
# add the same version as a "## x.y.z" section at the top of CHANGELOG.md
npm run build:check
git add -A && git commit -m "release x.y.z"

git push origin main                                  # the archive gets the commit
scripts/make-public-history.sh --force-with-lease    # the public repo gets the tree
TAG="v$(node -p 'require("./package.json").version')"
git tag -a "$TAG" -m "DeskWork x.y.z"
git push public "$TAG"                               # the tag drives the release workflow
```

The tag goes to the **public** repo: that is where `release.yml` listens and where the release is published.
A tag pushed only to the private archive builds nothing.

Review the draft on GitHub, then publish. Never push a tag you do not intend to ship: the workflow
publishes under that tag's name.

## Verifying a signed build by hand

Only meaningful for a build that has a Developer ID and a notarization ticket. For a build you made yourself,
`codesign --verify` and `spctl` both complain — they judge distributability, not whether the app runs; see
[installing.md](installing.md).

```bash
codesign --verify --deep --strict --verbose=2 /Applications/DeskWork.app
codesign -dvvv /Applications/DeskWork.app | grep Authority        # Developer ID Application: …
xcrun stapler validate /Applications/DeskWork.app
spctl --assess --type execute -vv /Applications/DeskWork.app      # accepted, source=Notarized Developer ID
shasum -a 256 -c SHA256SUMS.txt
```

A local build (`npm run app:dist` without credentials) prints `[notarize] skipped` and is for your own
machine; it is the normal case, not a failure.

## Release-candidate checklist (clean Mac)

Only applies to a notarized release. For a build you are handing to yourself or a friend, the same list minus
the signing lines — and add "opens after the quarantine step in installing.md".

Run this once per release on a Mac that has never had DeskWork, no Node, no Homebrew, no `pi`:

- [ ] DMG downloads, opens, and DeskWork drags to Applications.
- [ ] First launch opens without a Gatekeeper warning; no "damaged" dialog.
- [ ] The setup sheet appears by itself; **Continue** shows the provider list.
- [ ] A key connects; the model list is populated; a model can be chosen.
- [ ] The first summon produces a turn and a paper in `findings/`.
- [ ] Dictation installs from the sheet (or Settings) and transcribes offline.
- [ ] Quit and relaunch: the desk, the model and the assistant state survive.
- [ ] `~/Library/Application Support/deskwork/` holds the data; deleting the app does not delete it.
- [ ] Activity Monitor / Little Snitch: no connections beyond the chosen model provider.
- [ ] `Console.app` has no crash reports for DeskWork.
- [ ] The DMG is within **200 MB** (currently ~129 MB) and `Resources/app` ~30 MB.

The `tools/probe` suite is the automated half of this; the checklist covers what CI cannot — a real
install, real permissions, a real first turn.

## Size budget

Measured on a local build; a notarized one is the same order.

| Piece | Now | Budget |
| --- | --- | --- |
| DMG | ~129 MB | ≤ 200 MB |
| `DeskWork.app` | ~318 MB | ≤ 350 MB |
| `Resources/app` (our code + assistant) | ~30 MB | ≤ 40 MB |

`asar` stays **false**: the assistant, its skills and `scripts/fetch-pi.mjs` must exist as real files so
they can be spawned. The rest of the size is Electron itself.

## When something goes wrong

| Symptom | Usual cause |
| --- | --- |
| `[notarize] skipped — signed with "no signing identity"` | `CSC_LINK` not set, or the `.p12` did not import |
| `notarization credentials are set, but … not a Developer ID Application` | the wrong certificate in the secret |
| `stapler validate` fails | notarization was skipped or rejected; read the `notarytool` log the hook prints |
| Gatekeeper says "damaged" | the DMG was built unsigned and shipped anyway |
| Microphone silent after signing | `com.apple.security.device.audio-input` missing from the entitlements |
| App dies at launch after signing | hardened runtime without the JIT entitlements |

## Rollback

A published release can be deleted and its tag removed; the previous DMG stays available. Because the
draft is never auto-published, the decision point is a human reading the draft — keep it that way.