#!/bin/sh
# Pre-push guard for a direct push to master. See docs/agents/landing.md.
#
# A push to any other branch passes. A push to master is refused when:
#   1. it carries a merge commit (master is linear; GitHub refuses it too), or
#   2. it changes a path that must go through a pull request (SENSITIVE below),
#      unless FUNNY_DIRECT_PUSH=1 is set for that one push.
#
# Git passes the pushed refs on stdin: <local ref> <local sha> <remote ref> <remote sha>.

# Paths whose change must pass CI before it reaches master: the database
# schema and migrations, authentication, runner isolation and scope, the
# factory's merge logic and the factory's own configuration.
SENSITIVE='^(packages/shared/src/db/|packages/server/src/db/|packages/shared/src/auth/|packages/server/src/lib/auth\.ts$|packages/server/src/middleware/auth\.ts$|packages/runtime/src/middleware/auth\.ts$|packages/server/src/services/runner-access/|packages/server/src/services/runner-scope\.ts$|packages/server/src/services/data-scope\.ts$|packages/shared/src/runner-data-operations|packages/server/src/services/factory/landing/|\.funny/|\.funny\.json$)'

zero=0000000000000000000000000000000000000000
status=0

while read -r _local_ref local_sha remote_ref remote_sha; do
  [ "$remote_ref" = "refs/heads/master" ] || continue
  # A deletion: nothing to read, and GitHub refuses it.
  [ "$local_sha" = "$zero" ] && continue

  if [ "$remote_sha" = "$zero" ]; then
    base=$(git hash-object -t tree /dev/null)
    range=$local_sha
  elif git cat-file -e "$remote_sha^{commit}" 2>/dev/null; then
    base=$(git merge-base "$remote_sha" "$local_sha")
    range="$remote_sha..$local_sha"
  else
    echo "direct-push-guard: origin/master has commits this checkout does not have." >&2
    echo "  Run: git pull --rebase" >&2
    exit 1
  fi

  merges=$(git rev-list --merges "$range")
  if [ -n "$merges" ]; then
    echo "direct-push-guard: master is linear, and this push carries merge commits:" >&2
    git log --no-walk --format='  %h %s' $merges >&2
    echo "  Rebase them away (git pull --rebase), or land the branch with a squash." >&2
    status=1
    continue
  fi

  [ "$FUNNY_DIRECT_PUSH" = "1" ] && continue

  sensitive=$(git diff --name-only "$base" "$local_sha" | grep -E "$SENSITIVE" || true)
  if [ -n "$sensitive" ]; then
    echo "direct-push-guard: this push changes paths that go to master through a pull request:" >&2
    echo "$sensitive" | sed 's/^/  /' >&2
    echo "  Open a pull request, or, when the user asked for a direct push of these" >&2
    echo "  paths, repeat the push with FUNNY_DIRECT_PUSH=1. See docs/agents/landing.md." >&2
    status=1
  fi
done

exit $status
