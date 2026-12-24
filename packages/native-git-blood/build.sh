#!/bin/sh
# Build native-git-blood.node: Blood's static library plus the Node-API shim.
# Needs blood 0.0.22, clang 16+ and Node's headers (NODE_INCLUDE to override).
set -eu
cd "$(dirname "$0")"
include="${NODE_INCLUDE:-$(node -p "require('path').resolve(process.execPath, '../../include/node')")}"
mkdir -p build
blood build funny_git --emit staticlib --emit-header build/funny_git.h -o build/libfunny_git.a
case "$(uname -s)" in
  Darwin) link="-undefined dynamic_lookup" ;;
  *) link="-Wl,--exclude-libs,ALL -Wl,--gc-sections" ;;
esac
# shellcheck disable=SC2086
clang -O2 -Wall -Wextra -fPIC -shared -I"$include" -I. napi.c build/libfunny_git.a $link -lm -lpthread \
  -o native-git-blood.node
