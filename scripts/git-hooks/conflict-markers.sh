#!/bin/sh
# Pre-commit: fail when a staged file still has merge conflict markers.
# A script file, not an inline lefthook `run: |` block: on Windows lefthook
# passes inline scripts as `sh -c "<script>"`, and the double quotes inside
# them break the command line.
[ "$#" -eq 0 ] && exit 0
files=$(grep -lE '^<{7} |^={7}$|^>{7} ' "$@" || true)
if [ -n "$files" ]; then
  echo "Merge conflict markers found in:"
  echo "$files"
  exit 1
fi
