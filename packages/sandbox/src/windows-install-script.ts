/**
 * The funny runner on a Windows sandbox (openspec sandbox-desktop-variants, D6),
 * beside `runner-install-script.ts`, which is for Linux. The provider runs each
 * command in Git Bash as the signed-in user, an administrator.
 *
 * The runner is a scheduled task of that user, not a service: a program started
 * by a service, or by a provider's command, has no desktop, and there Windows
 * lists no windows. The task starts at sign-in, which the machine does by itself
 * when it boots, and does nothing until the env file exists.
 *
 * Bun and git read a project path such as `/home/me/app` as `C:\home\me\app`,
 * while Git Bash has its own `/home`: mounting the drive's folder there gives
 * the runner, git and the agent's shell one directory.
 */

const DIR = 'C:/funny-sandbox';
const ENV_FILE = `${DIR}/sandbox.env`;
const LOG_FILE = `${DIR}/runner.log`;
const INSTALL_DIR = 'C:/funny';
const TASK = 'funny-runner';

/**
 * InstaBox turns off Git Bash's translation of `/c/…` arguments for the
 * commands it runs, so git would clone into `C:\c\…`.
 */
const TRANSLATE_PATHS = 'unset MSYS2_ARG_CONV_EXCL';

/** Git Bash's own folders: a project cannot live under one of these names. */
const GIT_BASH_FOLDERS = 'bin|cmd|dev|etc|mingw32|mingw64|proc|tmp|ucrt64|usr|?';

/** What agent-desktop needs; without it the program ends with code 127 and no message. */
export const WINDOWS_DESKTOP_INSTALL_SCRIPT = String.raw`#!/usr/bin/env bash
set -euo pipefail
${TRANSLATE_PATHS}
RUNTIME=/c/Windows/System32/vcruntime140.dll
if [ ! -f "$RUNTIME" ]; then
  curl -fsSL --retry 3 -o /tmp/funny-vc.exe https://aka.ms/vs/17/release/vc_redist.x64.exe
  # 3010 asks for a restart, which its files do not need.
  MSYS2_ARG_CONV_EXCL='*' /tmp/funny-vc.exe /install /quiet /norestart || [ "$?" = 3010 ] || true
fi
[ -f "$RUNTIME" ] || { echo "the Visual C++ runtime did not install" >&2; exit 1; }
echo "funny desktop installed"
`;

