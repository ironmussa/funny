#!/bin/sh
# fallow audit (https://github.com/fallow-rs/fallow) of the code a commit or a
# push adds: unused code and dependencies, duplication, complexity, circular
# imports and architecture boundaries (.fallowrc.json). It blocks only on
# findings the change introduces, so the existing backlog never blocks anyone.
# CI runs the same audit on the whole project (job `fallow`), so a skipped hook
# is still caught there.
#
#   --staged  pre-commit: audits the staged diff.
#   (none)    pre-push: git passes "<local ref> <local sha> <remote ref>
#             <remote sha>" lines on stdin. When the pushed ref is the clean
#             checked-out HEAD it audits the whole project against the base
#             (`--base`), as CI does, which also catches an export or a
#             dependency left without a use in another file. Otherwise it
#             audits only the diff of the pushed commits.
#
# fallow missing: refused, with how to install it. A runtime error of fallow
# itself is reported and does not block (CI fails on it).
# Skip once with LEFTHOOK_EXCLUDE=fallow-audit.
set -u

if [ -x ./node_modules/.bin/fallow ]; then
  FALLOW=./node_modules/.bin/fallow
else
  echo "fallow-audit: fallow is not installed. Install the project's dependencies (it is a dev dependency), then commit again." >&2
  exit 1
fi

ZERO=0000000000000000000000000000000000000000
DIFF="$(mktemp)"
OUT="$(mktemp)"
trap 'rm -f "$DIFF" "$OUT"' EXIT
failed=0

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
      echo "fallow-audit: fallow audit exited $status (runtime error), not blocking:" >&2
      sed -n '1,5p' "$OUT" >&2
      ;;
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

while read -r local_ref local_sha _remote_ref remote_sha; do
  [ -n "${local_sha:-}" ] || continue
  [ "$local_sha" = "$ZERO" ] && continue # a deleted ref pushes no code
  if [ "$remote_sha" = "$ZERO" ]; then
    base="$(git merge-base origin/__DEFAULT_BRANCH__ "$local_sha" 2>/dev/null || true)"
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
