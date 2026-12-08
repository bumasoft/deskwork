/* The token, in the one place the page learns it.
 *
 * The server mints a secret at boot and writes it into the HTML it serves (a cross-origin page
 * cannot read that). Every call to /api carries it, and the worker borrows it from here. Loaded
 * first, before anything that talks to the server.
 *
 * The token dies with the server. If the server is restarted under an open page, a call comes back
 * 401: we re-read the HTML once, take the new token, and retry — the alternative is a desk that
 * silently stops saving.
 */
(() => {
  const read = () => document.querySelector('meta[name="deskwork-token"]')?.getAttribute("content") || "";
  window.dwToken = read();

  const auth = () => (window.dwToken ? { "x-deskwork-token": window.dwToken } : {});

  window.dwRefreshToken = async () => {
    try {
      const r = await fetch("/", { cache: "no-store" });
      const html = await r.text();
      const m = html.match(/name="deskwork-token" content="([^"]+)"/);
      if (m) window.dwToken = m[1];
    } catch { /* the server is gone; the caller's retry will fail honestly */ }
    return window.dwToken;
  };

  window.dwFetch = async (path, init = {}) => {
    const send = () => fetch(path, { ...init, headers: { ...(init.headers || {}), ...auth() } });
    const res = await send();
    if (res.status !== 401) return res;
    await window.dwRefreshToken();
    return send();
  };

  /* EventSource cannot set a header, so the stream is the one place the token travels in the query. */
  window.dwEventSource = (path) => {
    const sep = path.includes("?") ? "&" : "?";
    return new EventSource(window.dwToken ? `${path}${sep}token=${encodeURIComponent(window.dwToken)}` : path);
  };
})();