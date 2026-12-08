#!/usr/bin/env node
// Serve the built documentation site at http://127.0.0.1:4173 for a look before publishing.
//
//   npm run site:serve          (build first: npm run site:build)
//
// It is a plain static file server because the site is a plain folder of files. Directory URLs serve
// their index.html, a missing path serves 404.html with a 404 status, and nothing is cached, so a
// rebuild is visible on the next reload.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../site/dist");
const PORT = Number(process.env.PORT || 4173);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

if (!fs.existsSync(path.join(ROOT, "index.html"))) {
  console.error("site/dist/ is empty — run `npm run site:build` first.");
  process.exit(1);
}

function send(res, status, body, type) {
  res.writeHead(status, {
    "content-type": type || "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  if (body === undefined) res.end();
  else res.end(body);
}

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    return send(res, 400, "bad request");
  }

  let file = path.join(ROOT, path.normalize(pathname));
  if (!file.startsWith(ROOT)) return send(res, 403, "outside the site");

  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!fs.existsSync(file) && fs.existsSync(`${file}.html`)) file = `${file}.html`;

  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    const notFound = path.join(ROOT, "404.html");
    if (fs.existsSync(notFound)) return send(res, 404, fs.readFileSync(notFound), TYPES[".html"]);
    return send(res, 404, "not found");
  }

  const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
  send(res, 200, fs.readFileSync(file), type);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`docs site  →  http://127.0.0.1:${PORT}`);
  console.log(`serving    ${path.relative(process.cwd(), ROOT) || "."}`);
  console.log("ctrl-c to stop");
});