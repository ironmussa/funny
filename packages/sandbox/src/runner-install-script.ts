/**
 * Provider-neutral installer for the funny runner inside a Linux sandbox
 * (change thread-sandboxes). Used both to build a provider template and to
 * install on the fly when no template is ready yet.
 *
 * It clones the server's exact commit, installs dependencies and registers a
 * service (systemd's, or a supervised loop where there is none) that only starts once `SANDBOX_ENV_FILE` exists — the file the
 * server writes per sandbox (server URL + single-use provisioning token). A
 * template therefore contains no credentials and boots without starting a runner.
 */

import { randomUUID } from 'crypto';

import { sandboxVariantHas, type SandboxVariant } from '@funny/shared/sandbox-variant';
import { err, errAsync, ok, okAsync, type Result, type ResultAsync } from 'neverthrow';

import type { SandboxError, SandboxHandle, SandboxProvider } from './contract.js';
import {
  DESKTOP_ENV_FILE,
  DESKTOP_INSTALL_SCRIPT,
  DESKTOP_SESSION,
} from './desktop-install-script.js';
import type { RunnerBuild } from './runner-build.js';

const SANDBOX_INSTALL_DIR = '/opt/funny';
export const SANDBOX_ENV_FILE = '/etc/funny/sandbox.env';
const RUNNER_SERVICE = 'funny-runner.service';
/** Starts and stops the runner, whatever the machine's init is. */
const RUNNER_CONTROL = '/usr/local/sbin/funny-runner-control';
const RUNNER_LOOP = '/usr/local/sbin/funny-runner-loop';
const RUNNER_CGROUP = '/sys/fs/cgroup/funny-runner';
/** Marker with the installed commit; lets the server skip reinstalling. */
export const INSTALLED_COMMIT_FILE = `${SANDBOX_INSTALL_DIR}/.funny-commit`;

export const RUNNER_INSTALL_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail
: "\${FUNNY_REPO_URL:?FUNNY_REPO_URL is required}"
: "\${FUNNY_COMMIT:?FUNNY_COMMIT is required}"
INSTALL_DIR="${SANDBOX_INSTALL_DIR}"
ENV_FILE="${SANDBOX_ENV_FILE}"
RUN_USER="\${FUNNY_RUN_USER:-$(id -un)}"
RUN_HOME="$(getent passwd "$RUN_USER" | cut -d: -f6)"

if [ -f "${INSTALLED_COMMIT_FILE}" ] && [ "$(cat "${INSTALLED_COMMIT_FILE}")" = "$FUNNY_COMMIT" ]; then
  echo "funny runner $FUNNY_COMMIT already installed"
  exit 0
fi

# A base image whose user is root may ship without sudo, which every step below uses.
if ! command -v sudo >/dev/null 2>&1 && [ "$(id -u)" = "0" ]; then
  apt-get update -qq && apt-get install -y -qq sudo
fi

sudo mkdir -p "$INSTALL_DIR" "$(dirname "$ENV_FILE")"
sudo chown "$RUN_USER" "$INSTALL_DIR"
cd "$INSTALL_DIR"
[ -d .git ] || git init -q
git remote remove origin 2>/dev/null || true
git remote add origin "$FUNNY_REPO_URL"
git fetch -q --depth 1 origin "$FUNNY_COMMIT"
git checkout -q --force --detach FETCH_HEAD

# The Bun version this commit pins, when the base image has none (Railway).
if ! command -v bun >/dev/null 2>&1; then
  BUN_VERSION="$(sed -n 's/.*"packageManager": *"bun@\\([0-9.]*\\)".*/\\1/p' package.json)"
  command -v unzip >/dev/null 2>&1 || { sudo apt-get update -qq && sudo apt-get install -y -qq unzip; }
  curl -fsSL https://bun.com/install -o /tmp/funny-bun-installer.sh
  sudo BUN_INSTALL=/usr/local bash /tmp/funny-bun-installer.sh "bun-v$BUN_VERSION" >/tmp/funny-bun.log 2>&1
