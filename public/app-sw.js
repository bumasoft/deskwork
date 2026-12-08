/* DeskWork service worker — the only thing in this app that calls showNotification.
   Registered with {type:"module"} so it shares notify-core.js with the page: one file decides the
   wording, the tag and the claim key, so three tabs on one desk cannot raise three banners.

   What lives here, and why:
   • claims — one posted (or deliberately skipped) notification per (desk, need, seq), kept in
     IndexedDB so a worker restart cannot re-announce something the human already saw;
   • the nudges — the server's ladder re-presents a need that stays open, and this worker decides
     whether each rung still deserves a sound from this browser;
   • its own /api/events reader — a page is not needed to hear the desk. That is what keeps the
     worker alive to knock when every DeskWork window is closed (measured: see SPIKE S1 below);
   • whether to knock at all — the page tells this worker which desk the human is looking at, so a
     need at the desk in front of them never makes a sound.

   Click routing is unchanged in shape: `data.desk` names the desk, `data.memo`/`data.ask` the
   paper on it; a click focuses an existing DeskWork tab and tells it where to land.

   SPIKE S1 (measured 2026-09-04, this machine, headless Chrome over CDP) —
   `tools/probe/sw-keepalive-probe.mjs` closes every page and then asks the ledger for a desk.
   Outcome is written at the bottom of findings/notification-delivery-implementation.md.

   Manual escape hatch when an argument is about whether macOS swallowed a banner:
     log show --style compact --last 5m --predicate 'process == "usernoted"' | grep -E "Delivering|Presenting" */
/* The address this worker is registered at. It is deliberately its own: a service-worker
   registration keeps the *type* it was first registered with, and DeskWork registered `/sw.js` as a
   plain script before this file shared notify-core.js — a module worker born at that address would
   have to be unregistered first, in the right order, on every machine that had the old app open.
   A new address cannot inherit that. app.js puts the old one out of its misery on the way past. */
import {
  CATCHUP_CAP, CLAIM_TTL, tagFor, catchupTag, claimKeyFor,
  titleFor, bodyFor, optionsFor, isQuiet, oldestFirst, NEED_LABEL,
} from "./notify-core.js";

let workerPrefs = null; // {priv, muted} as the last DeskWork window told us; null until one speaks
const present = new Map(); // clientId -> {desk, visible, focused}: which desk the human is looking at
const claims = new Map(); // claimKey -> at; hydrated from IndexedDB on activate
let claimsReady = null; // one IDB read shared by everyone
const bornAt = Date.now(); // which worker instance answered, for the day the answers disagree
let streamStop = false;

