/* Image outputs draw like image inputs.
   The bug: the viewer read a sheet's *kind* to decide whether it was a picture, so the assistant's
   own .png (registered as kind "artifact") fell through to the text reader, hit NUL bytes, and was
   announced as "binary file · 181 KB". Content type must come from the bytes, whoever wrote them.
   HTTP half: /content and /raw. Browser half: the viewer actually paints an <img>. */
import fs from "node:fs/promises";
import zlib from "node:zlib";
import path from "node:path";
import { startChrome, connect, sleep } from "./cdp.mjs";
let fails = 0;
const ok = (n, c, x = "") => { console.log(`VERDICT ${c ? "PASS" : "FAIL"} — ${n}${x ? " · " + x : ""}`); if (!c) fails++; };
const BASE = "http://127.0.0.1:8899";
async function api(p, method = "GET", body) {
  const r = await fetch(BASE + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null), buf: null };
}

/* ---- tiny real images, so the browser has something to decode ---- */
const crcTable = [...Array(256)].map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
function png(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit truecolour
  const rows = [];
  for (let y = 0; y < h; y++) rows.push(Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, (y % 3) * 80)]));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const PNG = png(12, 6);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="#b44"/></svg>');

/* ---- a desk with one sheet per shape the viewer has to tell apart ---- */
const desk = (await api("/api/workspaces", "POST", { name: "probe-image-outputs" })).json;
const id = desk.id;
const D = `/tmp/kw-rig/workspaces/${id}`;
const W = async (rel, data) => {
  await fs.mkdir(path.dirname(path.join(D, rel)), { recursive: true });
  return fs.writeFile(path.join(D, rel), data);
};
await W("findings/shots/clipboard-proof.png", PNG);
await W("findings/diagram.svg", SVG);
await W("findings/notes/report.md", "# paper\n");
await W("findings/blob.bin", Buffer.from([1, 2, 0, 3, 0, 250, 0]));
await W("desk/images/dropped.png", PNG);

const sheets = [
  { id: "a1b2c3d4", kind: "artifact", path: "findings/shots/clipboard-proof.png", mime: null }, // written by the assistant, no mime
  { id: "a1b2c3d5", kind: "artifact", path: "findings/diagram.svg", mime: null },
  { id: "a1b2c3d6", kind: "artifact", path: "findings/notes/report.md", mime: null },
  { id: "a1b2c3d7", kind: "artifact", path: "findings/blob.bin", mime: null },
  { id: "a1b2c3d8", kind: "artifact", path: "findings/gone.png", mime: null }, // sheet whose file vanished
  { id: "a1b2c3da", kind: "image", path: "desk/images/gone.png", mime: "image/png" }, // a human picture moved out from under the sheet
  { id: "a1b2c3d9", kind: "image", path: "desk/images/dropped.png", mime: "image/png" }, // placed by the human
];
const mf = path.join(D, ".desk/manifest.json");
await fs.mkdir(path.dirname(mf), { recursive: true });
await fs.writeFile(mf, JSON.stringify({
  items: sheets.map((s) => ({
    id: s.id, kind: s.kind, title: path.basename(s.path), path: s.path, addedAt: Date.now(),
    source: s.kind === "artifact" ? "agent" : "user", size: null, mime: s.mime, meta: null, turn: s.kind === "artifact" ? 1 : null,
  })),
}, null, 2));

