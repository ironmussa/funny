/**
 * Writable-thread network policy for factory steps (openspec
 * factory-definition-and-measurement, D3): enforces a host allow-list on
 * writable Claude threads through the SDK OS sandbox, and maps an empty list
 * to `network_access=false` on Codex. Fails closed when a provider cannot
 * enforce the requested policy.
 */

import type { Options } from '@anthropic-ai/claude-agent-sdk';

import {
  detectReadOnlySandboxMode,
  escapeSocketPaths,
  type ReadOnlySandboxMode,
} from './read-only.js';

export interface AgentNetworkPolicy {
  /** Hosts the agent's commands may contact; empty means no network access. */
  allow: readonly string[];
}

export type NetworkPolicySupport = { ok: true } | { ok: false; reason: string };

/**
 * Whether `provider` can enforce `policy`.
 * - `claude`: enforces any host allow-list via the SDK OS sandbox (`strictAllowlist: true`).
 * - `codex`: enforces only an empty list (`network_access = false`); refuses non-empty lists.
 * - Any other provider: cannot enforce a network policy.
 */
export function canEnforceNetworkPolicy(
  provider: string,
  policy: AgentNetworkPolicy,
): NetworkPolicySupport {
  if (provider === 'claude') return { ok: true };
  if (provider === 'codex') {
    if (policy.allow.length === 0) return { ok: true };
    return {
      ok: false,
      reason: `Provider "codex" only supports network on or off and cannot enforce a host allow-list (${policy.allow.join(', ')})`,
    };
  }
  return {
    ok: false,
    reason: `Provider "${provider}" cannot enforce a network policy`,
  };
}

/**
 * Claude SDK sandbox settings for a writable thread with a host allow-list:
 * writes to `cwd` stay allowed, unsandboxed commands are refused, and outbound
 * network is limited strictly to `policy.allow`.
 */
export function writableNetworkSandboxSettings(
  cwd: string,
  mode: ReadOnlySandboxMode,
  uid: number,
  policy: AgentNetworkPolicy,
): Options['sandbox'] {
  const denylist = mode === 'socket-denylist';
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    filesystem: denylist
      ? { allowWrite: [cwd], denyRead: escapeSocketPaths(uid) }
      : { allowWrite: [cwd] },
    network: denylist
      ? { allowedDomains: [...policy.allow], strictAllowlist: true, allowAllUnixSockets: true }
      : { allowedDomains: [...policy.allow], strictAllowlist: true },
  };
}

/**
 * Codex `--config` overrides for a network policy. Only an empty allow-list is
 * supported (maps to `sandbox_workspace_write.network_access=false`); a
 * non-empty list fails closed.
 */
export function codexNetworkPolicyOverrides(policy: AgentNetworkPolicy): string[] {
  if (policy.allow.length > 0) {
    throw new Error(
      `Provider "codex" cannot enforce a non-empty host allow-list (${policy.allow.join(', ')})`,
    );
  }
  return ['sandbox_workspace_write.network_access=false'];
}

/** Build Claude SDK sandbox settings for a writable thread using this runner's detected sandbox mode. */
export async function resolveWritableNetworkSandbox(
  cwd: string,
  policy: AgentNetworkPolicy,
): Promise<{ mode: ReadOnlySandboxMode; sandbox: Options['sandbox'] }> {
  const mode = await detectReadOnlySandboxMode();
  return {
    mode,
    sandbox: writableNetworkSandboxSettings(cwd, mode, process.getuid?.() ?? 0, policy),
  };
}
