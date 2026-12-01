#!/bin/sh
# post-merge: reinstall dependencies when the merge changed bun.lock.
# A script file for the same reason as conflict-markers.sh.
if git diff-tree -r --name-only ORIG_HEAD HEAD | grep -q 'bun.lock'; then
  echo "Dependencies changed, running bun install..."
  bun install
fi
