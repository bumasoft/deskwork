/* ---- rig trace tail (probe rig only — kick.sh appends this) ---- */
window.__T = [];
const __tr = (m) => window.__T.push(Math.round(performance.now()) + " " + m);
for (const name of ["loadState", "loadBoot", "switchDesk"]) {
  const orig = window[name];
  if (typeof orig !== "function") continue;
  window[name] = async function (...a) {
    if (name === "switchDesk") __tr(`switchDesk(${a[0]}) reason=${(a[1] && a[1].reason) || "?"} burned=${(a[1] && a[1].burned) || "-"}`);
    else __tr(`${name} START want=${a[0] || S.wsId}`);
    const r = await orig.apply(this, a);
    __tr(`${name} END wsId=${S.wsId} sheets=${document.querySelectorAll("#stacks .sheet").length}`);
    return r;
  };
}
__tr("tail installed");
