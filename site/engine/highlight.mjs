// A small syntax highlighter for the handful of languages this project's docs actually use.
//
// It is deliberately conservative: text is escaped first and only wrapped in spans, so a rule that
// guesses wrong produces a wrong colour and never broken markup. Unknown languages are left as plain
// escaped text, which is the honest failure.

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const span = (cls, text) => `<span class="tok-${cls}">${esc(text)}</span>`;

const SHELL = new Set([
  "git", "npm", "npx", "node", "cd", "ls", "cp", "mv", "rm", "mkdir", "open", "curl", "codesign",
  "xattr", "spctl", "hdiutil", "xcrun", "xcode-select", "brew", "python3", "bash", "sh", "chmod",
  "cat", "echo", "export", "xcodebuild", "defaults", "pbcopy", "caffeinate", "sw_vers", "uname",
]);

const JS_KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "import", "export",
  "from", "new", "class", "async", "await", "try", "catch", "finally", "throw", "typeof", "instanceof",
  "of", "in", "null", "undefined", "true", "false", "this", "switch", "case", "break", "continue",
  "default", "delete", "void", "yield", "static", "get", "set", "extends", "super",
]);

const YAML_BOOLS = new Set(["true", "false", "null", "yes", "no", "on", "off"]);

function bashLine(line) {
  // Comment: a `#` at the start of a word, not inside a string. Strings are handled below, before it.
  const out = [];
  let i = 0;
  let firstWord = true;
  const push = (s) => out.push(s);

  while (i < line.length) {
    const rest = line.slice(i);
    const ch = line[i];

    if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      push(span("comment", rest));
      break;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const end = rest.indexOf(ch, 1);
      const text = end < 0 ? rest : rest.slice(0, end + 1);
      push(span("string", text));
      i += text.length;
      firstWord = false;
      continue;
    }
    if (rest.startsWith("$(") || rest.startsWith("${")) {
      const close = rest[1] === "(" ? ")" : "}";
      const end = rest.indexOf(close, 2);
      const text = end < 0 ? rest : rest.slice(0, end + 1);
      push(span("var", text));
      i += text.length;
      firstWord = false;
      continue;
    }
    if (ch === "$" && /[A-Za-z_]/.test(line[i + 1] || "")) {
      const m = rest.match(/^\$[A-Za-z_][A-Za-z0-9_]*/);
      push(span("var", m[0]));
      i += m[0].length;
      firstWord = false;
      continue;
    }
    if (/^--?[A-Za-z][\w-]*/.test(rest)) {
      const m = rest.match(/^--?[A-Za-z][\w-]*/);
      push(span("flag", m[0]));
      i += m[0].length;
      firstWord = false;
      continue;
    }
    if (/^\d+(\.\d+)?\b/.test(rest) && /[\s=:]$/.test(line[i - 1] || " ")) {
      const m = rest.match(/^\d+(\.\d+)?\b/);
      push(span("num", m[0]));
      i += m[0].length;
      continue;
    }
    const word = rest.match(/^[A-Za-z][\w./-]*/);
    if (word) {
      const w = word[0];
      if (firstWord && SHELL.has(w)) push(span("cmd", w));
      else if (/^(&&|\|\|)$/.test(w)) push(span("op", w));
      else if (w.startsWith("-")) push(span("flag", w));
      else if (w.includes("/") && !w.startsWith("http")) push(span("path", w));
      else push(esc(w));
      i += w.length;
      firstWord = false;
      continue;
    }
    if (/^[|&;<>]/.test(rest)) {
      push(span("op", ch));
      i += 1;
      firstWord = ch === "|" || ch === ";" || ch === "&";
      continue;
    }
    push(esc(ch));
    i += 1;
  }
  return out.join("");
}

