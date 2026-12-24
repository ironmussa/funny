#!/bin/sh
# Rebuild the patched work from nothing: Blood's sources at v0.0.22 with every patch of ../patches,
# the JavaScript module on them and the `walks` benchmark.
# usage: sh tools/setup.sh <empty folder> [test]   (`test` also runs pkg/git's tests, ~5 GB of RAM)
# Needs blood 0.0.22 (BLOOD to name it), clang 16+ and Node's headers (NODE_INCLUDE to override).
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
[ $# -ge 1 ] || { echo "usage: $0 <empty folder> [test]" >&2; exit 2; }
mkdir -p "$1"
out="$(cd "$1" && pwd)"
[ -z "$(ls -A "$out")" ] || { echo "$out is not empty" >&2; exit 2; }
blood="${BLOOD:-blood}"
include="${NODE_INCLUDE:-$(node -p "require('path').resolve(process.execPath, '../../include/node')")}"

git -c advice.detachedHead=false clone -q --depth 1 --branch v0.0.22 "${BLOOD_REPO:-https://github.com/anomalyco/blood}" "$out/blood"
for p in "$here"/patches/*.patch; do patch -s -p1 -d "$out/blood" <"$p"; done

mkdir -p "$out/ws/pkg" "$out/ws/mod" "$out/ws/build"
cd "$out/ws"
cp -r "$out/blood/pkg/git" "$out/blood/pkg/walk" "$out/blood/pkg/diff" pkg/
cp -r "$here/tools/walks" walks
cp -r "$here/src" mod/src
# The same package on the patched sources in place of the published ones.
sed -e '/toolchain:/d' -e 's/ source: .Blood,//' -e '/source: .Blood/d' -e '/allow_callbacks/,/\]/d' \
  "$here/package.blood" >mod/package.blood
patch -s -p1 -d mod <"$here/tools/log-on-workers.patch"
echo 'Workspace { members: ["mod", "walks", "pkg/*"] }' >workspace.blood

"$blood" build walks.main -o walks.bin
"$blood" build funny_git --emit staticlib --emit-header build/funny_git.h -o build/libfunny_git.a
clang -O2 -fPIC -shared -I"$include" -Ibuild -I. "$here/napi.c" build/libfunny_git.a \
  -Wl,--exclude-libs,ALL -Wl,--gc-sections -lm -lpthread -o native-git-blood.node
cp "$here/index.js" .

if [ "${2:-}" = test ]; then
  cd "$out/blood"
  "$blood" test pkg/git
fi
