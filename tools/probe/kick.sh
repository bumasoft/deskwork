#!/bin/bash
# usage: ./kick.sh <probe.mjs> [args…]   — build a throwaway rig from THIS checkout, run one probe
#
# The rig is disposable and self-contained: the repo's server/ and public/ are copied in (minus
# local data), the probes are copied beside them, three synthetic desks are created through the
# API, and the rig server is stopped afterwards. Nothing is read from the developer's own desks,
# and nothing outside /tmp/kw-rig is written.
set -u
PROBE_DIR=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$PROBE_DIR/../.." && pwd)
RIG=/tmp/kw-rig
mkdir -p "$RIG" || exit 1
cd "$RIG" || exit 1
for p in $(lsof -nP -iTCP:8899 -sTCP:LISTEN -t); do kill $p; done
for p in $(lsof -nP -iTCP:9333 -sTCP:LISTEN -t); do kill -9 $p; done
pkill -9 -f "chrome-profile" 2>/dev/null || true
# Wait for the old rig server to be *gone* before touching its files. A server that is still winding
# down flushes its in-memory registry after the copy below — which hands the next run desks left behind
# by the last one, and a probe that measures a desk it did not create is measuring nothing.
for i in 1 2 3 4 5 6 7 8 9 10; do lsof -nP -iTCP:8899 -sTCP:LISTEN -t >/dev/null || break; sleep 0.4; done
sleep 0.3
# Fresh app from the working tree. tar (not cp -R) so a developer's server/pi-home — hundreds of MB
# of real sessions, gitignored — never lands in the rig.
rm -rf server public
(cd "$REPO" && tar -cf - --exclude 'server/pi-home' --exclude '.DS_Store' package.json server public) | tar -xf - -C "$RIG" || exit 1
mkdir -p server/pi-home/sessions server/pi-home/sessions-cleared server/pi-home/chat-sessions-cleared
# The probes run with cwd=$RIG and import ./cdp.mjs beside them, so they are copied in, not linked.
cp "$PROBE_DIR"/*.mjs "$PROBE_DIR"/*.py "$PROBE_DIR"/*.js "$RIG"/ 2>/dev/null || exit 1
python3 "$RIG/knock.py"
cat "$RIG/tail.js" >> public/app.js
# Synthetic desks only: no project, client or person appears anywhere in them. The first desk is
# furnished with the shapes the probes measure (a linked folder, a human note, an assistant paper,
# one unread memo); the other two are bare, so a probe that burns a desk still has neighbours.
rm -rf workspaces target-folder && mkdir -p workspaces target-folder
python3 - "$RIG" <<'PY'
import json, os, pathlib, sys
rig = pathlib.Path(sys.argv[1])
ws = rig / "workspaces"
folder = rig / "target-folder"
(folder / "README.md").write_text("# a folder on the rig\n")

def desk(id, items, memos):
    d = ws / id
    for sub in ("desk/files", "desk/images", "desk/folders", "desk/specs", "desk/notes",
                "findings", "output", ".desk"):
        (d / sub).mkdir(parents=True, exist_ok=True)
    (d / ".desk/manifest.json").write_text(json.dumps({"items": items}, indent=2))
    (d / ".desk/plan.json").write_text(json.dumps({"status": "", "items": []}))
    (d / ".desk/memos.json").write_text(json.dumps({"memos": memos}, indent=2))
    return d

items = [
    {"id": "a0000001", "kind": "folder", "title": "rig-folder", "path": "desk/folders/rig-folder",
     "addedAt": 0, "source": "user", "size": None, "mime": None,
     "meta": {"ref": str(folder), "files": "1"}, "turn": None},
    {"id": "a0000002", "kind": "note", "title": "hello.md", "path": "desk/notes/hello.md",
     "addedAt": 0, "source": "user", "size": None, "mime": None, "meta": None, "turn": None},
    {"id": "a0000003", "kind": "artifact", "title": "rig-note.md", "path": "findings/rig-note.md",
     "addedAt": 0, "source": "agent", "size": None, "mime": None, "meta": {"fresh": False}, "turn": 1},
]
memos = [{
    "turn": 1, "startedAt": 0, "endedAt": 0, "headline": "the rig's first turn",
    "sheets": [{"id": "a0000003", "path": "findings/rig-note.md", "title": "rig-note.md", "size": None}],
    "files": [], "unread": True,
}]
one = desk("rig-desk", items, memos)
(one / "findings/rig-note.md").write_text("# a paper the assistant left\n")
(one / "desk/notes/hello.md").write_text("# a note the human placed\n")
os.symlink(folder, one / "desk/folders/rig-folder")
desk("rig-desk-two", [], [])
desk("rig-desk-three", [], [])
(ws / "registry.json").write_text(json.dumps({
    "version": 1, "activeId": "rig-desk",
    "workspaces": [
        {"id": "rig-desk", "name": "Rig desk", "createdAt": 0},
        {"id": "rig-desk-two", "name": "Rig desk two", "createdAt": 0},
        {"id": "rig-desk-three", "name": "Rig desk three", "createdAt": 0},
    ],
}, indent=2))
PY
# the probes are copied flat, so they cannot find the app by walking up: KW_ROOT tells them where it is
export KW_ROOT="$RIG"
export SLOW_STATE_MS=${SLOW_STATE_MS:-0}
export DESKWORK_ATTENTION_LADDER=${DESKWORK_ATTENTION_LADDER:-}
(PORT=8899 DESKWORK_ASR_AUTOINSTALL=0 DESKWORK_ALLOW_ANON=1 nohup node server/server.js > server.log 2>&1 &)
# wait for the server rather than guessing: a slow machine should not turn into a failed probe
for i in $(seq 1 40); do curl -fsS http://127.0.0.1:8899/api/boot >/dev/null 2>&1 && break; sleep 0.25; done
node "$RIG/$(basename "$1")" "${@:2}" 2>&1 | grep -vE "^\s+$"
RC=${PIPESTATUS[0]}
for p in $(lsof -nP -iTCP:8899 -sTCP:LISTEN -t); do kill $p; done
exit $RC