function jsonLine(line) {
  let out = "";
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    const ch = line[i];
    const str = rest.match(/^"(?:[^"\\]|\\.)*"/);
    if (str) {
      const after = rest.slice(str[0].length);
      if (/^\s*:/.test(after)) out += span("key", str[0]);
      else out += span("string", str[0]);
      i += str[0].length;
      continue;
    }
    const num = rest.match(/^-?\d+(\.\d+)?([eE][+-]?\d+)?/);
    if (num) {
      out += span("num", num[0]);
      i += num[0].length;
      continue;
    }
    const word = rest.match(/^(true|false|null)\b/);
    if (word) {
      out += span("kw", word[0]);
      i += word[0].length;
      continue;
    }
    out += esc(ch);
    i += 1;
  }
  return out;
}

function jsLine(line) {
  let out = "";
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    if (rest.startsWith("//")) {
      out += span("comment", rest);
      break;
    }
    if (rest.startsWith("/*")) {
      const end = rest.indexOf("*/", 2);
      const text = end < 0 ? rest : rest.slice(0, end + 2);
      out += span("comment", text);
      i += text.length;
      continue;
    }
    const str = rest.match(/^(['"`])(?:\\.|(?!\1)[^\\])*\1?/);
    if (str) {
      out += span("string", str[0]);
      i += str[0].length;
      continue;
    }
    const word = rest.match(/^[A-Za-z_$][\w$]*/);
    if (word) {
      out += JS_KEYWORDS.has(word[0]) ? span("kw", word[0]) : esc(word[0]);
      i += word[0].length;
      continue;
    }
    const num = rest.match(/^\d+(\.\d+)?/);
    if (num) {
      out += span("num", num[0]);
      i += num[0].length;
      continue;
    }
    out += esc(line[i]);
    i += 1;
  }
  return out;
}

function yamlLine(line) {
  const commentAt = line.search(/(^|\s)#/);
  const head = commentAt >= 0 ? line.slice(0, commentAt) : line;
  const comment = commentAt >= 0 ? line.slice(commentAt) : "";
  let out = "";
  let rest = head;
  const key = rest.match(/^(\s*(?:-\s+)?)([\w.-]+)(:)(\s*)(.*)$/);
  if (key) {
    out += esc(key[1]) + span("key", key[2]) + esc(key[3]) + esc(key[4]);
    rest = key[5];
  }
  const value = rest.match(/^(['"])(.*)\1$/);
  if (value) out += span("string", rest);
  else if (YAML_BOOLS.has(rest.trim().toLowerCase())) out += span("kw", rest);
  else if (/^-?\d+(\.\d+)?$/.test(rest.trim())) out += span("num", rest);
  else out += esc(rest);
  if (comment) out += span("comment", comment);
  return out;
}

function diffLines(code) {
  return code
    .split("\n")
    .map((line) => {
      if (/^(diff --git|index |--- |\+\+\+ )/.test(line)) return span("meta", line);
      if (line.startsWith("@@")) return span("meta", line);
      if (line.startsWith("+")) return span("add", line);
      if (line.startsWith("-")) return span("del", line);
      return esc(line);
    })
    .join("\n");
}

export function highlight(code, lang = "") {
  const l = String(lang || "").toLowerCase();
  if (["bash", "sh", "shell", "zsh", "console", "shell-session"].includes(l)) {
    return code.split("\n").map(bashLine).join("\n");
  }
  if (l === "json" || l === "jsonc") return code.split("\n").map(jsonLine).join("\n");
  if (["js", "javascript", "mjs", "cjs", "ts", "typescript"].includes(l)) {
    return code.split("\n").map(jsLine).join("\n");
  }
  if (["yaml", "yml"].includes(l)) return code.split("\n").map(yamlLine).join("\n");
  if (l === "diff" || l === "patch") return diffLines(code);
  if (l === "http") {
    return code
      .split("\n")
      .map((line) => {
        const m = line.match(/^([A-Z]{3,7})\s+(.*)$/);
        if (m) return `${span("kw", m[1])} ${span("path", m[2])}`;
        const h = line.match(/^([\w-]+):\s*(.*)$/);
        if (h) return `${span("key", h[1])}: ${esc(h[2])}`;
        return esc(line);
      })
      .join("\n");
  }
  return esc(code);
}