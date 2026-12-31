#!/bin/sh
# pre-commit: fail when a staged file still has merge conflict markers.
[ "$#" -eq 0 ] && exit 0
files=$(grep -lE '^<{7} |^={7}$|^>{7} ' "$@" 2>/dev/null || true)
if [ -n "$files" ]; then
  echo "Merge conflict markers found in:" >&2
  echo "$files" >&2
  exit 1
fi
