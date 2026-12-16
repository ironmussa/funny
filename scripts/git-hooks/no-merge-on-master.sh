#!/bin/sh
# master's history is linear: no merge commit is ever made on it. See
# docs/agents/landing.md.
#
# Run by two hooks, because git runs a different one for each way a merge
# commit is made:
#   pre-merge-commit            a merge that ends without conflicts
#   pre-commit (--if-merging)   a merge with conflicts, ended with `git commit`
#
# `git merge --squash` and a fast-forward make no merge commit and pass.

[ "$(git branch --show-current)" = "master" ] || exit 0

if [ "$1" = "--if-merging" ]; then
  git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1 || exit 0
fi

cat >&2 <<'EOF'
master is linear: this would make a merge commit on it.

  Undo the merge:      git merge --abort
  Land a branch:       git merge --squash <branch> && git commit
                       or: git merge --ff-only <branch>   (branch rebased on master)
  Take origin/master:  git pull --rebase

See docs/agents/landing.md.
EOF
exit 1
