# Images and other binary assets

All ours, all committed as files rather than fetched at build time. The documentation site copies these into
its own output at build time; nothing is fetched from a third party, and no image is generated at runtime.

| File | What it is | Where it is used |
| --- | --- | --- |
| `public/icons/icon-512.png` | the app icon — a desk pad on a warm ground, 512×512 | `build.mac.icon` (electron-builder turns it into `icon.icns`), the window, the DMG |
| `public/icons/icon-192.png` | the same artwork at 192×192 | the web manifest, the installed page, and the docs site's touch icon |
| `public/icons/icon-maskable-512.png` | the same artwork with the safe-zone padding Android wants | the web manifest (`maskable`) |
| `docs/assets/desk.jpg` | the desk as it looks on first use: a note, a spec, a csv, a linked folder, the assistant's memo and two papers it wrote — 1800×1125 | the top of `README.md`, the landing page of the docs site |
| `docs/assets/setup/1-welcome.webp` | the setup sheet's welcome step, 1510×880 (2× retina) | [Quickstart](getting-started.md), the docs landing page |
| `docs/assets/setup/2-connect.webp` | the connect step: provider, key, live model list | [Quickstart](getting-started.md) |
| `docs/assets/setup/3-connected.webp` | the connected step, naming the chosen model | [Quickstart](getting-started.md) |
| `docs/assets/setup/4-optional-tools.webp` | the optional-tools step: dictation, notifications | [Installing](installing.md) |
| `docs/assets/setup/5-ready.webp` | the ready step | [Quickstart](getting-started.md), the docs landing page |
| `docs/assets/setup/6-narrow-window.webp` | the same sheet in a 640×520 window | kept as the narrow-width reference; not on a page |

Rules for adding an asset:

- **Provenance in this file.** One row: what it is, where it came from (drawn here, generated here, or the
  upstream project and its licence), and what uses it. An image with no row will be asked for one.
- **No third-party artwork, fonts or icon sets** unless their licence is compatible with MIT and they are
  listed in `THIRD-PARTY-NOTICES.md`.
- **Screenshots must be of a desk with nothing private on it** — no client names, no repo paths, no real
  memos. Prefer a desk built from the synthetic fixtures in `tools/probe/kick.sh`.
- **The setup-sheet screenshots are 2× PNGs converted to WebP** (`cwebp -q 80 -resize 1510 0`) so the six of
  them cost 176 KB rather than 4.6 MB. The PNG masters are not committed; they were taken from a synthetic
  first run on this machine, and contain no key, no path and no desk content.
- **Screenshots are built from the synthetic fixture, not from a real desk.** `desk.jpg` came from a
  throwaway `DESKWORK_DATA` holding one desk seeded exactly like `tools/probe/kick.sh` seeds the rig: a note,
  a spec, a file, a folder symlinked to a temp directory, one assistant paper and one unread memo. Nothing in
  it is a client, a repo path or a real memo.
- **Keep the source if there is one.** The 512×512 PNG is the largest committed size; a 1024×1024 master would
  render better in large-icon views (Dock at maximum size, Finder gallery). That is a known gap, not a
  decision.

Nothing else binary ships: the assistant's tarball is fetched by `npm run fetch:pi` and is gitignored, and
the dictation model is downloaded by the person who asks for it.