fi
BUN="$(command -v bun)"
# Only what the lockfile names: another version is never picked here.
bun install --frozen-lockfile >/tmp/funny-bun-install.log 2>&1 || { tail -n 15 /tmp/funny-bun-install.log >&2; exit 1; }

# git's credential helper (\`gh auth git-credential\`) and pull requests need the GitHub CLI.
# Bounded, and never fatal: a base image without apt keeps its own gh, or none.
if ! command -v gh >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
  timeout 180 sh -c '
    sudo mkdir -p -m 755 /etc/apt/keyrings &&
    curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null &&
    sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg &&
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null &&
    sudo apt-get update -qq && sudo apt-get install -y -qq gh
  ' >/tmp/funny-gh-install.log 2>&1 || echo "GitHub CLI install failed, see /tmp/funny-gh-install.log"
fi

# Read-only threads run their commands in bubblewrap, which needs socat. Never fatal.
if ! { command -v bwrap && command -v socat; } >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
  timeout 120 sh -c 'sudo apt-get update -qq && sudo apt-get install -y -qq bubblewrap socat' >/tmp/funny-bwrap-install.log 2>&1 ||
    echo "bubblewrap install failed (read-only threads unavailable), see /tmp/funny-bwrap-install.log"
fi

# The text search runs bgrep, or ripgrep when bgrep is missing or fails. Never fatal.
if ! command -v rg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
  timeout 120 sh -c 'sudo apt-get update -qq && sudo apt-get install -y -qq ripgrep' >/tmp/funny-ripgrep-install.log 2>&1 ||
    echo "ripgrep install failed, see /tmp/funny-ripgrep-install.log"
fi
timeout 90 sudo sh scripts/install-bgrep.sh /usr/local/bin >/tmp/funny-bgrep-install.log 2>&1 ||
  echo "bgrep install failed (text search uses ripgrep), see /tmp/funny-bgrep-install.log"

# Claude Code refuses to skip permission prompts as root unless told it is in a sandbox.
SANDBOX_ENV_LINE=""
if [ "$(id -u "$RUN_USER")" = "0" ]; then SANDBOX_ENV_LINE="Environment=IS_SANDBOX=1"; fi

if [ "\${FUNNY_BUILD_NATIVE:-}" = "1" ]; then
  if ! command -v cargo >/dev/null 2>&1 && [ ! -x "$HOME/.cargo/bin/cargo" ]; then
    timeout 120 sh -c "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal" >/tmp/funny-rustup.log 2>&1 || true
  fi
  # Bounded so a slow compile never pushes the whole install past the
  # provider's exec cap (InstaBox: 10 min), which would lose the template.
  if PATH="$HOME/.cargo/bin:$PATH" timeout 360 bun run build:native >/tmp/funny-native-git.log 2>&1; then
    # The build regenerates tracked bindings; keep the checkout at the commit.
    git checkout -q -- packages/native-git/index.js packages/native-git/index.d.ts
  else
    echo "native-git build failed (blame unavailable), see /tmp/funny-native-git.log"
  fi
fi

# In a template, run the runner from its bundle: a machine started from it reads
# its disk cold, and thousands of small source files took 10 to 30 s (measured on
# Railway). After native-git, whose binary the bundle copies, and before Claude
# Code, since the build empties dist/. Never fatal: the sources run as well.
RUNNER_ENTRY="src/index.ts"
if [ "\${FUNNY_BUILD_NATIVE:-}" = "1" ]; then
  if timeout 120 bun run --cwd packages/runtime build >/tmp/funny-runner-bundle.log 2>&1 && [ -f packages/runtime/dist/index.js ]; then
    RUNNER_ENTRY="dist/index.js"
  else
    echo "runner bundle failed (slower starts), see /tmp/funny-runner-bundle.log"
  fi
fi

