// The Markdown renderer the documentation site is built with.
//
// It is small on purpose. The docs are the app's own prose — headings, paragraphs, fenced commands,
// tables, quotes, lists — and that is the whole grammar this file implements. HTML in the source is
// escaped rather than trusted: a documentation build has no reason to execute what it reads.
//
// `render()` returns `{ html, headings, text }`. `headings` feeds the "on this page" rail and the
// search index; `text` is the bare prose the search index searches.

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const CALLOUTS = {
  note: ["Note", "note"],
  tip: ["Tip", "tip"],
  important: ["Important", "important"],
  warning: ["Warning", "warning"],
  caution: ["Caution", "caution"],
};

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~]/g, "")
    .replace(/&[a-z]+;/g, " ")
    .replace(/[^a-z0-9\u00c0-\u024f\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function inlineText(src) {
  return String(src)
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_~]{1,3}/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function renderInline(src, ctx) {
  const stash = [];
  const keep = (html) => {
    stash.push(html);
    return `\u0000${stash.length - 1}\u0000`;
  };

  // Autolinks first, on the raw text, so the angle brackets survive as a link rather than as text.
  let s = String(src).replace(/<((?:https?|mailto):[^>\s]+)>/g, (_, href) =>
    keep(`<a href="${esc(href)}"${/^https?:/.test(href) ? ' target="_blank" rel="noopener"' : ""}>${esc(href)}</a>`),
  );

  s = esc(s);

  // Code spans are stashed before anything else, so their contents are never read as emphasis.
  s = s.replace(/`([^`]+)`/g, (_, code) => keep(`<code>${code}</code>`));

  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, alt, srcAttr, title) => {
    const resolved = ctx.resolveImage ? ctx.resolveImage(srcAttr) : srcAttr;
    const t = title ? ` title="${esc(title)}"` : "";
    return keep(
      `<a class="zoom" href="${esc(resolved)}" aria-label="Open this image larger: ${esc(alt || "image")}">` +
        `<img src="${esc(resolved)}" alt="${esc(alt)}"${t} loading="lazy" decoding="async" /></a>`,
    );
  });

  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, text, href, title) => {
    const link = ctx.resolveLink ? ctx.resolveLink(href) : { href };
    const external = link.external ? ' target="_blank" rel="noopener"' : "";
    const t = title ? ` title="${esc(title)}"` : "";
    const arrow = link.external ? '<span class="ext" aria-hidden="true">↗</span>' : "";
    return keep(`<a href="${esc(link.href)}"${external}${t}>${text}${arrow}</a>`);
  });

  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[\s(])__([^_]+)__(?=$|[\s).,!?;:])/g, "$1<strong>$2</strong>");
  s = s.replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=$|[\s).,!?;:])/g, "$1<em>$2</em>");
  s = s.replace(/(^|[\s(])_([^_\s][^_]*)_(?=$|[\s).,!?;:])/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");

  // Two trailing spaces are a hard break; the renderer already joined lines with a marker.
  s = s.replace(/\u0001/g, "<br />");

  return s.replace(/\u0000(\d+)\u0000/g, (_, n) => stash[+n]);
}

function indentOf(line) {
  const m = line.match(/^(\s*)/);
  return m[1].replace(/\t/g, "  ").length;
}

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const isList = (line) => LIST_RE.test(line);

function isBlockStart(line) {
  const t = line.trim();
  if (!t) return true;
  if (/^#{1,6}\s+/.test(t)) return true;
  if (/^(```|~~~)/.test(t)) return true;
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) return true;
  if (/^>\s?/.test(t)) return true;
  if (isList(t)) return true;
  return false;
}

function tableAt(lines, i) {
  if (i + 1 >= lines.length) return null;
  const head = lines[i];
  const sep = lines[i + 1];
  if (!head.includes("|") || !/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(sep)) return null;
  const splitRow = (line) => {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
    const cells = [];
    let cur = "";
    for (let k = 0; k < s.length; k++) {
      if (s[k] === "\\" && s[k + 1] === "|") {
        cur += "|";
        k++;
      } else if (s[k] === "|") {
        cells.push(cur.trim());
        cur = "";
      } else cur += s[k];
    }
    cells.push(cur.trim());
    return cells;
  };
  const aligns = splitRow(sep).map((c) => {
    const l = c.startsWith(":");
    const r = c.endsWith(":");
    return l && r ? "center" : r ? "right" : l ? "left" : "";
  });
  return { head: splitRow(head), aligns, splitRow };
}