/* ---------------- claims: one announcement per need, however many ears heard it ------------- */
function claimsDB() {
  return new Promise((res, rej) => {
    const rq = indexedDB.open("deskwork-notify", 2);
    rq.onupgradeneeded = () => {
      if (!rq.result.objectStoreNames.contains("claims")) rq.result.createObjectStore("claims");
      if (!rq.result.objectStoreNames.contains("kv")) rq.result.createObjectStore("kv");
    };
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
const idbPut = (store, value, key) =>
  claimsDB().then((db) => new Promise((res) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(value, key);
    tx.oncomplete = tx.onerror = res;
  }));
const idbGet = (store, key) =>
  claimsDB().then((db) => new Promise((res) => {
    const rq = db.transaction(store).objectStore(store).get(key);
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => res(null);
  }));
async function hydrateClaims() {
  if (claimsReady) return claimsReady;
  claimsReady = (async () => {
    workerPrefs = (await idbGet("kv", "prefs").catch(() => null)) || workerPrefs;
    try {
      const db = await claimsDB();
      const all = await new Promise((res, rej) => {
        const rq = db.transaction("claims").objectStore("claims").getAll();
        rq.onsuccess = () => res(rq.result || []);
        rq.onerror = () => rej(rq.error);
      });
      const now = Date.now();
      for (const row of all) if (row && row.key && now - (row.at || 0) < CLAIM_TTL) claims.set(row.key, row.at);
    } catch { /* a claim store we cannot read must not silence the desk — claims fall back to memory */ }
    return true;
  })();
  return claimsReady;
}
/* Checked and written synchronously: two tabs asking at once is exactly the race this file exists
   to lose gracefully. The IndexedDB copy is only what survives a worker restart. */
function claim(key) {
  if (claims.has(key)) return false;
  const at = Date.now();
  claims.set(key, at);
  idbPut("claims", { key, at }, key).catch(() => {});
  return true;
}
function claimedKeys() {
  return [...claims.entries()].map(([key, at]) => ({ key, at }));
}
/* Every tab mirrors what the worker has announced (localStorage is where a human — or a probe —
   can read it), so catch-up after a reload cannot repeat a banner another tab already raised. */
function broadcastClaims() {
  const msg = { type: "claims", claims: claimedKeys() };
  self.clients.matchAll({ type: "window", includeUncontrolled: true })
    .then((list) => { for (const c of list) { try { c.postMessage(msg); } catch {} } })
    .catch(() => {});
}

/* ---------------- who is looking where ---------------- */
async function humanIsLooking(ws) {
  if (!ws) return false;
  let alive;
  try {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    alive = new Set(list.map((c) => c.id));
  } catch { alive = null; }
  for (const [id, p] of present) if (alive && !alive.has(id)) present.delete(id); // a tab that closed said nothing on the way out
  for (const p of present.values()) if (p.desk === ws && p.visible && p.focused) return true;
  return false;
}

function knockState() {
  if (!("Notification" in self)) return { ok: false, why: "this browser cannot show notifications" };
  if (Notification.permission !== "granted") return { ok: false, why: `permission: ${Notification.permission}` };
  if (workerPrefs === null) return { ok: false, why: "no DeskWork window has told me its preferences" };
  if (isQuiet(workerPrefs)) return { ok: false, why: "muted in Settings" };
  return { ok: true, priv: !!workerPrefs.priv };
}

async function report(payload) {
  try {
    await apiFetch("/api/notify/ping", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "sw", ...payload, ua: navigator.userAgent }),
    });
  } catch { /* the log is diagnostics; losing it must never lose a knock */ }
}

/* ---------------- the one place a banner is born ---------------- */
async function post(rec, name, opts = {}) {
  const state = knockState();
  if (!state.ok) return { posted: false, why: state.why };
  const options = optionsFor(rec, name, { ...opts, priv: opts.priv ?? state.priv });
  try {
    await self.registration.showNotification(titleFor(rec, name), options);
  } catch (e) {
    await report({ outcome: "throw", why: String(e && e.message || e), ws: rec.ws, need: rec.need, seq: rec.seq });
    return { posted: false, why: `showNotification threw: ${String(e && e.message || e)}` };
  }
  let verified = false;
  try {
    const live = await self.registration.getNotifications({ tag: options.tag });
    verified = (live || []).length > 0;
  } catch { /* getNotifications is a courtesy; the banner is already out */ }
  await report({
    /* "verified" here only means Chrome still lists the notification — which stays true when macOS
       has decided not to show it. Saying "verified" would be a claim about the screen, and this
       process has never seen the screen. */
    outcome: verified ? "posted+listed" : "posted", why: verified ? "Chrome lists it; only macOS knows it was shown" : "not confirmed visible",
    ws: rec.ws, need: rec.need, seq: rec.seq, perm: Notification.permission, priv: !!state.priv,
  });
  return { posted: true, verified };
}

/* The ladder itself is the server's to keep (see ATTENTION_LADDER in server/agent.js: a reminder
   whose timer lives in a service worker is a reminder Chrome can cancel by being bored). What is
   decided here is only whether a rung deserves a sound from *this* browser: the human may be
   looking at that desk right now, and this is the one place that knows. */
function nudgeKey(rec) {
  return `${claimKeyFor(rec.ws, rec.need, rec.seq ?? 0)}|rung${rec.rung ?? 0}`;
}