# The Claude Code version this commit pins (openspec claude-cli-from-host): a
# sandbox has none of a user's. Bounded, and never fatal: without it the runner
# reports Claude as missing and other providers still run.
CLAUDE_PREFIX="$INSTALL_DIR/packages/runtime/dist/tools/claude-code"
CLAUDE_ENV_LINE=""
if timeout 300 sh scripts/install-claude-code.sh "$CLAUDE_PREFIX" >/tmp/funny-claude-code-install.log 2>&1; then
  CLAUDE_ENV_LINE="Environment=CLAUDE_BINARY_PATH=$CLAUDE_PREFIX/node_modules/.bin/claude"
else
  echo "Claude Code install failed, see /tmp/funny-claude-code-install.log"
fi

# The browser engine's Chrome for Testing, its libraries and ffmpeg (recording),
# in the template only (openspec agent-browser-engine, D8): a runner without
# them downloads Chrome on first use. Bounded, and never fatal: a commit from
# before that engine has no such module, and its install goes on without it.
if [ "\${FUNNY_PREINSTALL_BROWSER:-}" = "1" ]; then
  AB_BIN="$(cd packages/runtime && "$BUN" -e "import { resolveAgentBrowserBinary } from './src/services/browser-engine/agent-browser.ts'; process.stdout.write('AB_BIN=' + (resolveAgentBrowserBinary() ?? '') + String.fromCharCode(10))" 2>/dev/null | sed -n 's/^AB_BIN=//p' | tail -1)" || AB_BIN=""
  if [ -n "$AB_BIN" ]; then
    AB_HOME="$RUN_HOME/.funny-runner/provider-tools/agent-browser"
    mkdir -p "$AB_HOME"
    HOME="$AB_HOME" timeout 240 "$AB_BIN" install --with-deps >/tmp/funny-agent-browser-install.log 2>&1 ||
      echo "agent-browser Chrome install failed, see /tmp/funny-agent-browser-install.log"
  fi
  if ! command -v ffmpeg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
    timeout 120 sudo apt-get install -y -qq ffmpeg >/tmp/funny-ffmpeg-install.log 2>&1 ||
      echo "ffmpeg install failed (browser recording unavailable), see /tmp/funny-ffmpeg-install.log"
  fi
fi

