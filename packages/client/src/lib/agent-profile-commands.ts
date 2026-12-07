/**
 * The Claude subscription login command of an agent execution profile, in the
 * syntax of the shell that runs it. macOS and Linux share the POSIX form;
 * Windows has a PowerShell and a Command Prompt form.
 */

export type LoginShellKind = 'posix' | 'powershell' | 'cmd';

export const LOGIN_SHELL_KINDS: readonly LoginShellKind[] = ['posix', 'powershell', 'cmd'];

const CONFIG_DIR_PLACEHOLDER = '<config-dir>';
const POSIX_SAFE_VALUE = /^[A-Za-z0-9_@%+=:,./~-]+$/;
const LOGIN = 'claude auth login';

/** The profile name as a directory suffix: "Work Claude" → "work-claude". */
export function profileNameSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** The config directory a new profile gets from its name: `~/.claude-<name>`. */
export function defaultProfileConfigDir(name: string): string {
  const slug = profileNameSlug(name);
  return slug ? `~/.claude-${slug}` : '';
}

/** Splits `~`, `~/x` or `~\x` into the part after the home directory. */
function homeRelative(path: string): string | null {
  if (path === '~') return '';
  if (path.startsWith('~/') || path.startsWith('~\\')) return path.slice(2);
  return null;
}

function posixValue(configDir: string): string {
  if (POSIX_SAFE_VALUE.test(configDir)) return configDir;
  const rest = homeRelative(configDir);
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  // `~` is only expanded unquoted, so keep it outside the quotes.
  return rest !== null ? `~/${quote(rest)}` : quote(configDir);
}

function powershellValue(configDir: string): string {
  const escape = (value: string) => value.replace(/[`"$]/g, '`$&');
  const rest = homeRelative(configDir);
  if (rest === null) return `"${escape(configDir)}"`;
  const tail = rest.replaceAll('/', '\\');
  return tail ? `"$HOME\\${escape(tail)}"` : '"$HOME"';
}

function cmdValue(configDir: string): string {
  const rest = homeRelative(configDir);
  if (rest === null) return configDir;
  const tail = rest.replaceAll('/', '\\');
  return tail ? `%USERPROFILE%\\${tail}` : '%USERPROFILE%';
}

/** `claude auth login` with the profile's `CLAUDE_CONFIG_DIR`, for one shell. */
export function buildClaudeLoginCommand(configDir: string, shell: LoginShellKind): string {
  const dir = configDir.trim();
  if (shell === 'powershell') {
    const value = dir ? powershellValue(dir) : CONFIG_DIR_PLACEHOLDER;
    return `$env:CLAUDE_CONFIG_DIR = ${value}; ${LOGIN}`;
  }
  if (shell === 'cmd') {
    const value = dir ? cmdValue(dir) : CONFIG_DIR_PLACEHOLDER;
    return `set "CLAUDE_CONFIG_DIR=${value}" && ${LOGIN}`;
  }
  return `CLAUDE_CONFIG_DIR=${dir ? posixValue(dir) : CONFIG_DIR_PLACEHOLDER} ${LOGIN}`;
}

/** Whether the shells a runner reports are Windows shells. */
export function isWindowsShellList(shells: readonly { id: string }[]): boolean {
  return shells.some(
    (shell) => shell.id === 'powershell' || shell.id === 'pwsh' || shell.id === 'cmd',
  );
}

/** The login shell kind to show first: the runner's OS when known, else the browser's. */
export function preferredLoginShell(
  shells: readonly { id: string }[],
  browserPlatform: string,
): LoginShellKind {
  if (shells.length > 0) return isWindowsShellList(shells) ? 'powershell' : 'posix';
  return /win/i.test(browserPlatform) && !/darwin/i.test(browserPlatform) ? 'powershell' : 'posix';
}
