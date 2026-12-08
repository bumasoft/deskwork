# Security policy

DeskWork is a local app: one person, one Mac, an assistant that can read and write files on that Mac. This
page says what that means, how to report a problem, and what we consider a vulnerability.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting on this repository
(*Security → Report a vulnerability*), which opens a draft advisory visible only to the maintainer.

Include what you did, what happened, and what you expected — a reproducer is worth more than a severity
label. You will get an acknowledgement within **7 days** and an assessment within **30**. If a fix is
needed, we will agree a disclosure date with you before publishing; credit goes to you unless you ask
otherwise.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | yes, the current line |
| anything older | no — pre-0.1 builds were private and are not distributed |

**There is no signed, notarized build.** DeskWork is not distributed as one — that would mean paying Apple
$99/year, and the project does not. Everyone runs a build they made themselves
([docs/installing.md](docs/installing.md)), so "supported" means the source at this tag and the app it
produces. If you get a DMG from anywhere claiming to be an official DeskWork download, it is not one.

## The trust model

- **You are trusted. The desk is not.** The assistant reads things you put on the desk and things it fetches
  from the internet: a spec, a web page, a screenshot, a repo. Any of those can contain instructions aimed at
  it. Prompt-injection is a real attack on this app, and the mitigations are: the assistant's tools are
  scoped to the desk (`server/deskwork.ts`), the human's folders are read-only to it by policy, and any
  command it wants to run is visible in the activity trace.
- **The local HTTP API is a hole worth closing.** The server listens on `127.0.0.1` only, checks the `Host`
  header, and refuses every `/api/*` call that does not carry the token minted at boot
  (`workspaces/.server.lock`, mode `0600`). The token is injected into the page the server itself serves, so
  a page from another origin cannot read it. `/api/events` takes the token as a query parameter because
  `EventSource` cannot set headers.
  *What this does not stop:* another program running as **you** can read the lock file. That is deliberate —
  your own assistant (`desk.mjs`, the skills) needs the same door, and a process running as you can read
  your files directly anyway.
- **Model egress is the one connection.** Prompts and whatever the assistant read go to the provider whose
  key you pasted. No analytics, no crash reporting, no update pings, no telemetry of any kind.
- **Credentials** are the provider's own key, stored in the assistant's folder (`pi-home/auth.json`, and in
  the app's data folder when you use the bundled assistant). They are never logged; `GET /api/diagnostics`
  redacts them; `copy diagnostics` in Settings copies the redacted form.
- **Optional installers** (the dictation model, the Computer Use driver) show the exact command and wait for
  your click. Nothing downloads at boot without consent; dictation's auto-install is off unless you set
  `DESKWORK_ASR_AUTOINSTALL=1`.
- **The bundle is ad-hoc signed, because there is no Developer ID.** Anyone who receives a build must read
  the source to trust it; that is the honest state of a free project, and installing.md says so out loud.
  Repairing the assistant writes into your data folder, never inside the app bundle.

## What counts as a vulnerability

In scope: a way to read or write a desk you cannot already read as your user; a bypass of the API token from
a web page; a path-traversal or symlink escape out of the desk; a command injection through file names,
titles or markdown; the assistant's shell tool running something the trace did not show; credentials or keys
appearing in logs, diagnostics or crash output.

Out of scope: the assistant being persuaded by text it read (report it as a prompt-injection *finding* with
a reproducer, and it will be treated as a design problem, not a CVE in the API); anything that requires an
attacker to already run code as your macOS user; macOS Gatekeeper warnings on a build you made yourself;
the absence of notarization itself, which is a funding decision and not a vulnerability.

## Data map

What is stored where, what leaves the Mac, and how to delete it: [docs/privacy.md](docs/privacy.md).
Architecture and the security headers: [docs/architecture.md](docs/architecture.md).