#!/bin/sh
# Downloads a pinned release binary once per version into the user cache,
# checks its SHA-256 before it is ever run, and prints its path.
#
#   sh scripts/pinned-tool.sh <name> <version> <url> <sha256> [<path in the .tar.gz>]
#
# Without the last argument the download is the binary itself.
set -eu
name=$1 version=$2 url=$3 sum=$4 member=${5:-}

fail() { echo "$name: $*" >&2; exit 2; }

dir="${XDG_CACHE_HOME:-$HOME/.cache}/project-baseline-tools/$name/$version"
bin="$dir/$name"
if [ -x "$bin" ]; then echo "$bin"; exit 0; fi

echo "$name: downloading $version" >&2
# Work inside the cache directory, so the final rename stays on one filesystem
# and a concurrent or interrupted run never sees half a file.
mkdir -p "$dir"
work=$(mktemp -d "$dir/.download.XXXXXX")
trap 'rm -rf "$work"' EXIT
curl -fsSL -o "$work/download" "$url" || fail "download failed: $url"
if command -v sha256sum >/dev/null 2>&1; then
  got=$(sha256sum "$work/download" | cut -d' ' -f1)
elif command -v shasum >/dev/null 2>&1; then
  got=$(shasum -a 256 "$work/download" | cut -d' ' -f1)
else
  fail "needs sha256sum or shasum to check the download"
fi
[ "$got" = "$sum" ] || fail "checksum mismatch for $url: expected $sum, got $got"

if [ -n "$member" ]; then
  mkdir "$work/x"
  tar -xzf "$work/download" -C "$work/x" "$member" || fail "could not extract $member"
  mv "$work/x/$member" "$work/bin"
else
  mv "$work/download" "$work/bin"
fi
chmod 755 "$work/bin"
mv "$work/bin" "$bin"
echo "$bin"
