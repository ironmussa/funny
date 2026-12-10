#!/bin/sh
# fallow audit of the code a commit or a push adds: blocks when it introduces
# findings (verdict `fail`; `gate=new-only`, so inherited findings never block).
# It runs in the git hooks, so every agent and every human gets it, not only one
# harness. CI runs the same audit on every pull request (ci.yml, job `fallow`),
# so a skipped hook is still caught there.
#
#   --staged  pre-commit: audits the staged diff (`git diff --cached`).
#   (none)    pre-push: git passes "<local ref> <local sha> <remote ref>
#             <remote sha>" lines on stdin; audits the commits each ref adds:
#             remote sha..local sha, or merge-base with origin/master for a new
#             branch.
#
# A runtime error of fallow itself does not block (it is reported).
# Skip once with LEFTHOOK_EXCLUDE=fallow-audit, or LEFTHOOK=0.
set -u

PATH="$HOME/.bun/bin:$PATH"
export PATH

if [ -x ./node_modules/.bin/fallow ]; then
  FALLOW=./node_modules/.bin/fallow
else
  echo "fallow-audit: fallow is not installed (run bun install), skipping." >&2
  exit 0
fi

ZERO=0000000000000000000000000000000000000000
DIFF="$(mktemp)"
OUT="$(mktemp)"
trap 'rm -f "$DIFF" "$OUT"' EXIT

if [ "${1:-}" = "--staged" ]; then
  what="the staged changes"
  git diff --cached >"$DIFF" 2>/dev/null || true
else
  what="the pushed commits"
  while read -r local_ref local_sha remote_ref remote_sha; do
    [ -n "${local_sha:-}" ] || continue
    # A deleted ref pushes no code.
    [ "$local_sha" = "$ZERO" ] && continue
    if [ "$remote_sha" = "$ZERO" ]; then
      base="$(git merge-base origin/master "$local_sha" 2>/dev/null || true)"
    else
      base="$remote_sha"
    fi
    [ -n "$base" ] || continue
    git diff "$base" "$local_sha" >>"$DIFF" 2>/dev/null || true
  done
fi

if [ ! -s "$DIFF" ]; then
  exit 0
fi

"$FALLOW" audit --quiet --explain --diff-file "$DIFF" >"$OUT" 2>&1
status=$?

case "$status" in
  0) ;;
  1)
    # Exit 1 is the `fail` verdict.
    cat "$OUT" >&2
    echo "fallow-audit: $what add findings; fix them (\`fallow explain <issue-type>\`)." >&2
    exit 1
    ;;
  *)
    echo "fallow-audit: fallow audit exited $status (runtime error), skipping:" >&2
    sed -n '1,5p' "$OUT" >&2
    ;;
esac
exit 0
