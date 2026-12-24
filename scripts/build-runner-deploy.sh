#!/bin/sh
# Build the runner for deployment (Railway `build:runner-deploy`).
#
# Compiles @funny/native-git (gitoxide) BEFORE bundling the runtime: Bun.build
# copies the .node binary into packages/runtime/dist only if it exists at bundle
# time. Without it the runner silently falls back to the git CLI, which spawns
# several git processes per status read.
#
# A missing native build fails the deploy. Set FUNNY_NATIVE_GIT_OPTIONAL=1 to
# deploy with the CLI fallback anyway (the runner then warns at startup).
#
# Then builds weave's merge driver (weave-driver, pinned to FUNNY_WEAVE_VERSION)
# into packages/runtime/dist/tools/bin, which the start script puts on PATH: the
# issue factory's integrate step uses it to settle conflicts between separate
# edits of one file without an agent. It is optional: a failed build only
# warns, and integrations then use git's own merge driver.
#
# Then installs bgrep there too (scripts/install-bgrep.sh), the preferred engine of
# the text search. Optional as well: the image has ripgrep, which takes over.
#
# Last, installs the Claude Code version the repository pins
# (scripts/install-claude-code.sh) into packages/runtime/dist/tools/claude-code:
# a server runner has no Claude Code of a user's, and the start script points
# CLAUDE_BINARY_PATH at this install. A failed install fails the deploy.
set -eu

cd "$(dirname "$0")/.."

native_optional() {
  [ "${FUNNY_NATIVE_GIT_OPTIONAL:-}" = 1 ]
}

fail_native() {
  if native_optional; then
    echo "WARNING: $1; continuing with the git CLI fallback (FUNNY_NATIVE_GIT_OPTIONAL=1)" >&2
    return 0
  fi
  echo "ERROR: $1. Set FUNNY_NATIVE_GIT_OPTIONAL=1 to deploy without gitoxide." >&2
  exit 1
}

build_native() {
  if ! command -v cargo >/dev/null 2>&1; then
    [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
  fi
  if ! command -v cargo >/dev/null 2>&1; then
    echo "cargo not found; installing a minimal Rust toolchain with rustup"
    command -v curl >/dev/null 2>&1 || { fail_native "curl is required to install Rust"; return 1; }
    rustup_init="$(mktemp)"
    # Download first: piping curl into sh would report success on a failed download.
    if ! curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs -o "$rustup_init" ||
      ! sh "$rustup_init" -y --profile minimal --default-toolchain stable --no-modify-path ||
      [ ! -f "$HOME/.cargo/env" ]; then
      rm -f "$rustup_init"
      fail_native "rustup install failed"
      return 1
    fi
    rm -f "$rustup_init"
    . "$HOME/.cargo/env"
  fi
  command -v cc >/dev/null 2>&1 || { fail_native "a C linker (cc) is required to build native-git"; return 1; }

  bun run build:native || { fail_native "native-git build failed"; return 1; }
  (cd packages/native-git && bun -e "if (require('./index.js').ping() !== 'pong') process.exit(1)") ||
    { fail_native "native-git was built but does not load"; return 1; }
}

native_ok=1
build_native || native_ok=0

bun run --cwd packages/runtime build

WEAVE_VERSION="${FUNNY_WEAVE_VERSION:-v0.7.1}"
build_weave() {
  command -v cargo >/dev/null 2>&1 || [ ! -f "$HOME/.cargo/env" ] || . "$HOME/.cargo/env"
  if ! command -v cargo >/dev/null 2>&1; then
    echo "WARNING: cargo not found; deploying without weave (git's own merge driver)" >&2
    return 0
  fi
  if ! cargo install --locked --quiet --root packages/runtime/dist/tools \
    --git https://github.com/Ataraxy-Labs/weave --tag "$WEAVE_VERSION" weave-driver; then
    echo "WARNING: weave-driver $WEAVE_VERSION did not build; deploying without it" >&2
    return 0
  fi
  packages/runtime/dist/tools/bin/weave-driver --version ||
    echo "WARNING: weave-driver was built but does not run" >&2
}
build_weave

sh scripts/install-bgrep.sh packages/runtime/dist/tools/bin ||
  echo "WARNING: bgrep was not installed; text search uses ripgrep" >&2

# In the build output, not the data volume: the version follows the deployed commit.
sh scripts/install-claude-code.sh packages/runtime/dist/tools/claude-code

if [ "$native_ok" = 1 ] && ! ls packages/runtime/dist/native-git.*.node >/dev/null 2>&1; then
  fail_native "the runtime bundle does not contain the native-git binary"
fi