# Where PID 1 is not systemd (Railway), ${RUNNER_CONTROL} runs this loop instead of the unit.
sudo tee ${RUNNER_LOOP} >/dev/null <<LOOP
#!/bin/sh
echo \\$\\$ > ${RUNNER_CGROUP}/cgroup.procs
if [ -f /etc/environment ]; then set -a; . /etc/environment; set +a; fi
if [ -f ${DESKTOP_ENV_FILE} ]; then set -a; . ${DESKTOP_ENV_FILE}; set +a; fi
while IFS= read -r line; do [ -z "\\$line" ] || export "\\$line"; done < $ENV_FILE
export HOME=$RUN_HOME FUNNY_DATA_DIR=$RUN_HOME/.funny-runner \${CLAUDE_ENV_LINE#Environment=} \${SANDBOX_ENV_LINE#Environment=}
cd $INSTALL_DIR/packages/runtime
# Read ahead in one go what the start needs, then what the first message needs.
cat $BUN dist/*.js dist/*.node >/dev/null 2>&1
[ -z "\\\${CLAUDE_BINARY_PATH:-}" ] || cat "\\$CLAUDE_BINARY_PATH" >/dev/null 2>&1 &
while :; do
  runuser -u $RUN_USER -- $BUN $RUNNER_ENTRY
  sleep 2
done
LOOP
sudo tee ${RUNNER_CONTROL} >/dev/null <<'CONTROL'
#!/bin/sh
# start | stop | restart the funny runner, with systemd or without it.
set -eu
# A desktop sandbox: no runner, so no agent, without its display.
if [ "$1" != stop ] && [ -x ${DESKTOP_SESSION} ]; then ${DESKTOP_SESSION} up; fi
if [ -d /run/systemd/system ]; then exec systemctl "$1" ${RUNNER_SERVICE}; fi
alive() { grep -qs 'populated 1' ${RUNNER_CGROUP}/cgroup.events; }
wait_until() { n=0; until "$@"; do n=$((n + 1)); [ "$n" -le 100 ] || return 1; sleep 0.2; done; }
dead() { ! alive; }
stop() {
  alive || return 0
  # Like systemd: ask every process of the runner to end, then kill what is left.
  kill -TERM $(cat ${RUNNER_CGROUP}/cgroup.procs) 2>/dev/null || true
  wait_until dead || { echo 1 > ${RUNNER_CGROUP}/cgroup.kill; wait_until dead; }
}
start() {
  if alive || [ ! -f ${SANDBOX_ENV_FILE} ]; then return 0; fi
  mkdir -p ${RUNNER_CGROUP}
  setsid sh ${RUNNER_LOOP} </dev/null >>/var/log/funny-runner.log 2>&1 &
  wait_until alive
}
case "$1" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  *) echo "usage: $0 start|stop|restart" >&2; exit 2 ;;
esac
CONTROL
sudo chmod 755 ${RUNNER_CONTROL}

if [ -d /run/systemd/system ]; then
sudo tee /etc/systemd/system/${RUNNER_SERVICE} >/dev/null <<UNIT
[Unit]
Description=funny sandbox runner
After=network-online.target
Wants=network-online.target
ConditionPathExists=$ENV_FILE

[Service]
User=$RUN_USER
WorkingDirectory=$INSTALL_DIR/packages/runtime
EnvironmentFile=$ENV_FILE
Environment=HOME=$RUN_HOME
Environment=FUNNY_DATA_DIR=$RUN_HOME/.funny-runner
$CLAUDE_ENV_LINE
$SANDBOX_ENV_LINE
ExecStart=$BUN $RUNNER_ENTRY
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable ${RUNNER_SERVICE} >/dev/null 2>&1
fi
echo "$FUNNY_COMMIT" > "${INSTALLED_COMMIT_FILE}"
echo "funny runner $FUNNY_COMMIT installed"
`;

/**
 * Environment the install script needs for `build`. `buildNative` compiles
 * native-git and preinstalls the browser's Chrome too: worth it once per
 * template, too slow for an on-the-fly install.
 */
export function runnerInstallEnv(build: RunnerBuild, options: { buildNative?: boolean } = {}) {
  const env: Record<string, string> = {};
  env.FUNNY_REPO_URL = build.repoUrl;
  env.FUNNY_COMMIT = build.commit;
  if (options.buildNative) {
    env.FUNNY_BUILD_NATIVE = '1';
    // A template is built once; preinstalling the browser there spares every sandbox the download.
    env.FUNNY_PREINSTALL_BROWSER = '1';
  }
  return env;
}

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** One shell command that writes `script` to a temp file and runs it with `env`. */
export function scriptCommand(script: string, env: Record<string, string>): string {
  const assignments = Object.entries(env)
    .map(([key, value]) => `${key}=${shellQuote(value)}`)
    .join(' ');
  return [
    `cat > /tmp/funny-install-runner.sh <<'FUNNY_INSTALL_EOF'`,
    script,
    'FUNNY_INSTALL_EOF',
    `${assignments} bash /tmp/funny-install-runner.sh`,
  ].join('\n');
}

/**
 * What the machine of a variant needs besides the runner, installed before it;
 * undefined for one that the provider's image already covers.
 */
export function variantInstallScript(variant: SandboxVariant): string | undefined {
  return sandboxVariantHas(variant, 'desktop') ? DESKTOP_INSTALL_SCRIPT : undefined;
}

/** Install `build` on the fly with a system's `installScript`, in a sandbox started from the provider's image. */
export function runnerInstallCommand(build: RunnerBuild, installScript: string): string {
  return scriptCommand(installScript, runnerInstallEnv(build));
}

/** Make `parent` (a checked absolute path), the sandbox user's own. */
export const linuxProjectParentCommand = (parent: string) =>
  `sudo mkdir -p '${parent}' && sudo chown "$(id -un)" '${parent}'`;

/**
 * The per-sandbox runner env file. Values are restricted to URL/token
 * characters so no quoting or escaping is needed in systemd's EnvironmentFile
 * format; anything else is refused.
 */
export function runnerEnvFile(env: Record<string, string>): Result<string, string> {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) return err(`invalid env key ${key}`);
    if (!/^[A-Za-z0-9._:/@%+=,~-]+$/.test(value)) return err(`unsafe env value for ${key}`);
    lines.push(`${key}=${value}`);
  }
  return ok(lines.join('\n'));
}

