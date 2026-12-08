/* ---------------- the dictation flight recorder ----------------
   public/voicelog.js — loaded before app.js; exposes window.VL.

   Dictation happens entirely inside the browser, which is what makes it hard to
   diagnose: everything that goes wrong happens in a page, on a machine nobody else can
   see, and leaves nothing behind. So this recorder makes it leave something behind, in
   all three places anyone might look:

     · the console          — live, in DevTools
     · the voice panel      — a copyable log of the session, no DevTools needed
     · the server's log     — logs/voice-*.jsonl, written during the session, so the
                              evidence is on disk before anyone opens DevTools

   Nothing in here may ever break dictation: every entry point swallows its own
   failures, and if the server never answers, the recorder just stays quiet.
*/
(function () {
  const CAP = 900;                 // lines kept in the page
  const STORE_CAP = 300;           // lines kept per session in localStorage
  const KEEP_SESSIONS = 4;
  const SEND_AFTER = 60;           // flush early at this many unsent lines (crash cover)
  const KEEP_KEY = "deskwork.voiceLog.sessions";
  const OFF_KEY = "deskwork.voiceLog.off";

  let session = sid(), t0 = Date.now(), meta = {}, lines = [], sent = 0, dirty = false;
  let flushing = false, pending = null, lastSaved = null, envStart = null, keepTimer = null;

  function sid() { return Math.random().toString(36).slice(2, 8); }
  const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
  const off = () => get(OFF_KEY) === "1";
  const $ = (id) => document.getElementById(id);

  function fmt(d) {
    if (d === undefined || d === null || d === "") return "";
    if (typeof d === "string") return d;
    if (typeof d === "number" || typeof d === "boolean") return String(d);
    try {
      return JSON.stringify(d, (k, v) => (typeof v === "function" ? "[fn]"
        : (k === "deviceId" || k === "groupId") && typeof v === "string" ? v.slice(0, 8) : v));
    } catch { return String(d); }
  }

  /* One measured moment. Read down the column, the tags make a sentence: mic:granted,
     attempt:start, engine:start, engine:soundstart, engine:error no-speech, give-up. */
  function ev(tag, detail) {
    if (off()) return;
    try {
      const line = `+${String(Date.now() - t0).padStart(6)}ms  ${tag}${detail ? "  " + fmt(detail) : ""}`;
      lines.push(line);
      if (lines.length > CAP) lines.splice(0, lines.length - CAP);
      dirty = true;
      const shout = /error|fail|give|denied|blocked|nothing|empty|threw|silent|mute/i.test(tag);
      (shout ? console.warn : console.info).call(console, `[voice ${session}] ${line}`);
      paint();
      keepSoon();
      if (lines.length - sent >= SEND_AFTER) flush("in progress");
    } catch { /* a recorder that throws is worse than no recorder at all */ }
  }

  /* Which browser this really is. Every one of these engines behaves differently per
     build, so a log line that says only "Chrome" when the UA also ends in OPR/ is a log
     line that hides the answer. */
  function brand() {
    const ua = navigator.userAgent || "";
    const v = (re) => (ua.match(re) || [])[1] || "";
    const pairs = [[/OPR\/([\d.]+)/, "Opera"], [/Edg(A|iOS)?\/([\d.]+)/, "Edge"], [/Brave\/([\d.]+)/, "Brave"],
      [/Vivaldi\/([\d.]+)/, "Vivaldi"], [/CriOS\/([\d.]+)/, "Chrome iOS"], [/Firefox\/([\d.]+)/, "Firefox"],
      [/Version\/([\d.]+).*Safari\//, "Safari"], [/Chrome\/([\d.]+)/, "Chrome"]];
    for (const [re, name] of pairs) {
      const m = ua.match(re);
      if (m) return `${name} ${m[2] || m[1]}` + (/Chrom(e|ium)|OPR|Edg|CriOS|Vivaldi|Brave/.test(ua) && name !== "Chrome iOS" ? " (Chromium)" : "");
    }
    return "an unrecognised browser";
  }

  /* ---- what this browser and machine actually are ----
     Recorded at the start of every session, because each of these has out in the wild
     been the whole answer: an http origin that isn't localhost (Web Speech is silently
     refused), a language tag no voice is installed for, a content blocker that eats the
     speech endpoint, a machine with no microphone permission for the page. */
  function env() {
    if (envStart) return envStart;
    envStart = (async () => {
      const L = [];
      const P = (k, v) => L.push(`${k}=${fmt(v)}`);
      try {
        P("ua", navigator.userAgent);
        P("browser", brand());
        P("platform", navigator.platform || "?");
        P("origin", location.origin);
        P("secureContext", !!window.isSecureContext);
        P("online", !!navigator.onLine);
        P("languages", (navigator.languages || []).join(",") || navigator.language || "?");
        P("engines", [window.SpeechRecognition && "SpeechRecognition",
          window.webkitSpeechRecognition && "webkitSpeechRecognition",
          window.SpeechRecognizer && "SpeechRecognizer(on-device)"].filter(Boolean).join(" + ") || "NONE");
        try {
          const st = await navigator.permissions.query({ name: "microphone" });
          P("permission:mic", st.state + (st.state === "prompt" ? " (never granted for this page)" : ""));
          try { st.onchange = () => ev("permission:mic changed", st.state); } catch {}
        } catch (e) { P("permission:mic", `query failed (${e.name})`); }
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          try {
            const c = new AC();
            const before = c.state;
            if (c.resume) await c.resume().catch(() => {});
            P("audioContext", `${before}→${c.state} ${c.sampleRate}Hz latency=${Math.round((c.baseLatency || 0) * 1000)}ms`);
            if (c.close) c.close().catch(() => {});
          } catch (e) { P("audioContext", `could not be created (${e.name})`); }
        } else P("audioContext", "absent — no level can be measured in this browser");
        try {
          const dev = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
          P("inputs", dev.length ? `${dev.length}: ${dev.map((d, i) => d.label || `input ${i + 1}`).join(" | ")}` : "none listed");
          if (dev.length && dev.every((d) => !d.label)) ev("inputs:unlabelled", "the names are hidden, which means this page has no microphone permission yet");
        } catch (e) { P("inputs", `enumerateDevices failed (${e.name})`); }
        // the on-device recogniser says why it isn't available, in its own words
        if (window.SpeechRecognizer && typeof window.SpeechRecognizer.availability === "function") {
          try { P("asr availability", String(await window.SpeechRecognizer.availability())); } catch (e) { P("asr availability", `threw ${e.name}`); }
        }
        // Chromium forks inherit the SpeechRecognition API but not always the speech
        // service behind it — worth naming in the log when there is no fallback either
        try {
          if (navigator.brave && navigator.brave.isBrave) P("brave", String(await navigator.brave.isBrave()));
        } catch { /* not brave, or the check is blocked */ }
        if (window.SpeechRecognition && !window.SpeechRecognizer && !/^Chrome\b|^Safari\b/.test(brand())) {
          ev("engine:no fallback", `${brand()} offers SpeechRecognition but no on-device SpeechRecognizer — everything depends on one speech service that this build may not be allowed to reach`);
        }
      } catch (e) { P("env failed", e.name || e.message); }
      const summary = L.join("  ");
      meta.env = summary;
      ev("env", summary);
      return summary;
    })();
    return envStart;
  }

  /* The capture settings the OS actually handed back — which device the page really
     opened, and how it is configured. deviceIds are truncated: they identify a device
     per origin, not a person, and a whole one is noise in a log line. */
  function trackSettings(stream) {
    try {
      const t = stream && stream.getAudioTracks && stream.getAudioTracks()[0];
      if (!t) return "no audio track on the stream — the OS gave us silence to hold";
      const s = t.getSettings ? t.getSettings() : {};
      return `${t.label || "unnamed"} state=${t.readyState} device=${String(s.deviceId || "?").slice(0, 8)}` +
        ` rate=${s.sampleRate || "?"} ch=${s.channelCount || "?"} aec=${s.echoCancellation} agc=${s.autoGainControl} ns=${s.noiseSuppression}`;
    } catch (e) { return `getSettings failed (${e.name})`; }
  }

  /* ---- persistence: the page may reload before anyone reads it ---- */
  function keepSoon() {
    if (keepTimer) return;
    keepTimer = setTimeout(() => { keepTimer = null; keep(); }, 700);
  }
  function keep() {
    try {
      const prev = JSON.parse(get(KEEP_KEY) || "[]");
      const i = prev.findIndex((s) => s.id === session);
      const rec = { id: session, startedAt: t0, meta, lines: lines.slice(-STORE_CAP) };
      if (i >= 0) prev[i] = rec; else prev.push(rec);
      set(KEEP_KEY, JSON.stringify(prev.slice(-KEEP_SESSIONS)));
    } catch { /* quota or private mode: the console and the server still have it */ }
  }
  function recent() {
    try { return JSON.parse(get(KEEP_KEY) || "[]"); } catch { return []; }
  }

  /* ---- the log as text: what the copy button hands over ---- */
  function header() {
    const parts = [new Date(t0).toLocaleString(), `session ${session}`];
    for (const k of Object.keys(meta)) if (k !== "env" && meta[k] !== undefined && meta[k] !== "") parts.push(`${k}=${meta[k]}`);
    return parts.join(" · ");
  }
  function dump(all) {
    try {
      if (!all) return `${header()}\n${lines.join("\n")}`;
      return recent()
        .map((s) => `${new Date(s.startedAt).toLocaleString()} · session ${s.id}\n${(s.lines || []).join("\n")}`)
        .join("\n\n" + "—".repeat(48) + "\n\n");
    } catch { return "(the log itself could not be read)"; }
  }

  /* ---- to the server: so the evidence exists before anyone looks for it ---- */
  async function flush(reason) {
    if (off()) return false;
    if (flushing) { pending = reason; return false; }
    if (!dirty || lines.length <= sent) return false;
    flushing = true;
    const body = { session, startedAt: t0, reason, meta, lines: lines.slice(sent), total: lines.length, ua: navigator.userAgent };
    try {
      const url = "/api/voice-log" + (meta && meta.desk ? `?ws=${encodeURIComponent(meta.desk)}` : "");
      const r = await dwFetch(url, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      if (r.ok) {
        sent = body.total; dirty = false; lastSaved = new Date();
        ev("log:saved", `${body.lines.length} line(s) written to the server log (${sent} of ${lines.length})`);
      } else ev("log:save failed", `the server answered ${r.status}`);
    } catch (e) {
      ev("log:save failed", `${e.name} — the copy button in the panel still works`);
    } finally {
      flushing = false;
      if (pending) { const p = pending; pending = null; flush(p); }
    }
    return true;
  }
  function beacon() {
    // on unload, sendBeacon is the only thing still allowed to run
    try {
      if (!dirty || lines.length <= sent) return;
      const body = JSON.stringify({ session, startedAt: t0, reason: "page closed", meta, lines: lines.slice(sent), total: lines.length });
      const url = "/api/voice-log" + (meta && meta.desk ? `?ws=${encodeURIComponent(meta.desk)}` : "");
      if (navigator.sendBeacon) navigator.sendBeacon(url, new Blob([body], { type: "application/json" }));
    } catch { /* nothing is owed to a dead page */ }
  }
  addEventListener("pagehide", beacon);
  addEventListener("beforeunload", beacon);

  /* ---- the block in the voice panel ---- */
  function paint() {
    const box = $("voiceLogBox"), pre = $("voiceLog"), saved = $("voiceLogSaved");
    if (!pre || !box) return;
    if (saved) saved.textContent = lines.length <= sent
      ? (lines.length ? `written to logs/ on the server${lastSaved ? ` at ${lastSaved.toLocaleTimeString()}` : ""}` : "")
      : `${lines.length - sent} line(s) not written yet`;
    if (!lines.length) { box.classList.add("hidden"); return; }
    if (box.classList.contains("collapsed")) return;
    box.classList.remove("hidden");
    pre.textContent = lines.slice(-200).join("\n");
    pre.scrollTop = pre.scrollHeight;
  }

  async function copy(all) {
    const text = dump(all);
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text; document.body.append(ta); ta.select();
        const ok = document.execCommand("copy"); ta.remove(); return ok;
      } catch { return false; }
    }
  }

  /* Read back what the server has — so the log can be checked without opening the folder. */
  async function tail(n) {
    const r = await dwFetch(`/api/voice-log?n=${encodeURIComponent(n || 5)}`);
    if (!r.ok) throw new Error(`the server answered ${r.status}`);
    return (await r.json()).text || "(nothing logged yet)";
  }

  const VL = {
    /* One session spans one opening of the voice panel. */
    start(what) {
      try {
        if (dirty) flush("previous session");
        session = sid(); t0 = Date.now(); lines = []; sent = 0; dirty = false; envStart = null;
        meta = { ...what };
        ev("session:start", Object.keys(meta).map((k) => `${k}=${meta[k]}`).join(" "));
        env();
        keep();
        paint();
      } catch { /* carry on without the recorder */ }
    },
    set(k, v) { try { meta[k] = v; keepSoon(); } catch {} },
    setDesk(id) { try { meta.desk = id; } catch {} },
    ev, trackSettings, dump, copy, flush, tail, recent, paint,
    toggle() { set(OFF_KEY, off() ? "" : "1"); return !off(); },
    get lines() { return lines.slice(); },
  };
  window.VL = VL;
  try {
    console.info("[voice] flight recorder ready — window.VL.dump() prints this session, VL.dump(true) every recent one, VL.tail() reads the server's copy");
  } catch {}
})();
