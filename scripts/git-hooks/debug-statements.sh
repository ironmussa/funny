#!/bin/sh
# Pre-commit: fail on console.log / debugger in the staged files lefthook
# passes (it filters out tests, CLI tools, build scripts and loggers).
# A script file for the same reason as conflict-markers.sh.
[ "$#" -eq 0 ] && exit 0
matches=$(grep -Hn 'console\.log\|debugger' "$@" || true)
if [ -n "$matches" ]; then
  echo "Debug statements found:"
  echo "$matches"
  exit 1
fi
