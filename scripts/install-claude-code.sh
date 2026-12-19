#!/bin/sh
# Install the Claude Code version the repository pins into <prefix>
# (openspec `claude-cli-from-host`): server and sandbox runners have no Claude
# Code of a user's, and a deploy must fix the version that runs.
#
#   sh scripts/install-claude-code.sh <prefix>
#
# The version is `pinned` in packages/shared/src/claude-code-version.json. The
# executable ends up at <prefix>/node_modules/.bin/claude; the script fails
# unless it prints that version. Needs Bun.
set -eu

prefix="${1:?usage: install-claude-code.sh <prefix>}"
repo="$(cd "$(dirname "$0")/.." && pwd)"
versions="$repo/packages/shared/src/claude-code-version.json"

# Bun reads the file: the build image has Bun and may not have jq.
pinned="$(bun -e 'console.log(require(process.argv[1]).pinned)' "$versions")"
case "$pinned" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "ERROR: no pinned Claude Code version in $versions" >&2; exit 1 ;;
esac

mkdir -p "$prefix"
[ -f "$prefix/package.json" ] || printf '{ "name": "funny-claude-code", "private": true }\n' > "$prefix/package.json"
# --trust: the package places its native executable in a postinstall script.
bun add --cwd "$prefix" --exact --trust "@anthropic-ai/claude-code@$pinned"

claude="$prefix/node_modules/.bin/claude"
found="$("$claude" --version 2>/dev/null || true)"
case "$found" in
  "$pinned"|"$pinned "*) echo "Claude Code $pinned installed at $claude" ;;
  *)
    echo "ERROR: $claude printed '$found', expected $pinned" >&2
    exit 1
    ;;
esac
