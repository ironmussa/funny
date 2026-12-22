/**
 * How a Codex thread is configured: the sandbox and approval policy funny's
 * permission modes map to, the reasoning effort, and the `-c` overrides the
 * app server starts with (raw reasoning, funny's MCP servers, a read-only
 * agent's permission profile, Codex's question tool).
 */
import { homedir } from 'os';

import { isJsonObject, type JsonObject, type JsonValue } from '@funny/shared/json';

import type { GitWritePaths } from './git-metadata.js';
import { codexNetworkPolicyOverrides } from './network-policy.js';
import { codexReadOnlyOverrides, providerLoginPaths } from './read-only.js';
import type { ClaudeProcessOptions } from './types.js';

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
  options: Pick<
    ClaudeProcessOptions,
    'env' | 'readOnly' | 'readOnlyHiddenPaths' | 'disallowedTools' | 'networkPolicy'
  >,
  mcpConfig: JsonObject,
  /** What an agent held to a network policy may write of the repository's git folders. */
  git?: GitWritePaths,
): string[] {
  const overrides = ['show_raw_agent_reasoning=true', ...tomlOverrides(mcpConfig)];
  if (options.readOnly) {
    const logins = providerLoginPaths({ ...process.env, ...options.env });
    const hidden = [...(options.readOnlyHiddenPaths ?? []), ...logins];
    overrides.push(...codexReadOnlyOverrides(homedir(), hidden));
  } else if (!options.disallowedTools?.includes('AskUserQuestion')) {
    overrides.push(REQUEST_USER_INPUT_FEATURE);
  }
  if (options.networkPolicy) {
    overrides.push(...codexNetworkPolicyOverrides(options.networkPolicy, git));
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
 * would make Codex ignore that profile. The same goes for an agent held to a
 * network policy, whatever its mode: its profile works in the checkout without
 * network. In plan mode it gets the read-only sandbox, which has none either.
 */
export function codexThreadSandbox(
  options: ClaudeProcessOptions,
  permissionMode: string | undefined,
): CodexSandboxOptions | null {
  if (options.readOnly) return null;
  if (!options.networkPolicy || permissionMode === 'plan') {
    return resolveCodexSandboxOptions(permissionMode);
  }
  return null;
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
