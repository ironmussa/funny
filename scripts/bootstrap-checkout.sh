#!/bin/sh
# Gives a development machine its checkout: clones FUNNY_CHECKOUT_REPO into
# FUNNY_CHECKOUT_DIR and installs its dependencies, once. An existing folder is
# never touched. start-railway-runner.sh runs it as the runner's user, and starts
# the runner even when it fails (docs/guides/railway-dev-machine.md).
#
#   sh scripts/bootstrap-checkout.sh <root of the built funny>
set -eu

repo="${FUNNY_CHECKOUT_REPO:?}"
dir="${FUNNY_CHECKOUT_DIR:?}"
built="$1"

if [ -e "$dir" ]; then
  echo "checkout: $dir exists, left as it is"
  exit 0
fi

# Cloned beside it and moved at the end, so a start cut halfway is tried again.
partial="$dir.partial"
rm -rf "$partial"
echo "checkout: cloning $repo into $dir"
git clone --quiet "$repo" "$partial"
# The image has no Rust: use the native module its own build made.
cp "$built"/packages/native-git/*.node "$partial/packages/native-git/" 2>/dev/null ||
  echo "checkout: no built native-git module to copy" >&2
# The runner's NODE_ENV=production would leave the development dependencies out.
if ! (cd "$partial" && env -u NODE_ENV bun install --frozen-lockfile); then
  echo "checkout: bun install failed; run it in $dir" >&2
fi
mv "$partial" "$dir"
echo "checkout: ready"
