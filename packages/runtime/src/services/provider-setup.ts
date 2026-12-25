import { spawn } from 'child_process';
import { existsSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import { delimiter, dirname, join } from 'path';

import {
  resetClaudeExecutableCache,
  resolveClaudeExecutable,
  type ClaudeExecutableSource,
} from '@funny/core/agents/claude-executable';
import { buildChildEnv } from '@funny/shared/lib/child-env';

import { DATA_DIR } from '../lib/data-dir.js';
import type { ClaudeProfileRouteOptions } from '../utils/agent-profile-options.js';
import { claudeProfileEnv } from '../utils/claude-profile-paths.js';
import { bundledCodexBinary } from '../utils/codex-binary.js';
import {
  getAvailableProviders,
  resetProviderCache,
  type ProviderAvailability,
} from '../utils/provider-detection.js';

// Only these packages can be installed by the UI. Never execute a client-supplied command.
const PROVIDER_INSTALLS = {
  claude: { package: '@anthropic-ai/claude-code', binary: 'claude', login: 'claude auth login' },
  codex: { package: '@openai/codex', binary: 'codex', login: 'codex login --device-auth' },
  pi: { package: '@earendil-works/pi-coding-agent', binary: 'pi', login: 'pi' },
  gemini: { package: '@google/gemini-cli', binary: 'gemini', login: 'gemini' },
  cursor: { package: null, binary: 'cursor-agent', login: 'cursor-agent login' },
  opencode: { package: 'opencode-ai', binary: 'opencode', login: 'opencode auth login' },
  // Google ships agy as a native binary with no npm package: install it by hand
  // on the runner. `agy acp --login` signs in with Google and exits.
  antigravity: { package: null, binary: 'agy', login: 'agy acp --login' },
  // `--device-auth` prints a code to enter in any browser: the runner may have none.
  grok: { package: '@xai-official/grok', binary: 'grok', login: 'grok login --device-auth' },
} as const;

type ProviderId = keyof typeof PROVIDER_INSTALLS;
type InstallState = { state: 'installing' | 'installed' | 'failed'; error?: string };
const jobs = new Map<string, InstallState>();
const installRoot = join(DATA_DIR, 'provider-tools');
const binDir = join(installRoot, 'node_modules', '.bin');

export function isInstallableProvider(id: string): id is ProviderId {
  return Object.hasOwn(PROVIDER_INSTALLS, id);
}

/** Whether funny can install the provider itself: an npm package, or Cursor's script off Windows. */
function canInstall(id: ProviderId): boolean {
  if (id === 'cursor') return process.platform !== 'win32';
  return PROVIDER_INSTALLS[id].package !== null;
}

export function activateProviderTools(): void {
  process.env.PATH = [
    ...new Set([
      binDir,
      dirname(process.execPath),
      join(homedir(), '.local', 'bin'),
      ...(process.env.PATH ?? '').split(delimiter),
    ]),
  ].join(delimiter);
  const installedCodex = join(binDir, 'codex');
  const codex = existsSync(installedCodex) ? installedCodex : bundledCodexBinary();
  if (codex && !process.env.CODEX_BINARY_PATH && !process.env.CODEX_BIN) {
    process.env.CODEX_BINARY_PATH = codex;
  }
  const cursor =
    Bun.which('cursor-agent', { PATH: process.env.PATH }) ??
    Bun.which(join(homedir(), '.local', 'bin', 'agent'));
  if (cursor && !process.env.CURSOR_BINARY_PATH && !process.env.ACP_CURSOR_BIN) {
    process.env.CURSOR_BINARY_PATH = cursor;
  }
  resetProviderCache();
  resetClaudeExecutableCache();
}

export type ProviderAuthState = 'connected' | 'required' | 'unknown' | 'configured';

interface ProviderSetupStatus {
  auth: ProviderAuthState;
  loginCommand?: string;
  loginShell?: string;
  provider: string;
  state: 'manual' | 'missing' | 'bundled' | 'installing' | 'installed' | 'failed';
  installable: boolean;
  login: string | null;
  error?: string;
  /** Claude only: the executable in use. */
  path?: string;
  version?: string | null;
  source?: ClaudeExecutableSource;
  /** Claude only: the executable is older than funny supports, or funny passed over the user's own. */
  warning?: string;
  /** Claude only: models this executable is too old for, with the version each needs. */
  droppedModels?: { model: string; needs: string }[];
  /**
   * Claude only: installing funny's own copy would replace an executable that
   * is too old. Never for an explicit `CLAUDE_BINARY_PATH`, which always wins.
   */
  updateOffered?: boolean;
}

function providerBinary(id: ProviderId): string | null {
  // Claude: the one resolver, so sign-in runs the executable agents run.
  if (id === 'claude')
    return resolveClaudeExecutable().match(
      (e) => e.path,
      () => null,
    );
  const overrides: Partial<Record<ProviderId, string | undefined>> = {
    codex: process.env.CODEX_BINARY_PATH ?? process.env.CODEX_BIN,
    gemini: process.env.GEMINI_BINARY_PATH ?? process.env.ACP_GEMINI_BIN,
    cursor: process.env.CURSOR_BINARY_PATH ?? process.env.ACP_CURSOR_BIN,
    antigravity: process.env.AGY_BINARY_PATH ?? process.env.ACP_ANTIGRAVITY_BIN,
    grok: process.env.GROK_BINARY_PATH ?? process.env.ACP_GROK_BIN,
  };
  // Bun's default lookup can retain the startup PATH after process.env.PATH changes.
  return Bun.which(overrides[id] ?? PROVIDER_INSTALLS[id].binary, { PATH: process.env.PATH });
}

function quoteShell(value: string): string {
  return "'" + value.replaceAll("'", process.platform === 'win32' ? "''" : "'\"'\"'") + "'";
}

// Only emit a fixed login operation, with runner-owned paths safely quoted.
// Restore PATH after login-shell profiles have run, including on an existing daemon.
function loginCommand(id: ProviderId, binary: string, profileEnv?: Record<string, string>): string {
  const args = PROVIDER_INSTALLS[id].login.split(' ').slice(1).map(quoteShell).join(' ');
  const command = `${quoteShell(binary)} ${args}`;
  const instructions = quoteShell(
    'In Pi, type /login and choose your provider. After signing in, return to Funny.',
  );
  const prelude =
    id === 'pi'
      ? process.platform === 'win32'
        ? `Write-Host ${instructions}; `
        : `printf '%s\\n' ${instructions}; `
      : '';
  const path = quoteShell(process.env.PATH ?? '');
  const profilePrelude = Object.entries(profileEnv ?? {})
    .map(([key, value]) =>
      process.platform === 'win32'
        ? `$env:${key}=${quoteShell(value)}; `
        : `export ${key}=${quoteShell(value)}; `,
    )
    .join('');
  return process.platform === 'win32'
    ? `$env:PATH=${path}; ${profilePrelude}${prelude}& ${command}`
    : `export PATH=${path}; ${profilePrelude}${prelude}NO_BROWSER=1 NO_OPEN_BROWSER=1 ${command}`;
}

// Its test loads this module with `import('…?fresh=N')`, which fallow cannot follow.
// fallow-ignore-next-line unused-export
export async function checkProviderAuth(
  id: ProviderId,
  binary: string | null,
  configured = false,
  profileEnv?: Record<string, string>,
): Promise<ProviderAuthState> {
  const envKeys: Partial<Record<ProviderId, string[]>> = {
    claude: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN'],
    codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
    gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    cursor: ['CURSOR_API_KEY'],
    grok: ['XAI_API_KEY'],
  };
  if (configured || envKeys[id]?.some((key) => Boolean(process.env[key]))) return 'configured';
  if (id === 'pi') {
    try {
      const { discoverPiModels } = await import('@funny/core/agents');
      const result = await discoverPiModels();
      // Use the same credential/model discovery as Pi execution, including OAuth and API keys.
      return result.ok ? 'configured' : result.reason === 'auth_required' ? 'required' : 'unknown';
    } catch {
      return 'unknown';
    }
  }
  if (!binary) return 'unknown';
  // These CLIs document status exit codes. Other agents complete auth interactively;
  // never claim a credential file or an installed executable is a valid session.
  // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
  const args = id === 'claude' ? ['auth', 'status'] : id === 'codex' ? ['login', 'status'] : null;
  if (!args) return 'unknown';
  return new Promise((resolve) => {
    try {
      const child = spawn(binary, args, {
        stdio: 'ignore',
        shell: false,
        timeout: 10_000,
        env: buildChildEnv(profileEnv),
      });
      child.once('error', () => resolve('unknown'));
      child.once('close', (code) =>
        // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
        resolve(code === 0 ? 'connected' : code === 1 ? 'required' : 'unknown'),
      );
    } catch {
      resolve('unknown');
    }
  });
}

/** The Claude part of a setup status: the executable in use, or why there is none. */
function claudeExecutableStatus(
  claude: ProviderAvailability | undefined,
): Partial<ProviderSetupStatus> {
  if (!claude) return {};
  if (!claude.cliAvailable) return { error: claude.error };
  return {
    path: claude.cliPath,
    version: claude.cliVersion ?? null,
    source: claude.source,
    warning: claude.warning,
    droppedModels: claude.droppedModels,
    updateOffered: claude.outdated === true && claude.source !== 'env' && canInstall('claude'),
  };
}

export async function providerSetupStatus(
  id: string,
  configured = false,
  options: ClaudeProfileRouteOptions = {},
): Promise<ProviderSetupStatus> {
  if (!isInstallableProvider(id)) {
    return { provider: id, state: 'manual', installable: false, login: null, auth: 'unknown' };
  }
  const job = jobs.get(id);
  if (job?.state === 'installing' || job?.state === 'failed') {
    return { provider: id, ...job, installable: true, login: null, auth: 'unknown' };
  }
  // Detect again: this read is the dialog's "Check again", and the executable
  // below is looked up fresh. A cached availability beside it would describe an
  // executable that was installed or removed since.
  resetProviderCache();
  const available = await getAvailableProviders();
  // Claude is never `bundled`: the SDK is part of the runner, its executable is not.
  const bundled =
    id === 'pi' || (id !== 'codex' && id !== 'claude' && available.get(id)?.sdkAvailable === true);
  const binary = providerBinary(id);
  const profileEnv = id === 'claude' ? claudeProfileEnv(options.claudeConfigDir) : undefined;
  const claude = id === 'claude' ? available.get('claude') : undefined;
  return {
    ...claudeExecutableStatus(claude),
    provider: id,
    state: binary ? 'installed' : bundled ? 'bundled' : 'missing',
    installable: canInstall(id),
    login: PROVIDER_INSTALLS[id].login,
    loginCommand: binary ? loginCommand(id, binary, profileEnv) : undefined,
    loginShell: process.platform === 'win32' ? 'powershell' : 'bash',
    auth: await checkProviderAuth(id, binary, configured, profileEnv),
  };
}

/**
 * Start installing a provider's CLI. `onInstalled` runs once the executable is
 * found and before the status says `installed`, so whoever reads `installed`
 * can rely on what it did (the runner advertising the provider to the server).
 */
export function startProviderInstall(id: string, onInstalled?: () => Promise<void>): boolean {
  if (!isInstallableProvider(id) || !canInstall(id)) return false;
  // A single package directory is shared, so serialize package-manager writes.
  if ([...jobs.values()].some((job) => job.state === 'installing')) return false;
  jobs.set(id, { state: 'installing' });
  try {
    mkdirSync(installRoot, { recursive: true });
    activateProviderTools();
    // Bun's absolute executable is available even when npm/bun are absent from
    // a login shell's PATH. Keep packages under the persistent data directory.
    const useBun = Boolean(process.versions.bun);
    const command = id === 'cursor' ? 'bash' : useBun ? process.execPath : 'npm';
    const args =
      id === 'cursor'
        ? [
            '-o',
            'pipefail',
            '-c',
            'curl --fail --silent --show-error --location https://cursor.com/install | bash',
          ]
        : useBun
          ? // Native CLIs (including Claude) create their executable in postinstall.
            // Trust only the requested package from our fixed allowlist, including on retry.
            // `@latest`, so installing again updates a copy that is already there.
            ['add', '--cwd', installRoot, '--trust', `${PROVIDER_INSTALLS[id].package!}@latest`]
          : [
              'install',
              '--prefix',
              installRoot,
              '--no-audit',
              '--no-fund',
              `${PROVIDER_INSTALLS[id].package!}@latest`,
            ];
    const child = spawn(command, args, { stdio: 'ignore', timeout: 300_000, shell: false });
    child.once('error', () =>
      jobs.set(id, {
        state: 'failed',
        error:
          'Could not start the installer. Check runner tools (Bun or npm; bash and curl for Cursor), then retry.',
      }),
    );
    child.once('close', (code) => {
      if (jobs.get(id)?.state !== 'installing') return;
      if (code !== 0) {
        jobs.set(id, {
          state: 'failed',
          error:
            'Installation failed or timed out. Check runner network access and disk space, then retry.',
        });
        return;
      }
      activateProviderTools();
      if (!providerBinary(id)) {
        jobs.set(id, {
          state: 'failed',
          error: 'Package installed but its executable could not be found on the runner.',
        });
        return;
      }
      const finish = () => jobs.set(id, { state: 'installed' });
      if (onInstalled) void onInstalled().then(finish, finish);
      else finish();
    });
  } catch {
    jobs.set(id, {
      state: 'failed',
      error:
        'Could not prepare installation. Check runner directory permissions and npm availability, then retry.',
    });
  }
  return true;
}