function renderBlocks(lines, ctx, tight = false) {
  const out = [];
  let i = 0;
  const n = lines.length;

  while (i < n) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // fenced code
    const fence = line.match(/^\s*(```+|~~~+)\s*([^\s`]*)\s*$/);
    if (fence) {
      const mark = fence[1][0].repeat(3);
      const lang = fence[2] || "";
      const buf = [];
      i++;
      while (i < n && !new RegExp(`^\\s*${mark[0] === "`" ? "`" : "~"}{3,}\\s*$`).test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++; // the closing fence
      const code = buf.join("\n");
      const langAttr = lang ? ` data-lang="${esc(lang)}"` : "";
      out.push(
        `<div class="code"${langAttr}><button class="copy" type="button" aria-label="Copy this code to the clipboard"><span>Copy</span></button>` +
          `<pre><code${lang ? ` class="language-${esc(lang)}"` : ""}>${ctx.highlight(code, lang)}</code></pre></div>`,
      );
      continue;
    }

    // heading
    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      const level = h[1].length;
      const text = h[2];
      const id = ctx.uniqueId(slugify(inlineText(text)) || `section-${ctx.headings.length + 1}`);
      ctx.headings.push({ level, text: inlineText(text), id });
      out.push(
        `<h${level} id="${id}">${renderInline(text, ctx)}<a class="h-anchor" href="#${id}" aria-hidden="true" tabindex="-1">#</a></h${level}>`,
      );
      i++;
      continue;
    }

    // rule
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push("<hr />");
      i++;
      continue;
    }

    // blockquote / callout
    if (/^\s*>\s?/.test(line)) {
      const buf = [];
      while (i < n && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      let callout = null;
      const kind = buf[0] && buf[0].match(/^\[!(\w+)\]\s*(.*)$/);
      if (kind && CALLOUTS[kind[1].toLowerCase()]) {
        callout = CALLOUTS[kind[1].toLowerCase()];
        buf.shift();
        if (kind[2]) buf.unshift(kind[2]);
      }
      const inner = renderBlocks(buf, ctx);
      if (callout) {
        out.push(
          `<aside class="callout callout-${callout[1]}" role="note"><p class="callout-title">${callout[0]}</p>${inner}</aside>`,
        );
      } else {
        out.push(`<blockquote>${inner}</blockquote>`);
      }
      continue;
    }

    // table
    const table = tableAt(lines, i);
    if (table) {
      const row = (cells, tag) =>
        `<tr>${cells
          .map((c, k) => {
            const align = table.aligns[k] ? ` class="t-${table.aligns[k]}"` : "";
            return `<${tag}${align}>${renderInline(c, ctx)}</${tag}>`;
          })
          .join("")}</tr>`;
      i += 2;
      const rows = [];
      while (i < n && lines[i].includes("|") && lines[i].trim()) {
        rows.push(row(table.splitRow(lines[i]), "td"));
        i++;
      }
      out.push(
        `<div class="table-wrap"><table><thead>${row(table.head, "th")}</thead><tbody>${rows.join("")}</tbody></table></div>`,
      );
      continue;
    }

    // list
    if (isList(line)) {
      const res = renderList(lines, i, ctx);
      out.push(res.html);
      i = res.i;
      continue;
    }

    // paragraph — each line is joined with a space, because these files are hard-wrapped
    const buf = [];
    while (i < n && lines[i].trim() && !isBlockStart(lines[i])) {
      if (tableAt(lines, i)) break;
      const hard = / {2,}$/.test(lines[i]);
      buf.push(lines[i].replace(/ {2,}$/, "") + (hard ? "\u0001" : ""));
      i++;
    }

    // a paragraph that is nothing but one image becomes a figure with the alt text as its caption
    const single = buf.join("").trim();
    const figure = single.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)$/);
    if (figure && buf.length === 1) {
      const src = ctx.resolveImage ? ctx.resolveImage(figure[2]) : figure[2];
      const cap = figure[1] ? `<figcaption>${renderInline(figure[1], ctx)}</figcaption>` : "";
      out.push(
        `<figure class="shot"><a class="zoom" href="${esc(src)}" aria-label="Open this screenshot larger: ${esc(inlineText(figure[1]) || "screenshot")}">` +
          `<img src="${esc(src)}" alt="${esc(inlineText(figure[1]))}" loading="lazy" decoding="async" /></a>${cap}</figure>`,
      );
      continue;
    }

    // join first, render second: a bold clause or a link may be wrapped across two source lines
    const joined = buf.map((l) => (l.endsWith("\u0001") ? l : `${l} `)).join("").replace(/\s+$/, "");
    const html = renderInline(joined, ctx);
    out.push(tight && out.length === 0 ? html : `<p>${html}</p>`);
  }

  if (tight) {
    // a single-paragraph item loses its paragraph wrapper; anything more keeps its blocks
    if (out.length === 1 && out[0].startsWith("<p>")) return out[0].replace(/^<p>/, "").replace(/<\/p>$/, "");
  }
  return out.join("\n");
}

