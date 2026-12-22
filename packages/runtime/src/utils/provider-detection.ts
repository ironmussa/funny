/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 */

/**
 * Auto-detection of available agent providers at startup.
 * Checks for CLI binaries and SDKs for each provider.
 */

import { accessSync, constants as fsConstants, existsSync } from 'fs';
import { delimiter as pathDelimiter, extname, join as pathJoin } from 'path';

import {
  describeClaudeExecutableError,
  isClaudeExecutableOld,
  resolveClaudeExecutable,
  type ClaudeExecutableSource,
} from '@funny/core/agents/claude-executable';
import type { AgentProvider } from '@funny/shared';
import { CLAUDE_CODE_MIN_VERSION } from '@funny/shared/claude-code-version';
import { standaloneAssetsDir } from '@funny/shared/lib/standalone-assets';
import { claudeModelsAbove } from '@funny/shared/models';
import { resolveSpawnCommand, type SpawnConfig } from '@funny/shared/provider-manifest';

import { log } from '../lib/logger.js';

export interface ProviderAvailability {
  available: boolean;
  sdkAvailable: boolean;
  cliAvailable: boolean;
  cliPath?: string;
  cliVersion?: string;
  error?: string;
  /** Claude only: where its executable came from. */
  source?: ClaudeExecutableSource;
  /** Claude only: why the executable in use is not the one a user expects, or is old. */
  warning?: string;
  /** Claude only: the executable is older than funny supports, or its version cannot be read. */
  outdated?: boolean;
  /** Claude only: the models this executable is too old for, with the version each needs. */
  droppedModels?: { model: string; needs: string }[];
}

let cachedCodex: ProviderAvailability | null = null;

/**
 * Claude is available when the runner has a Claude Code executable (openspec
 * `claude-cli-from-host`): the SDK's JavaScript is part of the runner, so only
 * the executable can be missing.
 */
function checkClaudeAvailability(): ProviderAvailability {
  const resolved = resolveClaudeExecutable();
  if (resolved.isErr()) {
    return {
      available: false,
      sdkAvailable: true,
      cliAvailable: false,
      error: describeClaudeExecutableError(resolved.error),
    };
  }
  const { path, version, source, skipped } = resolved.value;
  const warnings: string[] = [];
  if (isClaudeExecutableOld(resolved.value)) {
    warnings.push(
      `Claude Code ${version} is older than funny supports (${CLAUDE_CODE_MIN_VERSION}): read-only threads will not start. Update Claude Code on this runner.`,
    );
  } else if (version === null) {
    warnings.push(
      'The version of this Claude Code could not be read: read-only threads will not start.',
    );
  }
  if (skipped) {
    warnings.push(
      `Your own Claude Code (${skipped.path}, ${skipped.version ?? 'unknown version'}) is older than funny supports (${CLAUDE_CODE_MIN_VERSION}), so funny uses its own install.`,
    );
  }
  return {
    available: true,
    sdkAvailable: true,
    cliAvailable: true,
    cliPath: path,
    cliVersion: version ?? undefined,
    source,
    warning: warnings.length > 0 ? warnings.join(' ') : undefined,
    outdated: version === null || isClaudeExecutableOld(resolved.value),
    droppedModels: claudeModelsAbove(version),
  };
}

/** Check if the Codex SDK can be loaded. */
async function checkCodexSDK(): Promise<boolean> {
  try {
    await import('@openai/codex-sdk');
    return true;
  } catch {
    return false;
  }
}

/**
 * Codex runs through the official SDK. The SDK owns CLI resolution, including
 * a CODEX_BINARY_PATH/CODEX_BIN override when provided to the process adapter.
 */
async function checkCodexAvailability(): Promise<ProviderAvailability> {
  const sdkAvailable = await checkCodexSDK();
  let cliAvailable = false;
  let error: string | undefined;
  if (sdkAvailable) {
    try {
      const { Codex } = await import('@openai/codex-sdk');
      const override = process.env.CODEX_BINARY_PATH || process.env.CODEX_BIN;
      if (override && !commandOnPath(override)) throw new Error('Codex executable not found.');
      // Construction resolves the native dependency without starting an agent.
      new Codex({ codexPathOverride: override });
      cliAvailable = true;
    } catch {
      error = 'Codex CLI not found. Install Codex on this runner to continue setup.';
    }
  }
  return {
    available: sdkAvailable && cliAvailable,
    sdkAvailable,
    cliAvailable,
    cliPath: process.env.CODEX_BINARY_PATH ?? process.env.CODEX_BIN,
    error: !sdkAvailable ? 'Codex SDK not found. Run: bun add @openai/codex-sdk' : error,
  };
}

/**
 * Get all available providers. Codex is detected once (it imports its SDK);
 * call resetProviderCache() to force re-detection. Claude is resolved on every
 * call: Claude Code updates itself, and the start check reads its version
 * fresh, so what the runner advertises (`droppedModels`) must too. The
 * resolver caches the version by the file's identity, so this costs a few stats.
 */
