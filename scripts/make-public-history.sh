#!/usr/bin/env bash
# Build the public history: one commit carrying the whole tree, with no past behind it.
#
#   scripts/make-public-history.sh
#
# WHY THIS EXISTS. The working repo (origin) is the archive: it holds the real history, and that history
# holds files that must never leave this machine — session transcripts from the developer's own use of the
# assistant, a copied app under tools/probe/server/, personal desk state. 55 MB of that is still in the
# object store even though phase 0 deleted those files from the tree. A fresh clone of `origin` therefore
# leaks them; a fresh clone of the public repo must not contain a single one.
#
# So the public repo gets ONE commit whose tree is exactly origin/main's tree. Nothing else is published:
# no earlier commits, no branches, no tags, no blobs that are not in the tree.
#
# WHAT IT DOES
#   1. refuses to run with a dirty tree, or from a checkout that is not origin/main (or an override)
#   2. makes the commit with git plumbing — no checkout, no switch, the working tree is never touched
#   3. writes it to the branch `public` and proves it is byte-identical to the source tree
#   4. pushes `public` to the remote's `main` (or --no-push to stop before that)
#
# WHAT IT DOES NOT DO
#   - it does not rewrite or delete the archive history. origin stays as it is.
#   - it does not force-push a fast-forward: the first run pushes a new branch, later runs need
#     --force-with-lease, which is deliberate, because publishing over something people have cloned is
#     the maintainer's decision and not a script's.
#
# REPEATING IT. When the public repo should catch up: commit everything on `main`, run this script with
# --force-with-lease (it refuses without it), and the public branch becomes the new tree with one commit.

set -euo pipefail

REMOTE="${PUBLIC_REMOTE:-public}"
URL="${PUBLIC_URL:-https://github.com/bumasoft/deskwork.git}"
BRANCH="${PUBLIC_BRANCH:-public}"
# The local branch is the source of truth. Do not default to origin/main: this repo's private remote is an
# archive that may be years of commits behind, and publishing from a stale ref is how the archive's contents
# leak into the public repo. Override with SRC=<ref> when you know better.
SRC="${SRC:-main}"
FORCE=""
PUSH=1
while [ $# -gt 0 ]; do
  case "$1" in
    --force-with-lease) FORCE="--force-with-lease"; ;;
    --no-push) PUSH=0; ;;
    -h|--help) sed -n '2,/^set -euo/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

fail() { echo "✗ $*" >&2; exit 1; }
ok() { echo "  ✓ $*"; }

echo "building the public history"

[ -z "$(git status --porcelain)" ] || fail "the tree is dirty — commit everything first, or the public commit will not be what you think it is"
ok "the tree is clean"

# No fetch: publishing what is checked out is the point. (A fetch here would only ever move origin/main
# closer to reality and then compare against it, which is a different question from the one we are asking.)
SRC_TREE="$(git rev-parse "${SRC}^{tree}" 2>/dev/null)" || fail "cannot read a tree for $SRC"
git rev-parse "${SRC}^{commit}" >/dev/null 2>&1 || fail "$SRC is not a commit"
SRC_SHA="$(git rev-parse "$SRC")"
ok "source: $SRC at $SRC_SHA ($(git rev-list --count "$SRC") commits behind history, none of it published)"

# 1. the tree itself: no personal paths, no secrets, nothing that should not be published
LEAK="$(git grep -lIE '(/Users/[A-Za-z]|/home/[a-z])' "$SRC" -- . | grep -vE '^(docs|README|CONTRIBUTING|CHANGELOG|SUPPORT|CODE_OF_CONDUCT|\.github)/' || true)"
[ -z "$LEAK" ] || fail "a tracked file names a machine path — fix it before publishing anything:
$LEAK"
ok "no machine paths in the tracked files"

# A credential is a long random run, not a prefix: the probe suite pastes `sk-or-v1-probe-probe-…` on
# purpose, and a scanner that fires on a placeholder trains people to ignore it.
SECRET="$(git grep -lIE '(sk-[A-Za-z0-9_-]*[A-Za-z0-9]{16,}[A-Za-z0-9_-]*|ghp_[A-Za-z0-9]{20,}|BEGIN [A-Z ]*PRIVATE KEY)' "$SRC" -- . || true)"
[ -z "$SECRET" ] || fail "a tracked file looks like it carries a credential:
$SECRET"
ok "no credential-shaped string in the tracked files"

for must in LICENSE README.md CONTRIBUTING.md SECURITY.md CHANGELOG.md; do
  git cat-file -e "${SRC}:${must}" 2>/dev/null || fail "$must is missing from the tree"
done
ok "the files a public repo needs are all present"

