#!/bin/sh
# Exercise the real start script in a container laid out as Railpack's image:
# Debian 13 with node and bun installed by mise behind its shims.
set -eu
repo_dir=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
docker run --rm -i -v "$repo_dir:/repo:ro" debian:13 bash -s <<'CONTAINER'
set -eu
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl fd-find git tini unzip >/dev/null 2>&1
curl -fsSL https://mise.run | MISE_VERSION=v2026.11.12 MISE_INSTALL_PATH=/usr/local/bin/mise sh >/dev/null 2>&1
export MISE_DATA_DIR=/mise MISE_CONFIG_DIR=/mise MISE_CACHE_DIR=/mise/cache
export MISE_SHIMS_DIR=/mise/shims MISE_INSTALLS_DIR=/mise/installs
mkdir -p /etc/mise /app/scripts /app/packages/runtime /data/home/funny/project
cat > /etc/mise/config.toml <<TOML
[tools]
bun = "$(sed -n 's/.*"packageManager": "bun@\([^"]*\)".*/\1/p' /repo/package.json)"
node = "$(cat /repo/.node-version)"
[settings]
trusted_config_paths = ["/app"]
TOML
(cd / && mise install >/dev/null 2>&1)
export PATH="/mise/shims:$PATH"
cp /repo/package.json /repo/.node-version /repo/.nvmrc /app/
cp /repo/scripts/start-railway-runner.sh /app/scripts/
printf 'persistent-state' > /data/runner-credentials.json
touch /data/pty-daemon.pid /data/pty.sock
# A project whose own files name other versions, and code to run if trusted.
echo 18 > /data/home/funny/project/.nvmrc
cat > /data/home/funny/project/mise.toml <<'TOML'
[env]
X = "{{exec(command='touch /tmp/project-code-ran')}}"
TOML
cat > /app/packages/runtime/package.json <<'JSON'
{ "scripts": { "start": "sh check.sh" } }
JSON
cat > /app/packages/runtime/check.sh <<'CHECK'
set -eu
test "$(id -u)" != 0
test "$USER" = funny
test "$HOME" = /data/home/funny
test -w "$HOME"
test -w /data/runner-credentials.json
test "$(cat /data/runner-credentials.json)" = persistent-state
test ! -e /data/pty-daemon.pid
test ! -e /data/pty.sock
test "$PWD" = /app/packages/runtime
test "$RUNNER_TEST_ENV" = preserved
fd --version
# node and bun run in a project without a word from mise, on the image's versions.
cd "$HOME/project"
node --version > /tmp/node.out 2>&1
test "$(cat /tmp/node.out)" = "v$(cat /app/.node-version)"
bun --version > /tmp/bun.out 2>&1
test "$(wc -l < /tmp/bun.out)" = 1
test ! -e /tmp/project-code-ran
# An orphan is reaped, not left as a zombie of PID 1.
orphan=$(sh -c 'sleep 0.2 >/dev/null & echo $!')
sleep 1
test ! -e "/proc/$orphan"
touch "$HOME/provider-auth"
CHECK
export RUNNER_TEST_ENV=preserved
sh /app/scripts/start-railway-runner.sh
# Repeated starts keep the same identity and persistent home.
sh /app/scripts/start-railway-runner.sh
test -f /data/home/funny/provider-auth
if FUNNY_DATA_DIR=/ sh /app/scripts/start-railway-runner.sh; then
  echo 'Expected an invalid data directory to be rejected' >&2
  exit 1
fi
echo 'Railway runner startup checks passed'
CONTAINER
