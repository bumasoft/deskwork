# Installing and building DeskWork yourself

There is no signed download. DeskWork is free and open, but producing a DMG that macOS opens without asking
anything requires an **Apple Developer Program** membership ($99/year) and a notarization ticket from Apple.
This project does not pay for that, so it does not ship a download — it ships the recipe, and you run it on
your own Mac.

That is not a workaround with a catch: everything the app does already happens on your machine. It is one
Terminal session, about ten minutes, and then it is an ordinary app in your Applications folder.

Three ways in, in order of how long they take.

---

## 1. Try it in sixty seconds, without building anything

DeskWork is a local server plus a web page. Node runs the server; your browser is the window.

```bash
git clone https://github.com/bumasoft/deskwork.git
cd deskwork
npm install
npm run fetch:pi     # the assistant the app uses (~7 MB download, 27 MB unpacked)
npm start
```

It prints `DeskWork is open — http://127.0.0.1:8787` and opens the page. No signing, no Gatekeeper, no DMG.

**What you lose:** the window is a browser tab, so there is no native dialog. A folder dropped on the desk
cannot be *linked* — use the 🗂 button. Notifications and dictation behave like a browser's.

---

## 2. Build the app

You need:

- **macOS 13 or newer on Apple silicon** — the 0.1.0 build is arm64-only.
- **Node 22.19 or newer** — `node -v`.
- **Xcode Command Line Tools** — `xcode-select --install` if `xcode-select -p` says nothing. `codesign`
  comes with them and the build needs it.
- **About 600 MB of disk**, up to ~1 GB: 115–400 MB of `node_modules` (Electron's own binary is the
  difference and only the dev run needs it), 316 MB for the built app, 130 MB for the DMG.

```bash
git clone https://github.com/bumasoft/deskwork.git
cd deskwork
npm install
npm run app:dist
```

One command: it fetches the pinned assistant, checks the version and the build config, packages the app and
builds the DMG. The first build takes a few minutes — it downloads Electron. Then:

```bash
open dist/mac-arm64                    # the app, right where it was built
cp -R dist/mac-arm64/DeskWork.app /Applications/
open /Applications/DeskWork.app
```

### The signing line you will see, and why it is fine

electron-builder signs with a certificate from your keychain. With no certificate — the usual case, and the
whole reason there is no download here — it says so and carries on:

```
• skipped macOS application code signing  reason=… CSC_IDENTITY_AUTO_DISCOVERY=false
[notarize] skipped — the app is not signed at all (a local, unsigned build)
```

The app is then **ad-hoc signed**: a signature with no certificate behind it. It runs. Every Mac you build on
runs it. What it does not do is make macOS vouch for the app to anyone else — that is notarization, and that
is the $99.

Two things you may notice and should not worry about:

```
$ codesign --verify --strict dist/mac-arm64/DeskWork.app
dist/mac-arm64/DeskWork.app: code has no resources but signature indicates they must be present

$ spctl --assess --type execute dist/mac-arm64/DeskWork.app
… same message
```

Those two tools judge *distributability*. They are not asking whether the app runs. An app you built on your
own Mac is not quarantined and opens like any other app.

### One command worth running

An ad-hoc build gets the identifier of whatever signed it — Electron's, not yours. That means your microphone
and notification entries in System Settings ▸ Privacy & Security are filed under **Electron** instead of
**DeskWork**, and any other Electron app you own collides with it. Giving it the real identifier takes one
command and no account:

```bash
codesign --force --deep --sign - dist/mac-arm64/DeskWork.app
codesign --verify --strict --verbose=1 dist/mac-arm64/DeskWork.app    # valid on disk
codesign -dvv dist/mac-arm64/DeskWork.app | grep Identifier           # work.deskwork.app
```

Do this before copying to `/Applications`. It is optional — the app works without it — but it is the difference
between a privacy entry named DeskWork and one named Electron.

**Already have an Apple Development certificate?** If you have ever built an iOS or Mac app with a free Apple
ID, `npm run app:dist` finds it, signs with it, and this step is unnecessary. It still cannot notarize: that
needs the paid programme and a Developer ID.

### First launch, and Gatekeeper

Built on this Mac → not quarantined → it opens. Nothing to do.

Sent to you as a DMG, or downloaded from somewhere → quarantined, and macOS says it cannot check it for
malicious software, because nobody notarized it. Two ways past that, both reasonable:

- **Right-click (⌘-click) the app ▸ Open ▸ Open**, the first time; or
- `xattr -dr com.apple.quarantine /Applications/DeskWork.app`

You are being asked to vouch for a build of software you can read. If that is not for you, reading it first is
the point of the project.

On first launch the setup sheet asks for a provider and a key, exactly as the browser path does. The optional
step is worth reading: dictation and notifications are the two things a self-built app can do that a browser
tab cannot.

![The optional-tools step of the setup sheet: dictation and notifications, both off until asked for.](assets/setup/4-optional-tools.webp)

### What works from a self-built app

| | |
| --- | --- |
| the desk: sheets, stacks, the shelf, the archive | works |
| linking a folder by dropping one on the desk | works — needs the built app, not a browser tab |
| the assistant | works: bundled, pinned to a version, verified by SHA-512 at build time |
| dictation | works, after you allow the microphone once. The grant is tied to the build's signature, so **a rebuild may ask again** — the price of an ad-hoc signature |
| notifications | works, once you allow them |
| updates | there is no update channel. You `git pull` and rebuild — see below |
| opening on *someone else's* Mac without a Gatekeeper question | not without notarization |

Your desks, papers, API keys and the assistant's memory are ordinary files under
`~/Library/Application Support/deskwork`, whatever build is running. [docs/privacy.md](privacy.md) maps them.

---

## 3. Keeping it current

```bash
cd deskwork
git pull
npm install
npm run app:dist
codesign --force --deep --sign - dist/mac-arm64/DeskWork.app    # skip if you have a certificate
cp -R dist/mac-arm64/DeskWork.app /Applications/
```

The DMG in `dist/` is a convenience, not a requirement: `dist/mac-arm64/DeskWork.app` *is* the app. If you
want a DMG of your own signed build — to hand to a friend, say — make it from the signed app:

```bash
hdiutil create -volname DeskWork -srcfolder dist/mac-arm64/DeskWork.app -ov -format UDZO dist/DeskWork-local.dmg
```

Their Mac will need the quarantine step above. Your desks are yours and do not travel.

## Throwing it away

Quit the app, then delete `/Applications/DeskWork.app`, the clone, and
`~/Library/Application Support/deskwork`. Nothing else was installed, nothing was registered anywhere, and no
key left your machine.

---

## Why there is no download, honestly

| a signed, notarized download would buy | what it costs |
| --- | --- |
| double-click, no Terminal | $99/year, forever, or the project stops |
| macOS vouches for the build | Apple's judgement, not yours |
| one artifact everyone runs | a signing pipeline, a certificate in CI, secrets to guard |

What you get instead: a reproducible build from a public repo, an assistant pinned by version and verified by
hash, no telemetry and no update channel to trust, and every line readable. The trade is one Terminal session.

If you *are* a maintainer with a Developer ID, [release.md](release.md) describes how to switch signing back
on and publish a notarized DMG. Nothing was deleted — it is dormant, and it refuses to run without
credentials rather than shipping something unnotarized under a signed name.