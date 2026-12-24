#!/bin/sh
# Install bgrep, the content search's preferred engine, into <bin-dir>:
#
#   sh scripts/install-bgrep.sh ~/.local/bin
#
# The version and its checksums are pinned here, from
# https://anoma.ly/release/bgrep/cli/stable.json. Without bgrep the runner
# searches with ripgrep (rg), so a caller may ignore a failure. On x86-64 it is
# the baseline build: the machine that builds a runner may have a newer CPU than
# the one that runs it.
set -eu

bin_dir="${1:?usage: install-bgrep.sh <bin-dir>}"
version=0.1.9

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    target=linux-x64-baseline
    sha=5978cab207bc2549862cc77b6cad35e3d65152338894b054bedbbc08f52f4802 ;;
  Linux-aarch64 | Linux-arm64)
    target=linux-arm64
    sha=ed2705dd278fcbf027e82de9860c0a25935fba0586cabb504ddf240d2f95bea4 ;;
  Darwin-arm64)
    target=macos-arm64
    sha=dee688d0274f37107aac96eafc5f37cba7df2dbac00aa06e11bc685c518c37d1 ;;
  *)
    echo "ERROR: no bgrep build for $(uname -s) $(uname -m)" >&2
    exit 1 ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl --proto '=https' -fsSL --max-time 60 -o "$work/bgrep.tar.gz" \
  "https://anoma.ly/release/bgrep/files/$sha/bgrep-$version-$target.tar.gz"
if command -v sha256sum >/dev/null 2>&1; then
  found="$(sha256sum "$work/bgrep.tar.gz")"
else
  found="$(shasum -a 256 "$work/bgrep.tar.gz")"
fi
if [ "${found%% *}" != "$sha" ]; then
  echo "ERROR: bgrep $version ($target) does not match its pinned checksum" >&2
  exit 1
fi
tar -xzf "$work/bgrep.tar.gz" -C "$work" bgrep
"$work/bgrep" --version
mkdir -p "$bin_dir"
install -m 755 "$work/bgrep" "$bin_dir/bgrep"
echo "bgrep $version installed at $bin_dir/bgrep"
