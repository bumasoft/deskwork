# Third-party notices

DeskWork itself is MIT-licensed (see `LICENSE`). It is built on, and in one case redistributes,
the following work. This file is the human-readable summary; the full licence texts travel with the
release in `dist/` (Electron ships its own `LICENSE` and `LICENSES.chromium.html`).

## Redistributed with the app

| Component | Version | Licence | Notes |
| --- | --- | --- | --- |
| [Electron](https://github.com/electron/electron) | 44.4.5 | MIT | Runtime; bundles Chromium and Node.js, whose notices Electron provides. |
| [pi coding agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) | 1.6.1 (pinned in `server/pi-version.js`) | MIT | The assistant runtime, bundled under `vendor/pi` (27 MB); its `LICENSE` travels with it. |
| [photon](https://www.npmjs.com/package/@silvia-odwyer/photon-node) | 0.3.4 (the version pi declares) | Apache-2.0 | pi's image decoder, installed into `vendor/pi/node_modules` by `npm run fetch:pi`; without it the assistant silently drops every picture. |

## Installed on the machine at the user's request

These are never part of the download. The app asks first, then installs or builds them locally, and
each keeps its own licence on disk:

| Component | Licence | How it arrives |
| --- | --- | --- |
| [whisper.cpp](https://github.com/ggerganov/whisper.cpp) | MIT | built or fetched when the user turns on dictation |
| [dev-browser](https://www.npmjs.com/package/dev-browser) | MIT | `npm install -g` when the user asks for browser control |
| Computer Use driver | proprietary | downloaded from its vendor when the user enables Computer Use |

## Development only

| Component | Licence |
| --- | --- |
| [electron-builder](https://github.com/electron-userland/electron-builder) | MIT |

If you add a dependency, add it here in the same commit. A component that ships in the DMG without a
row in this file is a release blocker.