/** A template built before the control script existed only has the systemd unit. */
const controlRunner = (action: 'start' | 'stop' | 'restart') =>
  `if [ -x ${RUNNER_CONTROL} ]; then sudo ${RUNNER_CONTROL} ${action}; else sudo systemctl ${action} ${RUNNER_SERVICE}; fi`;

/** For a provider without a stop call: end the runner cleanly, its disk writes flushed. */
export const STOP_RUNNER_COMMAND = `${controlRunner('stop')} && sync`;
/** Start the runner again with the env file it already has; a no-op while it runs. */
export const START_RUNNER_COMMAND = controlRunner('start');

/** Lasts as long as a runner started without systemd; ends within seconds of its stop. */
export const WAIT_FOR_RUNNER_END_COMMAND = `while grep -qs 'populated 1' ${RUNNER_CGROUP}/cgroup.events; do sleep 5; done`;

const RESTART_RUNNER = controlRunner('restart');

/** Write the env file (root-only) from inside the command, then (re)start the runner. */
const inlineStart = (envFile: string) =>
  [
    'sudo install -d -m 700 /etc/funny',
    `sudo tee ${SANDBOX_ENV_FILE} >/dev/null <<'FUNNY_ENV_EOF'`,
    envFile,
    'FUNNY_ENV_EOF',
    `sudo chmod 600 ${SANDBOX_ENV_FILE}`,
    RESTART_RUNNER,
  ].join('\n');

/** Move an uploaded env file into place (root-only), remove the upload, then (re)start the runner. */
const stagedStart = (staged: string) =>
  [
    'sudo install -d -m 700 /etc/funny',
    `sudo install -m 600 -o root -g root ${shellQuote(staged)} ${SANDBOX_ENV_FILE}; moved=$?`,
    `rm -f ${shellQuote(staged)}`,
    '[ "$moved" -eq 0 ] || exit "$moved"',
    RESTART_RUNNER,
  ].join('\n');

/** Write the per-sandbox runner env and (re)start the runner, in one command. */
export function startRunnerCommand(env: Record<string, string>): Result<string, string> {
  return runnerEnvFile(env).map(inlineStart);
}

/**
 * The command that starts the runner with `envFile`. A provider that writes
 * files gets the env file (tokens included) outside any command, since a
 * provider may keep its commands (Boat does): it lands in the sandbox user's
 * home and the command only moves it into place. Otherwise the command carries it.
 */
export function linuxStartCommand(
  provider: SandboxProvider,
  handle: SandboxHandle,
  envFile: string,
): ResultAsync<string, SandboxError> {
  const writeFile = provider.writeFile?.bind(provider);
  if (!writeFile) return okAsync(inlineStart(envFile));
  return provider
    .exec(handle, 'printf %s "$HOME"')
    .andThen((run) => {
      const home = run.stdout.trim();
      return run.exitCode === 0 && home.startsWith('/')
        ? okAsync(home)
        : errAsync<string, SandboxError>({
            kind: 'provider',
            message: 'cannot read the sandbox home',
          });
    })
    .andThen((home) => {
      const staged = `${home}/.funny-runner-env-${randomUUID()}`;
      return writeFile(handle, staged, `${envFile}\n`).map(() => stagedStart(staged));
    });
}
