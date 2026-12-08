/* ---- keeping a seated assistant out of the Dock ----
   When DeskWork is packaged, the assistant (and the side chat) is seated by running pi's bundle on
   the app's own Electron binary with ELECTRON_RUN_AS_NODE — so the child process's executable lives
   inside DeskWork.app. macOS's LaunchServices watches such processes: the moment one of them changes
   its process title, `lsd` checks it in as a new foreground instance of the bundle, and the Dock
   grows another DeskWork icon. Three sessions, three icons.

   pi's cli-runtime sets `process.title` at startup — a cosmetic name for `ps`, nothing more — and
   that assignment is exactly the trigger. This preload is loaded with `--import` before pi's entry
   (see piRuntime in server/pi.js); while running from an app bundle it neutralizes the title setter,
   so the assignment is swallowed, the child never checks in, and no Dock icon appears. Outside a
   bundle there is no icon to hide, so the setter is left untouched and the title works as usual.

   The guard only ever touches `process.title`; everything else about the child is unchanged. */

if (/\.app\/Contents\//.test(process.execPath)) {
  let title = process.title;
  Object.defineProperty(process, "title", {
    configurable: true,
    get: () => title,
    set: (value) => { title = value; }, // swallow: never let libuv rewrite argv, never check in with lsd
  });
}