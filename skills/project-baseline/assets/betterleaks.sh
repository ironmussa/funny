#!/bin/sh
# Runs betterleaks (https://github.com/betterleaks/betterleaks), the secret
# scanner, with the repository's config (.betterleaks.toml). The binary is
# pinned: it is downloaded once per version into the user cache directory and
# checked against the SHA-256 below before it is ever run. The commit hook and
# CI both call this script, so they scan with the same binary and rules.
#
#   sh scripts/betterleaks.sh                 every file of the checkout
#   sh scripts/betterleaks.sh --staged        the staged changes (pre-commit hook)
#   sh scripts/betterleaks.sh --since <ref>   the commits after <ref> (pull requests in CI)
#   sh scripts/betterleaks.sh --history       every commit of the repository
#
# Set BETTERLEAKS_BIN to use a binary of your own instead of the pinned one.
#
# Pinned to 1.10.1 on purpose: 2.0.2 has no way to scan only the staged
# changes. Check for that before moving to version 2.
set -eu

VERSION=1.10.1
root=$(git rev-parse --show-toplevel)

fail() { echo "betterleaks: $*" >&2; exit 2; }

ensure_binary() {
  if [ -n "${BETTERLEAKS_BIN:-}" ]; then echo "$BETTERLEAKS_BIN"; return; fi

  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)  key=linux_x64;    sum=c174b42d7aa60caf58c0c3e555c0e4bed01fe6b0d99a412bce777b5af4ce913e ;;
    Linux-aarch64|Linux-arm64) key=linux_arm64; sum=62a63199f9f61a6b5e5a6f58f048493db20fbc8c770014f4d903a4d97886e1bf ;;
    Darwin-x86_64) key=darwin_x64;   sum=1ae2e3885d161918d8ad2e911e205e73f0d9ffba52c85b38126586c52d355ef4 ;;
    Darwin-arm64)  key=darwin_arm64; sum=ca91eb3b006f15478411f235b5e2712fb15cea74f6701ebadc2364efe0af1403 ;;
    *) fail "no pinned release for $(uname -s)-$(uname -m); set BETTERLEAKS_BIN to a betterleaks binary" ;;
  esac

  file="betterleaks_${VERSION}_${key}.tar.gz"
  sh "$root/scripts/pinned-tool.sh" betterleaks "$VERSION" \
    "https://github.com/betterleaks/betterleaks/releases/download/v${VERSION}/${file}" "$sum" betterleaks
}

bin=$(ensure_binary)

case "${1:-}" in
  "")        set -- dir "$root" ;;
  --staged)  set -- git --pre-commit --staged "$root" ;;
  --history) set -- git "$root" ;;
  --since)   [ -n "${2:-}" ] || fail "--since needs a git ref"
             set -- git "--log-opts=$2..HEAD" "$root" ;;
esac

# --config is explicit: betterleaks does not load a config from the scanned
# repository on its own. --redact keeps the secret out of terminals and CI logs.
exec "$bin" "$@" --no-banner --redact --config "$root/.betterleaks.toml"
