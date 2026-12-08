/* ---------------- one unified diff, painted ----------------
   The server hands back the patch as text — byte for byte what git wrote, so it stays copyable —
   and this file is the only thing that turns it into DOM. Same standing as md.js: no dependency,
   no build step, one entry point, and everything it prints is escaped on the way in.

   That last part is not ceremony. A diff is the most hostile text in the app: every deleted line is
   content someone wrote, and a patch is perfectly happy to contain `<img src=x onerror=…>`. So
   nothing here touches innerHTML. Text goes in through textContent, and a patch full of markup ends
   up as a patch full of markup, shown as text, exactly as git said it.
*/
"use strict";

/* ONE global, on purpose. Like md.js, this is a classic script, so every top-level name it declares
   is shared with app.js — which already has a `metaLine` of its own. Load both loose and the second
   script's function quietly replaces the first, and the diff starts printing "Invalid Date" where a
   file mode belonged. Everything below lives in here; only patchToDom gets out. */
const patchToDom = (() => {
function patchToDom(patch, opts = {}) {
  const frag = document.createDocumentFragment();
  const text = String(patch || "");
  const node = (tag, cls, txt) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt !== undefined) n.textContent = txt;
    return n;
  };

  const lines = text.split("\n");
  let i = 0;
  let fileBlock = null; // the .diff-file we are filling
  let oldLn = 0, newLn = 0;
  let meta = null; // { adds, dels } of the block being accumulated, unused by the DOM but cheap
  let shown = 0;
  const cap = opts.cap || Infinity;
  const cut = { at: -1 };

  /* The caller usually already named the file above the pane, so a patch about one file does not
     say it again; a patch about several needs a header per file or the blocks are anonymous. */
  const multi = countFiles(lines);
  const startFile = (title) => {
    fileBlock = node("div", "diff-file");
    if (multi > 1) {
      const head = node("div", "diff-file-head");
      head.append(node("span", "fpath", title));
      fileBlock.append(head);
    }
    frag.append(fileBlock);
    meta = { adds: 0, dels: 0 };
  };
  const needFile = (title) => { if (!fileBlock) startFile(title); return fileBlock; };

  /* One row. Two gutter columns so you can read "line 305 became 305–307" without counting, and the
     code itself in a scrolling block: a 2000-character minified line must scroll inside its own row
     rather than widen the pane and push every other line sideways. */
  const row = (kind, mark, gutterOld, gutterNew, content) => {
    if (!fileBlock) startFile("");
    if (shown >= cap) { if (cut.at < 0) cut.at = shown; i++; return; }
    shown++;
    const r = node("div", "dline " + kind);
    const g = node("span", "dgutter");
    g.append(node("span", "dl", gutterOld === null ? "" : String(gutterOld)));
    g.append(node("span", "dl", gutterNew === null ? "" : String(gutterNew)));
    r.append(g);
    r.append(node("span", "dmark", mark));
    r.append(node("span", "dtext", content));
    fileBlock.append(r);
    i++;
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith("diff --git ")) {
      const b = line.match(/ b\/(.*)$/);
      startFile(b ? b[1] : line.slice(11));
      i++;
      continue;
    }
    // `index 4cb29ea..b4df491 100644` is the one header that tells the human nothing: the file is
    // already named above, and a pair of content hashes is git's own bookkeeping. Known, and skipped
    // on purpose — unlike an unknown line, which is always shown rather than silently dropped.
    if (fileBlock && /^index /.test(line)) { i++; continue; }
    if (fileBlock && /^(new file mode|deleted file mode|old mode|new mode|similarity index|rename from|rename to|copy from|copy to|ACL mode) /.test(line)) {
      // "old mode 100644 / new mode 100755" is the whole of a chmod: one honest line about a
      // permission bit, and emphatically not a line of code that was removed and then added.
      // git writes them as two lines, so the second one is read here rather than painted alone.
      const pair = line.startsWith("old mode") && /^new mode /.test(lines[i + 1] || "") ? lines[i + 1] : "";
      fileBlock.append(node("div", "dmeta", patchMetaLine(line, pair)));
      i += pair ? 2 : 1;
      continue;
    }
    if (fileBlock && line.startsWith("Binary files ")) {
      fileBlock.append(node("div", "dbinary", "a binary file changed — there is no text to show"));
      i++;
      continue;
    }
    if (fileBlock && /^(--- |\+\+\+ )/.test(line)) { i++; continue; } // the header already named the file

    const hunk = line.match(/^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
    if (hunk) {
      if (!fileBlock) startFile("(patch)");
      if (shown >= cap) { if (cut.at < 0) cut.at = shown; break; }
      const oStart = Number(hunk[1]), oLen = Number(hunk[2] ?? 1);
      const nStart = Number(hunk[3]), nLen = Number(hunk[4] ?? 1);
      const span = (at, len) => (len > 1 ? `${at}–${at + len - 1}` : `${at}`);
      // a whole-file hunk should not read like a line range in a file you have to go find
      const where = oLen === 0 ? `removed, was lines ${span(oStart, 1)}`
        : nLen === 0 ? `removed, lines ${span(oStart, oLen)}`
        : nStart === 1 && oStart === 0 ? `lines 1–${nLen}`
        : `lines ${span(oStart, oLen)} → ${span(nStart, nLen)}`;
      const band = node("div", "dhunk");
      band.append(node("span", "h-where", where));
      const ctx = (hunk[5] || "").trim();
      if (ctx) band.append(node("span", "h-fn", ctx));
      fileBlock.append(band);
      oldLn = oStart; newLn = nStart;
      i++;
      continue;
    }

    if (line === "\\ No newline at end of file") {
      const prev = fileBlock?.lastElementChild;
      if (prev?.classList.contains("dline")) prev.append(node("span", "dnoeol", " ⏎ no newline at end of file"));
      i++;
      continue;
    }
    if (line.startsWith("\\")) { i++; continue; } // any other "\" marker belongs to the line above

    if (line[0] === "+" && fileBlock) { meta.adds++; row("add", "+", null, newLn++, line.slice(1)); continue; }
    if (line[0] === "-" && fileBlock) { meta.dels++; row("del", "−", oldLn++, null, line.slice(1)); continue; }
    if (fileBlock && (line[0] === " " || line === "")) { row("ctx", "", oldLn++, newLn++, line.slice(1)); continue; }

    // anything else: text we do not have a rule for. Shown, as context, never dropped — a renderer
    // that silently discards a format it does not know is how a diff starts lying.
    if (fileBlock) row("ctx", "", null, null, line); else if (line.trim()) frag.append(node("div", "dmeta", line));
    i++;
  }

  if (!fileBlock) frag.append(node("div", "dempty", "the last commit and the working tree are identical for this file"));
  if (cut.at >= 0) frag.append(patchCutRow(cut.at, opts));
  return frag;
}