export const WINDOWS_RUNNER_INSTALL_SCRIPT = String.raw`#!/usr/bin/env bash
set -euo pipefail
${TRANSLATE_PATHS}
: "$FUNNY_REPO_URL" "$FUNNY_COMMIT"
MARKER="${INSTALL_DIR}/.funny-commit"
if [ -f "$MARKER" ] && [ "$(cat "$MARKER")" = "$FUNNY_COMMIT" ]; then
  echo "funny runner $FUNNY_COMMIT already installed"
  exit 0
fi

# The runner's folder holds its tokens: its user and the administrators only.
mkdir -p "${DIR}/bin"
MSYS2_ARG_CONV_EXCL='*' icacls '${DIR}' /inheritance:r /grant:r "$USERNAME:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' >/dev/null

# Defender reads each file that Bun writes: 280 s for the dependencies, 33 s
# without it. It is told to skip funny's own install, and only while that runs.
defender() {
  powershell -NoProfile -Command "$1-MpPreference -ExclusionPath 'C:\funny',\"\$env:USERPROFILE\.bun\" -ExclusionProcess 'bun.exe' -ErrorAction SilentlyContinue" >/dev/null 2>&1 || true
}
trap 'defender Remove' EXIT
defender Add

git config --global core.longpaths true
mkdir -p "${INSTALL_DIR}"
cd "${INSTALL_DIR}"
[ -d .git ] || git init -q
git remote remove origin 2>/dev/null || true
git remote add origin "$FUNNY_REPO_URL"
git fetch -q --depth 1 origin "$FUNNY_COMMIT"
git checkout -q --force --detach FETCH_HEAD

# The Bun version this commit pins.
BUN_DIR="$(cygpath "$USERPROFILE")/.bun/bin"
export PATH="$(cygpath '${DIR}/bin'):$BUN_DIR:$PATH"
if ! command -v bun >/dev/null 2>&1; then
  BUN_VERSION="$(sed -n 's/.*"packageManager": *"bun@\([0-9.]*\)".*/\1/p' package.json)"
  curl -fsSL --retry 3 -o /tmp/funny-bun.ps1 https://bun.com/install.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w /tmp/funny-bun.ps1)" -Version "$BUN_VERSION" >/tmp/funny-bun.log 2>&1 || { tail -n 5 /tmp/funny-bun.log >&2; exit 1; }
fi
bun install --frozen-lockfile >/tmp/funny-bun-install.log 2>&1 || bun install >/tmp/funny-bun-install.log 2>&1 || { tail -n 15 /tmp/funny-bun-install.log >&2; exit 1; }

# The newest Windows build of a GitHub project's program. Never fatal.
github_tool() {
  command -v "$1" >/dev/null 2>&1 && return 0
  local tag work
  tag="$(curl -fsSLI --max-time 30 -o /dev/null -w '%{url_effective}' "https://github.com/$2/releases/latest")" || return 1
  tag="$(basename "$tag")"
  work="$(mktemp -d)"
  curl -fsSL --max-time 120 -o "$work/tool.zip" "https://github.com/$2/releases/download/$tag/$(printf "$3" "$(printf %s "$tag" | tr -d v)")" || return 1
  unzip -q "$work/tool.zip" -d "$work/files" || return 1
  find "$work/files" -name "$1.exe" -exec cp {} '${DIR}/bin/' ';'
  command -v "$1" >/dev/null 2>&1
}
# git's credential helper and pull requests need the GitHub CLI; the text search needs ripgrep.
github_tool gh cli/cli 'gh_%s_windows_amd64.zip' || echo "GitHub CLI install failed"
github_tool rg BurntSushi/ripgrep 'ripgrep-%s-x86_64-pc-windows-msvc.zip' || echo "ripgrep install failed"

# In a template, run the runner from its bundle (see the Linux installer).
# Before Claude Code, since the build empties dist/. Never fatal.
RUNNER_ENTRY="src/index.ts"
if [ "$(printenv FUNNY_BUILD_NATIVE || true)" = "1" ]; then
  if timeout 180 bun run --cwd packages/runtime build >/tmp/funny-runner-bundle.log 2>&1 && [ -f packages/runtime/dist/index.js ]; then
    RUNNER_ENTRY="dist/index.js"
  else
    echo "runner bundle failed (slower starts), see /tmp/funny-runner-bundle.log"
  fi
fi

# The Claude Code version this commit pins. Never fatal: the runner reports it as missing.
# The executable is the platform package's own file: Bun links .bin/claude straight to it and
# never runs the install script that would put it in the main package's bin/claude.exe.
CLAUDE_PREFIX="${INSTALL_DIR}/packages/runtime/dist/tools/claude-code"
CLAUDE_EXE="$CLAUDE_PREFIX/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe"
CLAUDE_LINE=""
if timeout 300 sh scripts/install-claude-code.sh "$CLAUDE_PREFIX" >/tmp/funny-claude-code-install.log 2>&1 &&
  "$CLAUDE_EXE" --version >>/tmp/funny-claude-code-install.log 2>&1; then
  CLAUDE_LINE="\$env:CLAUDE_BINARY_PATH = '$CLAUDE_EXE'"
else
  echo "Claude Code install failed, see /tmp/funny-claude-code-install.log"
fi

# The browser engine's Chrome, in the template only (see the Linux installer). Never fatal.
if [ "$(printenv FUNNY_PREINSTALL_BROWSER || true)" = "1" ]; then
  AB_BIN="$(cd packages/runtime && bun -e "import { resolveAgentBrowserBinary } from './src/services/browser-engine/agent-browser.ts'; process.stdout.write('AB_BIN=' + (resolveAgentBrowserBinary() ?? '') + String.fromCharCode(10))" 2>/dev/null | sed -n 's/^AB_BIN=//p' | tail -1)" || AB_BIN=""
  if [ -n "$AB_BIN" ]; then
    AB_HOME="$(cygpath -w "$USERPROFILE")\\.funny-runner\\provider-tools\\agent-browser"
    mkdir -p "$(cygpath "$AB_HOME")"
    HOME="$AB_HOME" USERPROFILE="$AB_HOME" timeout 240 "$(cygpath "$AB_BIN")" install >/tmp/funny-agent-browser-install.log 2>&1 ||
      echo "agent-browser Chrome install failed, see /tmp/funny-agent-browser-install.log"
  fi
fi

{
  printf '%s\n' "$CLAUDE_LINE" "\$entry = '$RUNNER_ENTRY'"
  cat <<'RUNNER'
$envFile = '${ENV_FILE}'
if (-not (Test-Path $envFile)) { exit 0 }
foreach ($line in Get-Content $envFile) {
  if ($line) { $name, $value = $line -split '=', 2; Set-Item "env:$name" $value }
}
$env:FUNNY_DATA_DIR = "$env:USERPROFILE\.funny-runner"
$env:CLAUDE_CODE_GIT_BASH_PATH = 'C:\Program Files\Git\bin\bash.exe'
# Git's own bash before the one Windows keeps for its Linux subsystem.
$env:PATH = "C:\funny-sandbox\bin;$env:USERPROFILE\.bun\bin;C:\Program Files\Git\bin;$env:PATH"
Set-Location '${INSTALL_DIR}/packages/runtime'
while ($true) {
  cmd /c "bun $entry >> ${LOG_FILE} 2>&1"
  Start-Sleep 2
}
RUNNER
} > '${DIR}/runner.ps1'

cat > '${DIR}/control.ps1' <<'CONTROL'
# (Re)start the runner on the signed-in desktop.
$ErrorActionPreference = 'Stop'
foreach ($n in 1..120) {
  if (Get-Process explorer -ErrorAction SilentlyContinue) { break }
  if ($n -eq 120) { throw 'the desktop of this sandbox did not sign in' }
  Start-Sleep -Milliseconds 500
}
function Runner { Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*runner.ps1*' } }
Stop-ScheduledTask -TaskName '${TASK}'
Runner | ForEach-Object { cmd /c "taskkill /PID $($_.ProcessId) /T /F >nul 2>&1" }
Start-ScheduledTask -TaskName '${TASK}'
foreach ($n in 1..40) {
  if (Runner) { exit 0 }
  Start-Sleep -Milliseconds 250
}
throw 'the runner of this sandbox did not start on its desktop'
CONTROL

cat > /tmp/funny-task.ps1 <<'TASK'
$ErrorActionPreference = 'Stop'
$who = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ${DIR}/runner.ps1'
$principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName '${TASK}' -Action $action -Principal $principal -Settings $settings -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $who) -Force | Out-Null
TASK
powershell -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w /tmp/funny-task.ps1)"

echo "$FUNNY_COMMIT" > "$MARKER"
echo "funny runner $FUNNY_COMMIT installed"
`;

/** Write the env file, in the folder only the runner's user reads, and (re)start the runner. */
export const windowsStartCommand = (envFile: string) =>
  [
    TRANSLATE_PATHS,
    `cat > '${ENV_FILE}' <<'FUNNY_ENV_EOF' || exit 1`,
    envFile,
    'FUNNY_ENV_EOF',
    `powershell -NoProfile -ExecutionPolicy Bypass -File '${DIR}/control.ps1'`,
  ].join('\n');

/** Make `parent` (a checked absolute path) and let Git Bash see the same folder the runner does. */
export const windowsProjectParentCommand = (parent: string) => {
  const top = parent.split('/')[1] ?? '';
  return [
    TRANSLATE_PATHS,
    `case '${top}' in ''|${GIT_BASH_FOLDERS}) echo "a Windows sandbox cannot hold a project under /${top}" >&2; exit 1 ;; esac`,
    `mkdir -p 'C:${parent}' || exit 1`,
    `grep -q '^C:/${top} ' /etc/fstab || echo 'C:/${top} /${top} none binary,posix=0,noacl,user 0 0' >> /etc/fstab`,
  ].join('\n');
};
