#!/bin/sh
# commit-msg: the subject line must be a conventional commit, type(scope): description.
commit_msg=$(head -1 "$1")
case "$commit_msg" in
  "Merge "*|"Revert "*|"fixup! "*|"squash! "*|"amend! "*) exit 0 ;;
esac
if ! echo "$commit_msg" | grep -qE '^(feat|fix|chore|docs|style|refactor|test|ci|build|perf|revert)(\(.+\))?!?: .+'; then
  echo "Invalid commit message format." >&2
  echo "Expected: type(scope): description" >&2
  echo "Types: feat, fix, chore, docs, style, refactor, test, ci, build, perf, revert" >&2
  exit 1
fi
