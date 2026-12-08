/* DeskWork's only bridge from the page to the shell.
   The window is a plain web page (sandboxed, contextIsolated, no node), and a web page is not told
   where a dropped file lives — Chromium keeps the absolute path to itself. The shell can answer it:
   webUtils.getPathForFile() returns the path behind a File that came from a drag-and-drop. That is
   all this exposes, because a folder dropped on the desk must be linked where it already lives,
   never copied in. */
const { contextBridge, webUtils } = require("electron");

contextBridge.exposeInMainWorld("deskwork", {
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return ""; // not a File, or one this process never saw on disk
    }
  },
});