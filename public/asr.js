/* ---------------- recording for the local model ----------------
   public/asr.js — loaded before app.js; exposes window.LocalDictation.

   The page records, this machine transcribes. Two rules shape the code:

     · no codec, no server dependency — the audio leaves this file as a plain 16 kHz mono
       WAV, so the server only has to hand a file to whisper and nothing has to know about
       webm, opus or the container each browser happens to prefer
     · nothing here decides anything. app.js asks whether to use it, says what happened and
       logs it; this file only records, resamples, wraps, posts.

   A 16 kHz WAV of five minutes is about 9 MB, which is nothing to a local POST and plenty
   for whisper to chew on.
*/
(function () {
  const RATE = 16000;              // what whisper wants
  const CAP_SECONDS = 300;         // stop rather than swallow a whole meeting
  const HEAD_PAD = 0.25, TAIL_PAD = 0.4; // silence either side: whisper drops the first word
  let cachedStatus = null, polling = null;

  const supported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia
    && (window.AudioContext || window.webkitAudioContext));

  const WORKLET = `
class KoinCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunks = []; this.n = 0; this.sum = 0;
    this.port.onmessage = (e) => {
      if (e.data && e.data.flush) {
        if (this.chunks.length) this.port.postMessage({ chunks: this.chunks });
        this.chunks = [];
      }
    };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      this.chunks.push(ch.slice(0));
      for (let i = 0; i < ch.length; i++) this.sum += ch[i] * ch[i];
      this.n += ch.length;
      if (this.n >= 2048) {
        this.port.postMessage({ rms: Math.sqrt(this.sum / this.n), samples: this.n });
        this.sum = 0; this.n = 0;
      }
    }
    if (this.chunks.length > 512) {           // ~34 s at 48 kHz if the main thread stalls
      this.port.postMessage({ chunks: this.chunks.splice(0, this.chunks.length - 512) });
    }
    return true;
  }
}
registerProcessor("koin-capture", KoinCapture);`;

  /* ---- status, cached: the panel asks it often and the answer changes rarely ---- */
  async function status(force) {
    if (cachedStatus && !force) return cachedStatus;
    try {
      const r = await dwFetch("/api/asr");
      if (!r.ok) throw new Error(`the server answered ${r.status}`);
      cachedStatus = await r.json();
    } catch (e) {
      cachedStatus = { ready: false, reachable: false, error: String(e.message || e), install: { phase: "unknown", log: [] } };
    }
    return cachedStatus;
  }
  async function install() {
    const r = await dwFetch("/api/asr/install", { method: "POST" });
    cachedStatus = null;
    return r.json();
  }
  /* While an install is running the panel wants the log as it grows, not once at the end. */
  function poll(ms = 1500) {
    if (polling) return;
    polling = setInterval(async () => {
      cachedStatus = null;
      const s = await status(true);
      if (!s.install || !s.install.running) { clearInterval(polling); polling = null; }
    }, ms);
  }

  /* ---- the capture ---- */
  let ctx = null, node = null, worklet = null, streamSource = null;
  let chunks = [], startedAt = 0, inSamples = 0, levelCb = null, capCb = null, active = false;
  let fallbackTick = null;

  function take(list) {
    for (const c of list) { chunks.push(c); inSamples += c.length; }
  }
  function spillFromProcessor() {
    // ScriptProcessor path: the callback hands us one buffer at a time
    node.onaudioprocess = (e) => {
      const ch = e.inputBuffer.getChannelData(0);
      take([ch.slice(0)]);
      let sum = 0;
      for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
      if (levelCb) levelCb(Math.sqrt(sum / ch.length));
    };
  }

  async function start(stream, { onLevel, onCap } = {}) {
    if (active) stop();
    if (!supported()) throw new Error("this browser cannot capture audio at all");
    chunks = []; inSamples = 0; levelCb = onLevel || null; capCb = onCap || null;
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    if (ctx.resume) await ctx.resume().catch(() => {});
    streamSource = ctx.createMediaStreamSource(stream);
    let used = "AudioWorklet";
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
      await ctx.audioWorklet.addModule(url);
      worklet = new AudioWorkletNode(ctx, "koin-capture");
      worklet.port.onmessage = (e) => {
        const d = e.data || {};
        if (d.chunks) take(d.chunks);
        if (typeof d.rms === "number" && levelCb) levelCb(d.rms);
      };
      streamSource.connect(worklet);
      worklet.connect(ctx.destination); // a worklet with no output connection may never be pulled
    } catch (e) {
      // deprecated but universal: the same job with one more buffer of latency
      used = "ScriptProcessor";
      node = ctx.createScriptProcessor(2048, 1, 1);
      spillFromProcessor();
      streamSource.connect(node);
      node.connect(ctx.destination);
    }
    active = true; startedAt = Date.now();
    let capped = false;
    const watchdog = setInterval(() => {
      if (!active) return;
      if (capped || !capCb) return;
      if ((Date.now() - startedAt) / 1000 > CAP_SECONDS) { capped = true; capCb(); }
    }, 1000);
    fallbackTick = () => { clearInterval(watchdog); };
    return { inputRate: ctx.sampleRate, method: used };
  }

  function grabWorkletBuffer() {
    // ask the worklet for whatever it is still holding
    try { worklet.port.postMessage({ flush: true }); } catch { /* it is gone already */ }
  }

  function stop({ keepSilence = true } = {}) {
    if (!active) return null;
    active = false;
    const secs = (Date.now() - startedAt) / 1000;
    if (fallbackTick) { fallbackTick(); fallbackTick = null; }
    grabWorkletBuffer();
    // give the flush message a beat to land, then hand the numbers back
    return new Promise((resolve) => setTimeout(() => {
      try { streamSource && streamSource.disconnect(); } catch {}
      try { node && (node.onaudioprocess = null, node.disconnect()); } catch {}
      try { worklet && worklet.disconnect(); } catch {}
      const gathered = chunks; chunks = [];
      const rate = (ctx && ctx.sampleRate) || 48000;
      const c = ctx; ctx = null; node = null; worklet = null; streamSource = null;
      const seconds = inSamples / rate;
      const wav = toWav(resample(gathered, rate, RATE, keepSilence ? { head: HEAD_PAD, tail: TAIL_PAD } : null), RATE);
      if (c && c.close) c.close().catch(() => {});
      resolve({ blob: wav, seconds: Math.round(seconds * 10) / 10, wall: Math.round(secs * 10) / 10, inputRate: rate });
    }, 120));
  }

  function cancel() {
    active = false; chunks = [];
    if (fallbackTick) { fallbackTick(); fallbackTick = null; }
    try { streamSource && streamSource.disconnect(); } catch {}
    try { worklet && worklet.disconnect(); } catch {}
    if (ctx && ctx.close) ctx.close().catch(() => {});
    ctx = null; node = null; worklet = null; streamSource = null;
  }

  /* Linear interpolation across the whole take. Crude but honest: at 48→16 kHz it is a
     three-to-one squeeze and speech does not care. */
  function resample(buffers, fromRate, toRate, pad) {
    let total = 0;
    for (const b of buffers) total += b.length;
    if (!total) return new Float32Array(0);
    const flat = new Float32Array(total);
    let o = 0;
    for (const b of buffers) { flat.set(b, o); o += b.length; }
    const outLen = Math.max(1, Math.round((total * toRate) / fromRate));
    const out = new Float32Array(outLen);
    const step = fromRate / toRate;
    for (let i = 0; i < outLen; i++) {
      const p = i * step;
      const i0 = Math.floor(p), i1 = Math.min(total - 1, i0 + 1);
      const f = p - i0;
      out[i] = flat[i0] * (1 - f) + flat[i1] * f;
    }
    if (pad) {
      const head = Math.round(pad.head * toRate), tail = Math.round(pad.tail * toRate);
      const padded = new Float32Array(out.length + head + tail);
      padded.set(out, head);
      return padded;
    }
    return out;
  }

  function toWav(samples, rate) {
    const n = samples.length;
    const buf = new ArrayBuffer(44 + n * 2);
    const v = new DataView(buf);
    const ascii = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
    ascii(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); ascii(8, "WAVE");
    ascii(12, "fmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true);        // PCM, mono
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true);       // 16-bit
    ascii(36, "data"); v.setUint32(40, n * 2, true);
    let off = 44;
    for (let i = 0; i < n; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  async function transcribe(blob, lang) {
    const r = await dwFetch(`/api/asr?lang=${encodeURIComponent(lang || "en")}`, {
      method: "POST", headers: { "content-type": "audio/wav" }, body: blob,
    });
    const body = await r.json().catch(() => ({ error: `the server answered ${r.status} with something unreadable` }));
    if (!r.ok) throw Object.assign(new Error(body.error || `the server answered ${r.status}`), { status: r.status, asr: body.status || null });
    return body;
  }

  window.LocalDictation = {
    supported, status, install, poll, start, stop, cancel, transcribe,
    get recording() { return active; },
    CAP_SECONDS,
    /* The two steps that turn a browser's audio into whisper's audio, exposed so they can
       be tested with a real recording where no microphone is available. Nothing in the app
       uses them except start()/stop(). */
    helpers: { resample, toWav },
  };
})();
