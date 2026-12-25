#!/bin/sh
# fallow audit of the code a commit or a push adds: blocks when it introduces
# findings (verdict `fail`; `gate=new-only`, so inherited findings never block)
# or a large copy of existing code (scripts/fallow-dupes.ts: fallow itself only
# warns about a new duplicate).
# It runs in the git hooks, so every agent and every human gets it, not only one
# harness. CI runs the same audit on every pull request (ci.yml, job `fallow`),
# so a skipped hook is still caught there.
#
#   --staged  pre-commit: audits the staged diff (`git diff --cached`): a
#             quick check of the lines being committed.
#   (none)    pre-push: git passes "<local ref> <local sha> <remote ref>
#             <remote sha>" lines on stdin. The base of each ref is the remote
#             sha, or the merge-base with origin/master for a new branch. When
#             the ref is the checked-out HEAD and the tree is clean, it audits
#             the whole project against that base (`--base`), exactly as CI
#             does: it also catches what a change does to other files (an
#             export or a dependency left without a use). Otherwise (another
#             ref, or uncommitted changes) it falls back to the diff of the
#             pushed commits, which only judges the changed lines.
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
failed=0

# Run one audit; report a `fail` verdict (exit 1), never block on a runtime error.
audit() {
  label="$1"
  shift
  "$FALLOW" audit --quiet --explain "$@" >"$OUT" 2>&1
  status=$?
  case "$status" in
    0) ;;
    1)
      cat "$OUT" >&2
      echo "fallow-audit: $label add findings; fix them (\`fallow explain <issue-type>\`)." >&2
      failed=1
      ;;
    *)
      echo "fallow-audit: fallow audit exited $status (runtime error), skipping:" >&2
      sed -n '1,5p' "$OUT" >&2
      ;;
  esac

  # Prints its own findings: large copies (exit 1) and warnings (exit 0).
  bun scripts/fallow-dupes.ts "$@" </dev/null
  status=$?
  case "$status" in
    0) ;;
    1) failed=1 ;;
    *) echo "fallow-audit: the duplicate check could not run (exit $status), skipping." >&2 ;;
  esac
}

if [ "${1:-}" = "--staged" ]; then
  git diff --cached >"$DIFF" 2>/dev/null || true
  [ -s "$DIFF" ] && audit "the staged changes" --diff-file "$DIFF"
  exit "$failed"
fi

head_sha="$(git rev-parse HEAD 2>/dev/null || true)"
clean=0
[ -z "$(git status --porcelain 2>/dev/null)" ] && clean=1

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
  if [ "$local_sha" = "$head_sha" ] && [ "$clean" = 1 ]; then
    audit "the pushed commits of $local_ref" --base "$base"
  else
    echo "fallow-audit: $local_ref is not the clean checked-out HEAD; auditing only its changed lines (CI audits the whole project)." >&2
    git diff "$base" "$local_sha" >>"$DIFF" 2>/dev/null || true
  fi
done

[ -s "$DIFF" ] && audit "the pushed commits" --diff-file "$DIFF"
exit "$failed"