async function handleNudge(rec) {
  if (!rec || !rec.ws || !rec.need) return { posted: false, why: "not a nudge" };
  await hydrateClaims();
  const state = knockState();
  if (!state.ok) return { posted: false, why: state.why };
  if (await humanIsLooking(rec.ws)) return { posted: false, why: "you are looking at that desk" };
  if (!claim(nudgeKey(rec))) return { posted: false, why: "this rung was already knocked" };
  broadcastClaims();
  const out = await post(rec, await deskName(rec.ws), { renotify: true, silent: true });
  if (out.posted) self.clients.matchAll({ type: "window" }).then((l) => { for (const c of l) { try { c.postMessage({ type: "nudged", ws: rec.ws, rung: rec.rung }); } catch {} } }).catch(() => {});
  return out;
}

/* ---------------- what the page and the stream both ask for ---------------- */
async function deskName(ws) {
  try {
    const boot = await (await apiFetch("/api/attention")).json();
    const d = (boot.desks || []).find((x) => x.id === ws);
    return d?.name || "a desk";
  } catch { return "a desk"; }
}

async function handleAttention(rec, { name = null, force = false } = {}) {
  if (!rec || !rec.need || (!rec.ws && rec.need !== "test")) return { posted: false, why: "not a need" };
  await hydrateClaims();
  const who = name || (await deskName(rec.ws));
  const key = claimKeyFor(rec.ws, rec.need, rec.seq ?? 0);
  const state = knockState();
  if (!force && !state.ok) {
    await report({ outcome: "not attempted", why: state.why, ws: rec.ws, need: rec.need, seq: rec.seq, perm: "Notification" in self ? Notification.permission : "unsupported" });
    return { posted: false, why: state.why };
  }
  if (!force && await humanIsLooking(rec.ws)) {
    claim(key); // the human is looking at that desk right now: seen, not owed
    broadcastClaims();
    await report({ outcome: "skipped", why: "the human was looking at that desk", ws: rec.ws, need: rec.need, seq: rec.seq });
    return { posted: false, why: "you were looking at that desk", key };
  }
  /* Gate before claiming, for a real need: one that is marked "announced" while nothing could be
     posted — permission not given, the worker not told its preferences — is a need the human never
     hears about. It stays unclaimed and is said the next time round. (A test knock is forced and
     claims nothing; the human is waiting for an answer about right now.) */
  if (!force) {
    const ready = knockState();
    if (!ready.ok) { await report({ outcome: "held", why: ready.why, ws: rec.ws, need: rec.need, seq: rec.seq }); return { posted: false, why: ready.why, key }; }
  }
  if (!force && !claim(key)) return { posted: false, why: "already announced", key };
  broadcastClaims();
  return { ...(await post(rec, who, force ? { priv: state.ok ? state.priv : true } : {})), key, claimed: true };
}

async function handleCatchup(recs) {
  await hydrateClaims();
  /* Gate first, claims second: a need burned as "announced" while nothing could be posted is a need
     the human never hears about. Unposted needs stay unclaimed and are said the next time round. */
  const state = knockState();
  if (!state.ok) {
    await report({ outcome: "catch-up held", why: state.why, need: "catchup", seq: null });
    return { posted: 0, why: state.why };
  }
  const open = oldestFirst((recs || []).filter((r) => r && r.need));
  const fresh = [];
  for (const rec of open) {
    if (await humanIsLooking(rec.ws)) continue;
    if (claim(claimKeyFor(rec.ws, rec.need, rec.seq ?? 0))) fresh.push(rec); // already announced and still open: the server owns the reminders for it
  }
  if (!fresh.length) return { posted: 0, why: "nothing unannounced" };
  broadcastClaims();
  const head = fresh.slice(0, CATCHUP_CAP);
  const thrown = [];
  for (const rec of head) {
    const who = await deskName(rec.ws);
    const options = optionsFor(rec, who, { priv: state.priv });
    options.tag = catchupTag(rec.ws); // catch-up banners stand beside the live ones, not on top
    try {
      await self.registration.showNotification(titleFor(rec, who), options);
    } catch (e) {
      // one banner that failed must not stop the rest — but it is not allowed to fail quietly
      thrown.push(`${rec.ws}: ${String((e && e.message) || e)}`);
    }
  }
  const rest = fresh.length - head.length;
  if (rest > 0) {
    try {
      await self.registration.showNotification(`DeskWork — ${fresh.length} desks needed you`, {
        body: `${head.map((r) => NEED_LABEL[r.need] || "a need").join(", ")} — and ${rest} more`,
        tag: "kw-catchup-rollup",
        data: { desk: null, memo: null, ask: null },
      });
    } catch { /* ditto */ }
  }
  /* The rungs the tail skipped are not owed a second knock — the rollup said they were owed, and
     the ledger going nowhere keeps them visible in the tab. */
  await report({
    outcome: thrown.length ? "catch-up threw" : "catch-up",
    why: thrown.length ? thrown.join(" | ") : `${head.length} posted, ${rest} rolled up`,
    need: "catchup", seq: null,
  });
  return { posted: head.length, rolled: rest, thrown };
}

