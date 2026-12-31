#!/bin/sh
# Sets up this clone: the git hooks declared in lefthook.yml and the local git
# config the landing rules rely on (docs/agents/landing.md). Run once per clone:
#   sh scripts/git-hooks/install.sh
# Skipped outside a git checkout (container builds).
git rev-parse --git-dir >/dev/null 2>&1 || exit 0
cd "$(git rev-parse --show-toplevel)" || exit 1

git config --local pull.rebase true
git config --local fetch.prune true
git config --local rebase.autoStash false

# A clone set up by an older hook manager still points core.hooksPath at its
# directory, which keeps git from running lefthook's hooks.
case "$(git config --local --get core.hooksPath)" in
  .husky/_|.husky|scripts/git-hooks/hooks) git config --local --unset core.hooksPath ;;
esac

lefthook=
for candidate in lefthook node_modules/.bin/lefthook "$(go env GOPATH 2>/dev/null)/bin/lefthook"; do
  if command -v "$candidate" >/dev/null 2>&1; then lefthook=$candidate; break; fi
done
if [ -z "$lefthook" ]; then
  echo "lefthook is not installed, so the git hooks are NOT active." >&2
  echo "  Install it: __LEFTHOOK_INSTALL__" >&2
  echo "  Then run this script again." >&2
  exit 1
fi
"$lefthook" install || exit 1

# Fetch the pinned secret scanner now, so the first commit does not wait for it.
sh scripts/betterleaks.sh --staged >/dev/null 2>&1 ||
  echo "warning: betterleaks could not run; commits are refused until it can: sh scripts/betterleaks.sh --staged" >&2
echo "git hooks installed (lefthook), pull.rebase=true, fetch.prune=true"