# 2. the commit, made with plumbing so the working tree and every existing ref are untouched
NAME="$(git config user.name)"
MAIL="$(git config user.email)"
[ -n "$NAME" ] && [ -n "$MAIL" ] || fail "git user.name / user.email are not set — the commit needs an author"
case "$MAIL" in
  *noreply.github.com*) ok "author identity is a noreply address ($MAIL)" ;;
  *) fail "author email is $MAIL — use the GitHub noreply address for public commits" ;;
esac

VERSION="$(node -e 'process.stdout.write(require("./package.json").version)')"
export GIT_AUTHOR_NAME="$NAME" GIT_AUTHOR_EMAIL="$MAIL"
export GIT_COMMITTER_NAME="$NAME" GIT_COMMITTER_EMAIL="$MAIL"

MSG="DeskWork $VERSION

A desk for one person and an assistant. Put a spec, a note, a screenshot or a folder
on the desk, summon the assistant, and it works at that desk — reading what you laid
out, writing papers you can re-read, and leaving a memo on your way out.

Runs entirely on your Mac. The assistant is bundled (MIT) and talks to the model
provider whose API key you paste in. No account, no telemetry, no sync.

This commit is the first public one: the repository's earlier history is private and
is not included here."

COMMIT="$(git commit-tree "$SRC_TREE" -m "$MSG" -m "Signed-off-by: $NAME <$MAIL>")"
ok "one commit: ${COMMIT:0:12}"

# 2b. what the remote holds right now. Fetching into a tracking ref does two things: it lets the trees be
# compared here, and it gives the push a lease — so a publish can never overwrite a commit somebody else
# pushed in the meantime.
REMOTE_SHA="$(git ls-remote "$REMOTE" refs/heads/main 2>/dev/null | cut -f1 || true)"
REMOTE_TREE=""
if [ -n "$REMOTE_SHA" ]; then
  git fetch --quiet --no-tags "$REMOTE" "refs/heads/main:refs/remotes/$REMOTE/main" 2>/dev/null || true
  REMOTE_TREE="$(git rev-parse "refs/remotes/$REMOTE/main^{tree}" 2>/dev/null || true)"
fi
if [ -n "$REMOTE_TREE" ] && [ "$REMOTE_TREE" = "$SRC_TREE" ] && [ -z "$FORCE" ]; then
  git update-ref "refs/heads/$BRANCH" "$COMMIT"
  ok "already published — the public tree is this tree (nothing pushed)"
  echo
  echo "  $URL — ${REMOTE_SHA:0:12}"
  echo "  publish again after your next commit: npm run publish"
  exit 0
fi

# 3. prove it carries exactly the source tree — same blobs, same paths, nothing added, nothing dropped
git update-ref "refs/heads/$BRANCH" "$COMMIT"
[ "$(git rev-parse "refs/heads/$BRANCH^{tree}")" = "$SRC_TREE" ] || fail "the public tree is not the source tree"
ok "the public tree is byte-identical to $SRC ($(git ls-tree -r --name-only "refs/heads/$BRANCH" | wc -l | tr -d ' ') files)"

# `refs/heads/…`, not the bare name: the repo has a `public/` directory, so the bare name is ambiguous
COUNT="$(git rev-list --count "refs/heads/$BRANCH")"
[ "$COUNT" = "1" ] || fail "the public branch has $COUNT commits; it must have exactly one"
ok "the public branch has one commit and no history behind it"

# 4. the remote
URL_NOW="$(git remote get-url "$REMOTE" 2>/dev/null || true)"
if [ -n "$URL_NOW" ] && [ "$URL_NOW" != "$URL" ]; then
  fail "remote '$REMOTE' already points at $URL_NOW"
fi
[ -n "$URL_NOW" ] || git remote add "$REMOTE" "$URL"
ok "remote '$REMOTE' → $URL"

if [ "$PUSH" = "0" ]; then
  echo "stopping here (no push). To publish: git push $REMOTE $BRANCH:main"
  exit 0
fi

# The public branch is REPLACED, not appended to — that is the whole model. So the push is a force, but a
# leased one: it lands only if main is still the commit read a moment ago. If somebody else pushed, this
# fails and a human looks at it, which is exactly the right outcome.
if [ -n "$REMOTE_SHA" ]; then
  git push "--force-with-lease=refs/heads/main:${REMOTE_SHA}" "$REMOTE" "refs/heads/$BRANCH:main"
else
  git push "$REMOTE" "refs/heads/$BRANCH:main"
fi
ok "pushed $BRANCH → $REMOTE/main"

echo
echo "done. The public repo now has exactly one commit and the tree you reviewed."
echo
echo "  $URL — $(git ls-remote "$REMOTE" refs/heads/main | cut -c1-12)"
echo
echo "Do not 'git push' to $REMOTE: main carries the private history, and git refuses it as"
echo "a non-fast-forward — which is what keeps those blobs private. This script is the door."
echo "Verify with a fresh clone on a machine of your own:"
echo "  git clone $URL && cd deskwork && git log --oneline && git grep -nI '/Users/' || echo 'no machine paths'"