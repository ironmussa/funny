#!/bin/sh
set -eu

# Railway volumes may be owned by root, including state from older deployments.
# Prepare that state before dropping privileges for the runtime and its agents.
export FUNNY_DATA_DIR="${FUNNY_DATA_DIR:-/data}"
case "$FUNNY_DATA_DIR" in
  /*) ;;
  *) echo 'FUNNY_DATA_DIR must be an absolute path' >&2; exit 1 ;;
esac
if [ "$FUNNY_DATA_DIR" = / ]; then
  echo 'FUNNY_DATA_DIR must not be /' >&2
  exit 1
fi
runner_home="$FUNNY_DATA_DIR/home/funny"

if [ "$(id -u)" = 0 ]; then
  if ! id funny >/dev/null 2>&1; then
    useradd --user-group --home-dir "$runner_home" --shell /bin/sh funny
  fi
  mkdir -p "$runner_home"
  # Fix ownership once: the volume holds worktrees, scratch dirs and the
  # runner's $HOME, so a recursive chown on every boot grew with its size.
  # After the first full pass the runtime (as funny) does the writing, so later
  # boots only repair the top two levels, where a root writer (railway ssh, a
  # volume restore) would leave runner-credentials.json or a worktree dir.
  # Delete the marker to force a full pass.
  ownership_marker="$FUNNY_DATA_DIR/.funny-ownership-v1"
  if [ -f "$ownership_marker" ]; then
    find "$FUNNY_DATA_DIR" -maxdepth 2 \( ! -user funny -o ! -group funny \) -exec chown -h funny:funny {} +
  else
    # Only touch entries with the wrong owner (no inode writes for the rest).
    find "$FUNNY_DATA_DIR" \( ! -user funny -o ! -group funny \) -exec chown -h funny:funny {} +
    touch "$ownership_marker"
    chown funny:funny "$ownership_marker"
  fi
  # Debian installs fd as `fdfind`; agents and their instructions call it `fd`.
  if command -v fdfind >/dev/null 2>&1 && ! command -v fd >/dev/null 2>&1; then
    ln -sf "$(command -v fdfind)" /usr/local/bin/fd
  fi
  # setpriv preserves provider and runner environment variables and forwards signals.
  exec setpriv --reuid=funny --regid=funny --init-groups \
    env HOME="$runner_home" USER=funny LOGNAME=funny sh "$0" "$@"
fi

mkdir -p "$FUNNY_DATA_DIR"
rm -f "$FUNNY_DATA_DIR/pty-daemon.pid" "$FUNNY_DATA_DIR/pty.sock"
git --version
# weave's merge driver and bgrep, when the build produced them (scripts/build-runner-deploy.sh).
tools_bin="$(cd "$(dirname "$0")/../packages/runtime" && pwd)/dist/tools/bin"
if [ -d "$tools_bin" ]; then
  export PATH="$tools_bin:$PATH"
fi
if [ -x "$tools_bin/weave-driver" ]; then
  "$tools_bin/weave-driver" --version || true
fi
# The Claude Code the build pinned (scripts/install-claude-code.sh). An explicit
# CLAUDE_BINARY_PATH on the service wins.
pinned_claude="$(cd "$(dirname "$0")/../packages/runtime" && pwd)/dist/tools/claude-code/node_modules/.bin/claude"
if [ -z "${CLAUDE_BINARY_PATH:-}" ] && [ -x "$pinned_claude" ]; then
  export CLAUDE_BINARY_PATH="$pinned_claude"
  "$pinned_claude" --version || true
fi
cd "$(dirname "$0")/../packages/runtime"
# The image's node and bun are mise shims, which read the version files and the
# mise.toml of the project they run in. mise trusts none of them, so it warned on
# every command, and a project with a mise.toml had no node at all. Put the real
# binaries first, so that mise takes no part in a project. Neither trust the data
# directory (a trusted mise.toml runs the commands a branch puts in it) nor ignore
# it (mise then finds no version of its own shims, and bun does not start).
if command -v mise >/dev/null 2>&1 && mise_bins="$(mise bin-paths 2>/dev/null | paste -sd: -)" && [ -n "$mise_bins" ]; then
  export PATH="$mise_bins:$PATH"
fi
# A development machine (funny-dev) brings its own checkout.
if [ -n "${FUNNY_CHECKOUT_REPO:-}" ]; then
  sh ../../scripts/bootstrap-checkout.sh "$(cd ../.. && pwd)" ||
    echo 'the checkout was not made; starting the runner without it' >&2
fi
# A service may name a command to keep running beside the runner, which never
# waits for it nor depends on it.
if [ -n "${FUNNY_COMPANION_COMMAND:-}" ]; then
  sh ../../scripts/run-companion.sh &
fi
# PID 1 inherits every orphan of the container and must reap it, which bun does
# not: git detaches its maintenance after each commit and fetch, so the zombies
# reach the container's process limit and nothing can start any more. tini reaps
# them and forwards signals; -s covers a start where it is not PID 1.
if command -v tini >/dev/null 2>&1; then
  exec tini -s -- bun run start
fi
echo 'tini is not installed: orphaned processes will pile up as zombies' >&2
exec bun run start
