// Tiny markdown renderer for DeskWork previews. No dependencies, safe by default:
// everything is HTML-escaped first; only patterns we generate survive.
"use strict";

function mdToHtml(src, opts) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  /* Source attribution for Marginalia: with { blocks: true } every top-level block carries
     data-s="firstLine-lastLine" (1-based, as a human counts them in the file). A selection made in
     the rendered paper is therefore only ever ambiguous within one block, which is what turns "this
     clause" back into an offset — and it costs nothing for anyone who does not ask for it.
     A blockquote is stamped as a whole and rendered without inner attribution: the recursive call
     sees dedented text, whose line numbers are not the file's, and a wrong number is worse than none. */
  const at = (a, b) => (opts && opts.blocks ? ` data-s="${a}-${b}"` : "");

  const inline = (s) => {
    s = esc(s);
    const codes = [];
    s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
    s = s.replace(/!\[([^\]]*)\]\((https?:[^)\s]+)\)/g, '<img alt="$1" src="$2" />');
    s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+|#[^)\s]*)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    s = s.replace(/\*\*\*([^*]+)\*\*\*/g, "<b><i>$1</i></b>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
    s = s.replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>");
    s = s.replace(/(^|[\s(])_([^_\s][^_]*)_(?=$|[\s).,!?])/g, "$1<i>$2</i>");
    s = s.replace(/~~([^~]+)~~/g, "<s>$1</s>");
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
    return s;
  };

  const lines = String(src || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  let para = [];
  let paraStart = -1;
  let paraEnd = -1;
  // A branch that matches a line but forgets to advance `i` would re-read it forever and
  // take the tab with it. Tripwire: no line is ever examined twice — an unhandled line
  // becomes text and we move on.
  let lastI = -1;

  const flushPara = () => {
    if (para.length) {
      out.push(`<p${at(paraStart + 1, paraEnd + 1)}>${para.map(inline).join("<br/>")}</p>`);
      para = [];
      paraStart = -1;
    }
  };

  const pushPara = (line, i) => {
    if (!para.length) paraStart = i;
    paraEnd = i;
    para.push(line);
  };

  while (i < lines.length) {
    if (i === lastI) {
      pushPara(lines[i], i);
      i++;
      continue;
    }
    lastI = i;
    const line = lines[i];

    if (/^```/.test(line)) {
      flushPara();
      const fenceStart = i;
      const lang = line.slice(3).trim();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      const fenceEnd = Math.min(i, lines.length); // the closing fence, or the end of a file that never closed one
      i++;
      out.push(`<pre${at(fenceStart + 1, fenceEnd)}><code${lang ? ` data-lang="${esc(lang)}"` : ""}>${esc(buf.join("\n"))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) {
      flushPara();
      out.push(`<h${h[1].length}${at(i + 1, i + 1)}>${inline(h[2])}</h${h[1].length}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      flushPara();
      out.push(`<hr${at(i + 1, i + 1)}/>`);
      i++;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flushPara();
      const qStart = i;
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote${at(qStart + 1, i)}>${mdToHtml(buf.join("\n"))}</blockquote>`);
      continue;
    }
    // table: header row + separator
    if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1]) && /-/.test(lines[i + 1])) {
      flushPara();
      const tStart = i;
      const cells = (row) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(
        `<div class="mdtable"${at(tStart + 1, i)}><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
      continue;
    }
    const li = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)/);
    if (li) {
      flushPara();
      const listStart = i;
      const ordered = /\d/.test(li[2]);
      const startNum = ordered ? parseInt(li[2], 10) : 1;
      // A writer wraps an item's prose onto the next line; the item is still one item.
      // Anything that opens its own block (heading, fence, rule, quote, table row, another
      // item) ends the continuation - otherwise plain text sitting under a list with no
      // blank line between would be swallowed into the last item.
      const ownBlock = (l) =>
        /^\s*$/.test(l) ||
        /^(\s*)([-*+]|\d+\.)\s+/.test(l) ||
        /^#{1,6}\s/.test(l) ||
        /^```/.test(l) ||
        /^\s*>\s?/.test(l) ||
        /^\s*\|/.test(l) ||
        /^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(l);
      const items = [];
      while (i < lines.length) {
        const m2 = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)/);
        // compare the *kind* of marker. `m2[2].match(/\d/) !== li[2].match(/\d/)` (the old
        // test) compared two fresh arrays by identity, so it was always true for an ordered
        // item: the loop broke before i++ and the outer loop spun on that line forever.
        if (!m2 || /\d/.test(m2[2]) !== ordered) break;
        let text = m2[3];
        i++;
        while (i < lines.length && !ownBlock(lines[i])) text += " " + lines[i++].trim();
        const box = text.match(/^\[( |x|X)\]\s*/);
        if (box) { text = text.slice(box[0].length); items.push({ box: box[1] !== " ", text }); }
        else items.push({ text });
        // blank lines between two items of the same kind are a loose list, not two lists
        let j = i;
        while (j < lines.length && /^\s*$/.test(lines[j])) j++;
        const mNext = j < lines.length ? lines[j].match(/^(\s*)([-*+]|\d+\.)\s+(.*)/) : null;
        if (mNext && /\d/.test(mNext[2]) === ordered) { i = j; continue; }
        break;
      }
      const tag = ordered ? "ol" : "ul";
      out.push(
        `<${tag}${ordered && startNum > 1 ? ` start="${startNum}"` : ""}${at(listStart + 1, i)}>${items
          .map((it) => `<li${it.box === undefined ? "" : ' class="task"'}>${it.box !== undefined ? `<span class="tick" data-on="${it.box ? 1 : 0}">${it.box ? "☑" : "☐"}</span>` : ""}${inline(it.text)}</li>`)
          .join("")}</${tag}>`,
      );
      continue;
    }
    if (/^\s*$/.test(line)) {
      flushPara();
      i++;
      continue;
    }
    pushPara(line, i);
    i++;
  }
  flushPara();
  return out.join("\n");
}