/* ---------------- the desk's token, borrowed from a window ----------------
   Every /api call needs the secret the server minted this boot. The worker has no meta tag to read,
   so it asks a window; a window that is not there yet means a retry, not a silent 401 loop. */
let TOKEN = "";
function authHeaders(extra = {}) {
  return TOKEN ? { ...extra, "x-deskwork-token": TOKEN } : extra;
}
function askToken() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (t) => { if (done) return; done = true; TOKEN = t || ""; resolve(TOKEN); };
    const timer = setTimeout(() => finish(""), 800);
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      if (!list.length) return finish("");
      const ch = new MessageChannel();
      ch.port1.onmessage = (ev) => { clearTimeout(timer); finish(ev.data?.token || ""); };
      list[0].postMessage({ type: "token?" }, [ch.port2]);
    }).catch(() => finish(""));
  });
}
async function apiFetch(path, init = {}) {
  if (!TOKEN) await askToken();
  let res = await fetch(path, { ...init, headers: authHeaders(init.headers || {}) });
  if (res.status === 401) { // the server restarted; ask again and give it one more try
    await askToken();
    res = await fetch(path, { ...init, headers: authHeaders(init.headers || {}) });
  }
  return res;
}

/* ---------------- the worker's own ear: /api/events with nobody looking ---------------- */
async function listenForever() {
  while (!streamStop) {
    try {
      const res = await apiFetch("/api/events", { cache: "no-store" });
      if (!res.body) throw new Error("no stream");
      const read = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await read.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = frame.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          let ev;
          try { ev = JSON.parse(line.slice(6)); } catch { continue; }
          if (ev.t === "attention") await handleAttention({ ws: ev.w, need: ev.need, seq: ev.seq, turn: ev.turn, questionId: ev.questionId, headline: ev.headline, at: ev.at });
          else if (ev.t === "attention-nudge") await handleNudge({ ws: ev.w, need: ev.need, seq: ev.seq, turn: ev.turn, questionId: ev.questionId, headline: ev.headline, at: ev.at, rung: ev.rung });
        }
      }
    } catch { /* the server is down or restarting; try again shortly */ }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/* ---------------- what the ledger holds, in the shape the rest of this file reads ------- */
function ledgerRecs(data) {
  return (data.desks || [])
    .filter((d) => d.attention && d.attention.need)
    .map((d) => ({ ws: d.id, need: d.attention.need, seq: d.attention.seq, turn: d.attention.turn, questionId: d.attention.questionId, headline: d.attention.headline, at: d.attention.at }));
}

async function rearmFromLedger() {
  try {
    const data = await (await apiFetch("/api/attention")).json();
    // whatever is still open gets its reminders back, and whatever was never announced gets said —
    // with the claims in the way, a worker that wakes up twice cannot knock twice
    await handleCatchup(ledgerRecs(data));
  } catch { /* no ledger answer, no reminders — the next frame re-arms us */ }
}

