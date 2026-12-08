/* The one place the assistant's version is decided.
 *
 * DeskWork speaks pi's RPC protocol, which is not versioned separately from pi itself. We pin the
 * build we ship and test, and we accept a system-installed pi only inside the range we have actually
 * run — "it started" is not the same as "it answers the way this app expects".
 */
export const PI_PIN = "1.6.1";
export const PI_MIN = "1.6.0"; // first version with the RPC vocabulary this app uses
export const PI_MAX_EXCLUSIVE = "2.0.0"; // a major bump may change the protocol; revisit deliberately

const parts = (v) => String(v).trim().replace(/^v/, "").split("-")[0].split(".").map((n) => parseInt(n, 10) || 0);

export function cmpVersion(a, b) {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  }
  return 0;
}

export function piVersionOk(version) {
  if (!version) return false;
  return cmpVersion(version, PI_MIN) >= 0 && cmpVersion(version, PI_MAX_EXCLUSIVE) < 0;
}