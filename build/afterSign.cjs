/* Sign-for-real hook: notarize the app Apple's Gatekeeper will accept, then staple the ticket.
 *
 * electron-builder runs this after it has signed the .app. Two things are checked before a single byte
 * goes to Apple, because both failures are otherwise expensive and confusing:
 *
 *   • If notarization credentials are present but the app is *not* Developer ID signed (an ad-hoc or
 *     missing certificate), we stop. Apple would reject it anyway, and an unsigned DMG that claims to
 *     have been notarized is worse than an honest unsigned one.
 *   • If there are no credentials at all — the normal case for `npm run app:dist` on a development
 *     machine — we print what was skipped and carry on, so a local DMG still builds.
 *
 * Secrets expected in CI (docs/release.md):
 *   CSC_LINK + CSC_KEY_PASSWORD            the Developer ID Application certificate (.p12, base64)
 *   APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID
 *   …or APPLE_API_KEY (path to .p8) + APPLE_API_KEY_ID + APPLE_API_ISSUER
 */
const { execFileSync, spawnSync } = require("node:child_process");
const path = require("node:path");
const { notarize } = require("@electron/notarize");

function credentials() {
  if (process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER) {
    return {
      kind: "api-key",
      options: {
        appleApiKey: process.env.APPLE_API_KEY,
        appleApiKeyId: process.env.APPLE_API_KEY_ID,
        appleApiIssuer: process.env.APPLE_API_ISSUER,
      },
    };
  }
  if (process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID) {
    return {
      kind: "apple-id",
      options: {
        appleId: process.env.APPLE_ID,
        appleIdPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD,
        teamId: process.env.APPLE_TEAM_ID,
      },
    };
  }
  return null;
}

/* codesign writes the authority list to stderr, and still exits 0 — read both streams. */
function signingDetail(appPath) {
  const r = spawnSync("codesign", ["-dvvv", appPath], { encoding: "utf8" });
  return `${r.stdout || ""}${r.stderr || ""}`;
}

module.exports = async function afterSign(context) {
  const { electronPlatformName, appOutDir, packager } = context;
  if (electronPlatformName !== "darwin") return;

  const appPath = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  const creds = credentials();
  const detail = signingDetail(appPath);
  const developerId = /Developer ID Application/.test(detail);

  if (!developerId) {
    const who = (detail.match(/Authority=([^\n]+)/) || [])[1] || "";
    if (creds) {
      throw new Error(
        `notarization credentials are set, but ${path.basename(appPath)} is signed with "${who}" — ` +
          `not a Developer ID Application. Set CSC_LINK/CSC_NAME to the right certificate, or unset the Apple credentials for an unsigned local build.`,
      );
    }
    console.log(
      who
        ? `[notarize] skipped — signed with "${who}"; notarization needs a Developer ID Application certificate`
        : "[notarize] skipped — the app is not signed at all (a local, unsigned build)",
    );
    return;
  }

  if (!creds) {
    console.log("[notarize] skipped — Developer ID signed, but no APPLE_ID/APPLE_API_KEY credentials in the environment");
    return;
  }

  console.log(`[notarize] submitting ${path.basename(appPath)} (${creds.kind})`);
  await notarize({ appBundleId: packager.appInfo.id, appPath, ...creds.options });

  console.log("[notarize] stapling the ticket");
  execFileSync("xcrun", ["stapler", "staple", appPath], { stdio: "inherit" });

  console.log("[notarize] Gatekeeper assessment");
  execFileSync("spctl", ["--assess", "--type", "execute", "-vv", appPath], { stdio: "inherit" });
  console.log("[notarize] done — the app is signed, notarized and stapled");
};