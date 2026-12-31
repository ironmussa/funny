#!/bin/sh
# Type check with a baseline: fails only on type errors that are NOT in
# .fitness/typecheck-baseline.txt. Lets a project turn strict type checking on
# while it still has errors, without anyone adding new ones.
#
#   sh scripts/typecheck-baseline.sh             check every project (CI, pre-commit)
#   sh scripts/typecheck-baseline.sh --refresh   rewrite the baseline (commit it;
#                                                only ever shrink it on purpose)
#
# Errors are keyed by file, error code and message, without line numbers, so
# editing a file does not make its old errors look new.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 1

TSC="__TSC__"            # e.g. ./node_modules/.bin/tsc
PROJECTS="__TSCONFIGS__" # space-separated tsconfig paths, e.g. "tsconfig.json"
BASELINE=.fitness/typecheck-baseline.txt

current="$(mktemp)"
trap 'rm -f "$current"' EXIT
for p in $PROJECTS; do
  "$TSC" --noEmit --pretty false -p "$p" 2>&1 |
    sed -nE 's/^(.+)\([0-9]+,[0-9]+\): error (TS[0-9]+): (.*)$/\1: \2 \3/p'
done | sort >"$current"

if [ "${1:-}" = "--refresh" ]; then
  mkdir -p "$(dirname "$BASELINE")"
  cp "$current" "$BASELINE"
  echo "typecheck baseline: $(wc -l <"$BASELINE" | tr -d ' ') errors recorded in $BASELINE"
  exit 0
fi

known=/dev/null # no baseline yet: every error is new
[ -f "$BASELINE" ] && known=$BASELINE
new=$(sort "$known" | comm -13 - "$current")
fixed=$(sort "$known" | comm -23 - "$current" | wc -l | tr -d ' ')
if [ -n "$new" ]; then
  echo "New type errors (not in $BASELINE):" >&2
  echo "$new" >&2
  exit 1
fi
[ "$fixed" -gt 0 ] && echo "typecheck: $fixed baseline errors are fixed; shrink the baseline with --refresh."
exit 0