function renderList(lines, start, ctx) {
  const n = lines.length;
  const first = lines[start].match(LIST_RE);
  const baseIndent = first[1].length;
  const ordered = /^\d/.test(first[2]);
  const tag = ordered ? "ol" : "ul";
  const startNum = ordered ? parseInt(first[2], 10) : 1;
  let i = start;
  const items = [];

  while (i < n) {
    const line = lines[i];
    if (!line.trim()) {
      let j = i + 1;
      while (j < n && !lines[j].trim()) j++;
      if (j < n && isList(lines[j]) && indentOf(lines[j]) === baseIndent) {
        i = j;
        continue;
      }
      break;
    }
    const m = line.match(LIST_RE);
    if (!m) {
      // a lazy continuation paragraph of the last item
      if (items.length && indentOf(line) > baseIndent - 1) {
        items[items.length - 1].push(line);
        i++;
        continue;
      }
      break;
    }
    const indent = m[1].length;
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      // a nested list that began without a parent line (rare): give it to the previous item
      const sub = renderList(lines, i, ctx);
      if (items.length) items[items.length - 1].push(...sub.lines);
      i = sub.i;
      continue;
    }
    const contentIndent = m[0].length - m[3].length;
    const body = [m[3]];
    i++;
    while (i < n) {
      const next = lines[i];
      if (!next.trim()) {
        let j = i + 1;
        while (j < n && !lines[j].trim()) j++;
        if (j < n && indentOf(lines[j]) > baseIndent) {
          body.push("");
          i++;
          continue;
        }
        break;
      }
      if (indentOf(next) > baseIndent) {
        body.push(next.slice(Math.min(contentIndent, indentOf(next))));
        i++;
        continue;
      }
      if (!isList(next) && !isBlockStart(next)) {
        body.push(next);
        i++;
        continue;
      }
      break;
    }
    items.push(body);
  }

  const html = items
    .map((body) => {
      const task = body[0].match(/^\[( |x|X)\]\s+(.*)$/);
      let box = "";
      let content = body;
      if (task) {
        box = `<input type="checkbox" disabled${task[1].toLowerCase() === "x" ? " checked" : ""} /> `;
        content = [task[2], ...body.slice(1)];
      }
      return `<li${task ? ' class="task"' : ""}>${box}${renderBlocks(content, ctx, true)}</li>`;
    })
    .join("\n");

  return {
    html: `<${tag}${ordered && startNum !== 1 ? ` start="${startNum}"` : ""}>\n${html}\n</${tag}>`,
    i,
    lines: [],
  };
}

export function render(src, options = {}) {
  const ctx = {
    headings: [],
    ids: new Set(),
    highlight: options.highlight || ((code) => esc(code)),
    resolveLink: options.resolveLink,
    resolveImage: options.resolveImage,
    uniqueId(id) {
      let candidate = id || "section";
      let k = 2;
      while (this.ids.has(candidate)) candidate = `${id}-${k++}`;
      this.ids.add(candidate);
      return candidate;
    },
  };
  const lines = String(src || "").replace(/\r\n?/g, "\n").split("\n");
  const html = renderBlocks(lines, ctx);
  const text = inlineText(
    lines
      .filter((l) => !/^\s*(```|~~~)/.test(l) && !/^\s*\|/.test(l))
      .join(" "),
  );
  return { html, headings: ctx.headings, text };
}