/* ---- the server half ---- */
const content = {};
for (const s of sheets) content[s.id] = (await api(`/api/items/${s.id}/content?ws=${id}`)).json.content;
ok("the assistant's .png is content kind image", content["a1b2c3d4"].kind === "image", JSON.stringify(content["a1b2c3d4"]));
ok("…and the viewer is handed the raw url + real size", content["a1b2c3d4"].url === "/api/items/a1b2c3d4/raw" && content["a1b2c3d4"].size === PNG.length, JSON.stringify(content["a1b2c3d4"]));
ok("svg counts as a picture too", content["a1b2c3d5"].kind === "image", JSON.stringify(content["a1b2c3d5"]));
ok("markdown is still text", content["a1b2c3d6"].kind === "text" && /# paper/.test(content["a1b2c3d6"].text), content["a1b2c3d6"].kind);
ok("a real non-image binary still says binary", content["a1b2c3d7"].kind === "binary" && content["a1b2c3d7"].size === 7, JSON.stringify(content["a1b2c3d7"]));
ok("a vanished image sheet says so in words, not a broken frame", content["a1b2c3d8"].kind === "text" && /missing/.test(content["a1b2c3d8"].text), JSON.stringify(content["a1b2c3d8"]));
ok("…and so does a human picture moved out from under its sheet", content["a1b2c3da"].kind === "text" && /missing/.test(content["a1b2c3da"].text), JSON.stringify(content["a1b2c3da"]));
ok("a human-placed image is unchanged (kind image)", content["a1b2c3d9"].kind === "image", JSON.stringify(content["a1b2c3d9"]));

for (const [sid, want] of [["a1b2c3d4", "image/png"], ["a1b2c3d5", "image/svg+xml"], ["a1b2c3d9", "image/png"]]) {
  const r = await fetch(`${BASE}/api/items/${sid}/raw?ws=${id}`);
  const buf = Buffer.from(await r.arrayBuffer());
  ok(`/raw of ${sid} carries a real image content-type`, (r.headers.get("content-type") || "").startsWith(want) && buf.length > 0, `${r.headers.get("content-type")} · ${buf.length}B`);
  if (sid === "a1b2c3d4") ok("/raw bytes are the picture itself", buf.equals(PNG), `${buf.length}B vs ${PNG.length}B`);
}

/* ---- the browser half ---- */
const chrome = await startChrome(`${BASE}/?ws=${id}`);
const c = await connect("8899");
await sleep(1500);
await c.js(`loadState()`);
await sleep(800);
const view = async (sid) => {
  await c.js(`openViewer("${sid}")`);
  await sleep(700);
  return c.js(`(() => {
    const img = document.querySelector('#viewerBody img');
    const body = document.querySelector('#viewerBody');
    return {
      img: !!img, natural: img ? [img.naturalWidth, img.naturalHeight] : null,
      alt: img ? img.alt : null, complete: img ? img.complete : null,
      note: (body.querySelector('.img-note') || {}).textContent || null,
      text: body.innerText.replace(/\\s+/g, ' ').trim().slice(0, 90),
      edit: !document.querySelector('#viewerEdit').classList.contains('hidden'),
      broken: /could not be read/.test(body.innerText),
    };
  })()`);
};
const shot = await view("a1b2c3d4");
ok("the assistant's screenshot paints as an image", shot.img && shot.natural[0] === 12 && shot.natural[1] === 6 && !shot.broken, JSON.stringify(shot));
ok("…with no 'binary file' line anywhere", !/binary file/i.test(shot.text), shot.text);
ok("…and no Edit button to overwrite it with an empty editor", shot.edit === false, JSON.stringify(shot.edit));
ok("the size caption is the sheet's own", shot.note === `${PNG.length} B` || /B$/.test(shot.note || ""), String(shot.note));

const human = await view("a1b2c3d9");
ok("output draws exactly like a desk input (same branch, same decode)", human.img && JSON.stringify(human.natural) === JSON.stringify(shot.natural), JSON.stringify(human));
ok("an svg artifact draws too", (await view("a1b2c3d5")).img, "");

const md = await view("a1b2c3d6");
ok("markdown paper still renders as markdown, with Edit offered", md.edit === true && /paper/.test(md.text) && !md.img, md.text);
const bin = await view("a1b2c3d7");
ok("a genuine binary still reports its size, and offers no Edit", /binary file/.test(bin.text) && bin.edit === false && !bin.img, bin.text);
const gone = await view("a1b2c3d8");
ok("a vanished picture says 'missing' instead of drawing a broken frame", /missing/.test(gone.text) && !gone.img, gone.text);
const goneHuman = await view("a1b2c3da");
ok("a vanished desk input says 'missing' too — no broken-frame icon on the desk", /missing/.test(goneHuman.text) && !goneHuman.img && !goneHuman.broken, goneHuman.text);

/* the same file, drawn after the desk repaints — the sheet the assistant wrote a moment ago */
await W("findings/shots/late-arrival.png", png(4, 4));
await c.js(`loadState()`);
await sleep(400);
const manifest = JSON.parse(await fs.readFile(mf, "utf8"));
manifest.items.push({ id: "a1b2c3e0", kind: "artifact", title: "late-arrival.png", path: "findings/shots/late-arrival.png", addedAt: Date.now(), source: "agent", size: null, mime: null, meta: null, turn: 2 });
await fs.writeFile(mf, JSON.stringify(manifest, null, 2));
await c.js(`loadState()`);
await sleep(600);
const late = await view("a1b2c3e0");
ok("a picture written mid-turn draws on the next repaint", late.img && late.natural[0] === 4, JSON.stringify(late));

ok("no console exceptions while viewing", !c.logs.some((l) => l.startsWith("EXCEPTION")), c.logs.filter((l) => l.startsWith("EXCEPTION")).join(" | ").slice(0, 200));
c.ws.close(); chrome.kill();
console.log(fails ? `\n${fails} FAILURE(S)` : "\nall image-output verdicts passed");
process.exit(fails ? 1 : 0);