/* ---------------- messages from the desk ---------------- */
self.addEventListener("message", (event) => {
  const d = event.data || {};
  const reply = (msg) => { try { event.source?.postMessage(msg); } catch { /* the tab is gone */ } };
  if (d.type === "hello") {
    if (typeof d.token === "string" && d.token) TOKEN = d.token;
    reply({ type: "sw-pong", module: true });
    return;
  }
  if (d.type === "prefs") {
    workerPrefs = { priv: !!d.prefs?.priv, muted: !!d.prefs?.muted };
    idbPut("kv", workerPrefs, "prefs").catch(() => {}); // a worker that wakes with no window keeps the last known wishes
    reply({ type: "prefs-ok" });
    /* A window just told us what it wants — which may be the thing that was missing. A catch-up held
       for want of permission or preferences is still owed, and the claims keep it to what was never
       said. Repeats across tabs are harmless: the claim is the gate, not this call. */
    if (knockState().ok)
      apiFetch("/api/attention")
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => (data ? handleCatchup(ledgerRecs(data)) : null))
        .catch(() => {});
    return;
  }
  if (d.type === "presence") {
    const id = event.source?.id;
    if (id) present.set(id, { desk: d.desk || null, visible: !!d.visible, focused: !!d.focused });
    return;
  }
  if (d.type === "claims") { reply({ type: "claims", claims: claimedKeys() }); return; }
  /* What the worker is holding right now — the honest answer to "why didn't it knock again". After
     hydration: an answer about a worker that has not read its own memory yet would be a lie. */
  if (d.type === "state") {
    hydrateClaims().then(() => reply({
      type: "state-ack", bornAt, claims: claims.size, prefs: workerPrefs,
      perm: "Notification" in self ? Notification.permission : "unsupported",
    }));
    return;
  }
  if (d.type === "badge") {
    const n = Number(d.count || 0);
    const reg = self.registration;
    if (n > 0 && typeof reg.setAppBadge === "function") reg.setAppBadge(n).catch(() => {});
    else if (typeof reg.clearAppBadge === "function") reg.clearAppBadge().catch(() => {});
    return;
  }
  if (d.type === "attention") {
    handleAttention(d.rec || {}).then((r) => reply({ type: "attention-ack", rec: d.rec, ...r }));
    return;
  }
  if (d.type === "nudge") { handleNudge({ ...d.rec, rung: d.rec?.rung ?? d.rung ?? 0 }).then((r) => reply({ type: "nudge-ack", ...r })); return; }
  if (d.type === "catchup") { handleCatchup(d.recs).then((r) => reply({ type: "catchup-ack", ...r })); return; }
  if (d.type === "knock") {
    // Settings' "Knock now": the same path a real need takes, with the outcome carried back
    const rec = { ws: d.rec?.ws || null, need: "test", seq: `test-${Date.now()}`, headline: "if you can read this, knocks arrive", at: Date.now() };
    handleAttention(rec, { name: "DeskWork", force: !!d.force }).then((r) => reply({ type: "knock-ack", ...r }));
    return;
  }
});

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    await self.clients.claim();
    await hydrateClaims();
    await rearmFromLedger();
    listenForever(); // a hanging fetch is also what keeps this worker alive with every window shut
  })());
});

self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data || {};
  const desk = data.desk || null;
  const memo = data.memo || null;
  const ask = data.ask || null;
  const qs = (desk ? "?ws=" + encodeURIComponent(desk) : "")
    + (ask ? (desk ? "&" : "?") + "ask=" + encodeURIComponent(ask) : "");
  const url = "/" + qs + (memo ? "#memo-" + memo : "");
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      // an open DeskWork tab already on this desk: focus it, and still point at the paper on it
      for (const c of list) {
        if ("focus" in c && desk && c.url.includes("ws=" + encodeURIComponent(desk))) {
          return c.focus().then(() => c.postMessage({ type: "open-desk", desk, memo, ask }));
        }
      }
      // otherwise reuse a DeskWork tab and make it navigate, else open one
      for (const c of list) {
        if ("focus" in c && c.url.includes(self.registration.scope)) {
          return c.focus().then(() => c.postMessage({ type: "open-desk", desk, memo, ask }));
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
