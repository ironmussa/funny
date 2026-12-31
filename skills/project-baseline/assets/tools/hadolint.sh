#!/bin/sh
# Runs hadolint, the Dockerfile linter, as the pinned release binary (SHA-256
# checked). The pre-commit hook and CI both call this script.
#
#   sh scripts/hadolint.sh Dockerfile
set -eu
VERSION=2.16.1
cd "$(git rev-parse --show-toplevel)"
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)  key=linux-x86_64;  sum=a61d39d96e6567f80066a978f37374116392ebae7024f1e09130eb1c96402244 ;;
  Linux-aarch64|Linux-arm64) key=linux-arm64; sum=1456de767eff1cdd566a4a2f73d600f98d9f7af7e010212de98b40a02e02802e ;;
  Darwin-x86_64) key=macos-x86_64;  sum=a92fe0bfefe1d4aa5082c54ad051f1e9c8b5b21f0a9cfa475867ee1cd5882672 ;;
  Darwin-arm64)  key=macos-arm64;   sum=9c04539bd0eb6306b07bb42431013ddc2099f3d3e2363449df11709008d61712 ;;
  *) echo "hadolint.sh: no pinned release for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
bin=$(sh scripts/pinned-tool.sh hadolint "$VERSION" \
  "https://github.com/hadolint/hadolint/releases/download/v${VERSION}/hadolint-${key}" "$sum")
exec "$bin" "$@"