/* Mode changes and renames, said once in human words, with git's own line kept in the tooltip —
   this is a patch, and someone reading it may want the git that wrote it. */
function countFiles(lines) {
  let n = 0;
  for (const l of lines) if (l.startsWith("diff --git ")) n++;
  return n || 1;
}

function patchMetaLine(line, next = "") {
  const raw = (say) => `${say} · ${line}${next ? " " + next : ""}`;
  if (line.startsWith("new file mode")) return raw("a new file");
  if (line.startsWith("deleted file mode")) return raw("deleted");
  if (line.startsWith("old mode")) {
    const m = (next || line).match(/new mode (\d+)/);
    return raw(m && /[1357]$/.test(m[1].slice(-3)) ? "made executable" : "only the file mode changed");
  }
  if (line.startsWith("similarity index")) return line;
  if (line.startsWith("rename from")) return `renamed from ${line.slice(12)}`;
  if (line.startsWith("rename to")) return `renamed to ${line.slice(10)}`;
  if (line.startsWith("copy from")) return `copied from ${line.slice(10)}`;
  if (line.startsWith("copy to")) return `copied to ${line.slice(8)}`;
  return line;
}

function patchCutRow(at, opts) {
  const b = document.createElement("div");
  b.className = "dcut";
  b.textContent = `… ${at.toLocaleString()} more lines of this patch`;
  if (opts.onShowMore) {
    const btn = document.createElement("button");
    btn.className = "ghost";
    btn.type = "button";
    btn.textContent = "show them";
    btn.addEventListener("click", opts.onShowMore);
    b.append(btn);
  }
  return b;
}

return patchToDom;
})();
