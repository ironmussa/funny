#!/bin/sh
# post-merge (a pull that brought new commits): reinstall dependencies when a
# lockfile changed, so the hooks and the app do not run against stale ones.
# Covers the usual lockfiles; a lockfile the project does not have never matches.
changed=$(git diff-tree -r --name-only ORIG_HEAD HEAD 2>/dev/null) || exit 0
run() {
  echo "Dependencies changed ($1), running: $2"
  sh -c "$2" || echo "warning: '$2' failed; run it by hand." >&2
}
for f in $changed; do
  case "$f" in
    bun.lock | bun.lockb) run "$f" 'bun install --frozen-lockfile' ;;
    pnpm-lock.yaml) run "$f" 'pnpm install --frozen-lockfile' ;;
    package-lock.json) run "$f" 'npm ci' ;;
    yarn.lock) run "$f" 'yarn install --immutable' ;;
    uv.lock) run "$f" 'uv sync --frozen' ;;
    go.sum) run "$f" 'go mod download' ;;
    Cargo.lock) run "$f" 'cargo fetch' ;;
    composer.lock) run "$f" 'composer install' ;;
  esac
done
exit 0