export async function getAvailableProviders(): Promise<Map<AgentProvider, ProviderAvailability>> {
  cachedCodex ??= await checkCodexAvailability();
  return new Map<AgentProvider, ProviderAvailability>([
    ['claude', checkClaudeAvailability()],
    ['codex', cachedCodex],
  ]);
}

/** Reset the cached provider detection results. */
export function resetProviderCache(): void {
  cachedCodex = null;
  pathResolveCache.clear();
}

// ── Manifest-driven availability (model-picker-availability §1) ──────────────
// Whether each ACTIVE provider can actually run on this runner, derived
// generically from its manifest's resolved spawn command (env override → npx →
// binary, via resolveSpawnCommand) being resolvable on PATH. This is the single
// availability signal the client picker gates on; claude is special-cased (it
// has no ACP manifest), and the non-ACP bundled backends are available in v1.

const pathResolveCache = new Map<string, boolean>();

/** Does `command` resolve to an executable on PATH (or as a direct path)?
 *  Shell-free (no subprocess) to avoid any injection from manifest-supplied
 *  commands. Cached per command; cleared by resetProviderCache. */
function commandOnPath(command: string): boolean {
  const cached = pathResolveCache.get(command);
  if (cached !== undefined) return cached;
  const win = process.platform === 'win32';
  const pathExts = win
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [];
  // A command that already names its extension (`C:\bun\bun.exe`) is tried as is.
  const named = pathExts.some((ext) => ext.toLowerCase() === extname(command).toLowerCase());
  const exts = win ? (named ? [''] : pathExts) : [''];
  const hasSep = command.includes('/') || (win && command.includes('\\'));
  const bases = hasSep
    ? [command]
    : (process.env.PATH ?? '')
        .split(pathDelimiter)
        .filter(Boolean)
        .map((dir) => pathJoin(dir, command));
  const executable = (p: string): boolean => {
    try {
      if (win) return existsSync(p);
      accessSync(p, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  const ok = bases.some((base) => exts.some((ext) => executable(base + ext)));
  pathResolveCache.set(command, ok);
  return ok;
}

/** An active ACP provider (built-in or external) with the spawn config needed
 *  to decide availability. The caller (which has manifest access via
 *  `@funny/core/agents`) supplies these — keeps this module free of the heavy
 *  agents barrel. */
/**
 * Whether the command a provider's manifest starts is on this runner. Asked
 * before a probe is spawned: on Windows a probe goes through a shell, so a
 * missing CLI started a shell anyway and failed as an unexplained closed
 * connection.
 */
export function providerCommandInstalled(
  spawn: ProviderSpawnRef['spawn'],
  env: Record<string, string | undefined> = process.env,
): boolean {
  return commandOnPath(resolveSpawnCommand(spawn, env).command);
}

export interface ProviderSpawnRef {
  id: string;
  spawn: SpawnConfig;
}

/**
 * The active providers that can actually run on this runner. Manifest-driven:
 * - claude → existing SDK/CLI detection (no ACP manifest);
 * - each supplied ACP provider → its RESOLVED spawn command (env/npx precedence
 *   via resolveSpawnCommand) on PATH;
 * - pi / deepagent / llm-api → available in v1 (SDK/key/config-based, not gated here),
 *   except deepagent in a standalone executable, which ships neither its server
 *   script nor the `deepagents` packages it runs under Bun.
 *
 * `deps` is injectable for tests (no real PATH probing / env).
 */
export async function resolveProviderAvailability(
  acpProviders: ProviderSpawnRef[],
  deps: {
    commandExists?: (cmd: string) => boolean;
    env?: Record<string, string | undefined>;
    standalone?: boolean;
  } = {},
): Promise<string[]> {
  const commandExists = deps.commandExists ?? commandOnPath;
  const env = deps.env ?? process.env;
  const available: string[] = [];

  // claude — always-on, special-cased
  const detected = await getAvailableProviders();
  if (detected.get('claude')?.available) available.push('claude');
  if (detected.get('codex')?.available) available.push('codex');

  // non-ACP bundled backends — available in v1 (not gated by a CLI on PATH)
  available.push('pi');
  if (!(deps.standalone ?? standaloneAssetsDir() !== null)) available.push('deepagent');
  available.push('llm-api');

  // active ACP providers (built-in + external) — resolved spawn command on PATH
  for (const p of acpProviders) {
    if (commandExists(resolveSpawnCommand(p.spawn, env).command)) available.push(p.id);
  }

  return available;
}

/** Log detected providers to console. */
export async function logProviderStatus(): Promise<void> {
  const providers = await getAvailableProviders();
  for (const [name, info] of providers) {
    if (info.available) {
      log.info(`Provider ${name}: available`, {
        namespace: 'server',
        provider: name,
        cliPath: info.cliPath,
        cliVersion: info.cliVersion,
      });
    } else {
      log.info(`Provider ${name}: not available`, {
        namespace: 'server',
        provider: name,
        error: info.error ?? 'unknown error',
      });
    }
  }
}
