/**
 * How a Codex thread is configured: the sandbox and approval policy funny's
 * permission modes map to, the reasoning effort, and the `-c` overrides the
 * app server starts with (raw reasoning, funny's MCP servers, a read-only
 * agent's permission profile, Codex's question tool).
 */
import { execFile } from 'child_process';
import { homedir } from 'os';
import { promisify } from 'util';

import { isJsonObject, type JsonObject, type JsonValue } from '@funny/shared/json';

import { codexReadOnlyOverrides } from './read-only.js';
import type { ClaudeProcessOptions } from './types.js';

const execFileAsync = promisify(execFile);

export type CodexReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
export type CodexApprovalPolicy = 'never' | 'on-request' | 'on-failure' | 'untrusted';
export interface CodexSandboxOptions {
  sandboxMode: CodexSandboxMode;
  approvalPolicy: CodexApprovalPolicy;
  networkAccessEnabled?: boolean;
}

/** Codex's own question tool is offered outside plan mode only behind this feature. */
const REQUEST_USER_INPUT_FEATURE = 'features.default_mode_request_user_input=true';

const EFFORTS: ReadonlySet<string> = new Set<CodexReasoningEffort>([
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

function isEffort(effort: string): effort is CodexReasoningEffort {
  return EFFORTS.has(effort);
}

export function normalizeEffort(effort: string | undefined): CodexReasoningEffort | undefined {
  if (!effort) return undefined;
  return isEffort(effort) ? effort : 'high';
}

/**
 * The `-c` overrides the app server starts with: raw reasoning, funny's MCP
 * servers, a read-only agent's permission profile, and Codex's question tool
 * (off for read-only agents, which have nobody to ask, and for agents the
 * caller denies `AskUserQuestion`).
 */
export function codexConfigOverrides(
  options: Pick<ClaudeProcessOptions, 'readOnly' | 'readOnlyHiddenPaths' | 'disallowedTools'>,
  mcpConfig: JsonObject,
): string[] {
  const overrides = ['show_raw_agent_reasoning=true', ...tomlOverrides(mcpConfig)];
  if (options.readOnly) {
    overrides.push(...codexReadOnlyOverrides(homedir(), options.readOnlyHiddenPaths ?? []));
  } else if (!options.disallowedTools?.includes('AskUserQuestion')) {
    overrides.push(REQUEST_USER_INPUT_FEATURE);
  }
  return overrides;
}

/** `{ a: { b: 1 } }` → `['a.b=1']`, values as TOML (inline tables below the second level). */
function tomlOverrides(config: JsonObject, prefix = ''): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    const path = prefix ? `${prefix}.${tomlKey(key)}` : tomlKey(key);
    if (isJsonObject(value) && !prefix) out.push(...tomlOverrides(value, path));
    else out.push(`${path}=${tomlValue(value)}`);
  }
  return out;
}

function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

/** A JSON value as TOML: strings, numbers and booleans read the same; objects become inline tables. */
function tomlValue(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(', ')}]`;
  if (isJsonObject(value)) {
    const fields = Object.entries(value).map(([k, v]) => `${tomlKey(k)} = ${tomlValue(v)}`);
    return `{ ${fields.join(', ')} }`;
  }
  // TOML has no null; an empty string is the closest a config value gets.
  return JSON.stringify(value ?? '');
}

/**
 * The sandbox a Codex thread asks for. A read-only agent asks for none: its
 * permission profile (`default_permissions`) holds it, and a `--sandbox` flag
 * would make Codex ignore that profile.
 */
export function codexThreadSandbox(
  options: ClaudeProcessOptions,
  permissionMode: string | undefined,
): CodexSandboxOptions | null {
  return options.readOnly ? null : resolveCodexSandboxOptions(permissionMode);
}

/**
 * Map Funny's provider-neutral permission modes to Codex's native sandbox.
 *
 * The orchestrator preserves the original Funny mode separately because its
 * generic provider resolver intentionally returns `undefined` for Codex. Use
 * that original value here rather than the resolved SDK-specific value.
 */
export function resolveCodexSandboxOptions(
  permissionMode: string | undefined,
  networkAccessEnabled = isCodexSandboxNetworkAccessEnabled(),
): CodexSandboxOptions {
  switch (permissionMode) {
    case 'plan':
      return { sandboxMode: 'read-only' as const, approvalPolicy: 'never' as const };
    case 'autoEdit':
    case 'bypassPermissions':
      return { sandboxMode: 'danger-full-access' as const, approvalPolicy: 'never' as const };
    case 'ask':
    case 'confirmEdit':
    case 'auto':
    default:
      return {
        sandboxMode: 'workspace-write' as const,
        approvalPolicy: 'on-request' as const,
        networkAccessEnabled,
      };
  }
}

function isCodexSandboxNetworkAccessEnabled(): boolean {
  const value = process.env.FUNNY_CODEX_SANDBOX_NETWORK_ACCESS?.trim().toLowerCase();
  return value === '1' || value === 'true';
}

/**
 * Linked Git worktrees keep their index and object store outside the checked
 * out directory. Codex's workspace-write sandbox otherwise makes `git add`
 * and `git commit` fail when they attempt to write that metadata.
 */
export async function resolveCodexSandboxWritableDirectories(cwd: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'],
      { cwd },
    );
    return [
      ...new Set(
        stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      ),
    ];
  } catch {
    // Scratch threads and non-Git directories do not need extra writable roots.
    return [];
  }
}
