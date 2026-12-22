/**
 * Writable-thread network policy for factory steps (openspec
 * factory-definition-and-measurement, D3): enforces a host allow-list on
 * writable Claude threads through the SDK OS sandbox, and maps an empty list
 * to `network_access=false` on Codex. Fails closed when a provider cannot
 * enforce the requested policy.
 */

import type { Options } from '@anthropic-ai/claude-agent-sdk';

import { gitMetadataDirectories, gitWritePaths, type GitWritePaths } from './git-metadata.js';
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

/** The provider's own web tools: they reach any host, outside the sandbox that holds the commands. */
const WEB_TOOLS = ['WebFetch', 'WebSearch'];

/** The denied tools of a start held to a network policy: the web tools on top of the caller's. */
export function deniedUnderNetworkPolicy(
  denied: string[] | undefined,
  policy: AgentNetworkPolicy | undefined,
): string[] | undefined {
  return policy ? [...new Set([...(denied ?? []), ...WEB_TOOLS])] : denied;
}

/**
 * Claude SDK sandbox settings for a writable thread with a host allow-list:
 * writes to `cwd` stay allowed, and to what a commit needs of its git folders
 * (`gitWritePaths`). Unsandboxed commands are refused, and outbound
 * network is limited strictly to `policy.allow`.
 */
export function writableNetworkSandboxSettings(
  cwd: string,
  mode: ReadOnlySandboxMode,
  uid: number,
  policy: AgentNetworkPolicy,
  git: GitWritePaths = { write: [], protect: [] },
): Options['sandbox'] {
  const allowWrite = [cwd, ...git.write];
  const denyWrite = git.protect;
  const filesystem = denyWrite.length > 0 ? { allowWrite, denyWrite } : { allowWrite };
  const denylist = mode === 'socket-denylist';
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    filesystem: denylist ? { ...filesystem, denyRead: escapeSocketPaths(uid) } : filesystem,
    network: denylist
      ? { allowedDomains: [...policy.allow], strictAllowlist: true, allowAllUnixSockets: true }
      : { allowedDomains: [...policy.allow], strictAllowlist: true },
  };
}

/** The Codex permission profile of an agent held to a network policy. */
const CODEX_PROFILE = 'funny_no_network';

/**
 * Codex `--config` overrides for a network policy: a permission profile that
 * works in the checkout without network and writes only what a commit needs of
 * `git`, and no web search. A profile, because `sandbox_workspace_write` opens
 * whole folders and cannot keep a file of one closed; as in
 * `codexReadOnlyOverrides`, the thread must not pass a sandbox as well (checked
 * with Codex 0.162). Only an empty allow-list is supported; a non-empty list
 * fails closed.
 */
export function codexNetworkPolicyOverrides(
  policy: AgentNetworkPolicy,
  git: GitWritePaths = { write: [], protect: [] },
): string[] {
  if (policy.allow.length > 0) {
    throw new Error(
      `Provider "codex" cannot enforce a non-empty host allow-list (${policy.allow.join(', ')})`,
    );
  }
  const access = [
    ...git.write.map((path) => `${JSON.stringify(path)} = "write"`),
    ...git.protect.map((path) => `${JSON.stringify(path)} = "read"`),
  ];
  return [
    `permissions.${CODEX_PROFILE}.extends=":workspace"`,
    `permissions.${CODEX_PROFILE}.filesystem={ ${access.join(', ')} }`,
    `default_permissions="${CODEX_PROFILE}"`,
    'approval_policy="never"',
    'web_search="disabled"',
  ];
}

/** Build Claude SDK sandbox settings for a writable thread using this runner's detected sandbox mode. */
export async function resolveWritableNetworkSandbox(
  cwd: string,
  policy: AgentNetworkPolicy,
): Promise<{ mode: ReadOnlySandboxMode; sandbox: Options['sandbox'] }> {
  const [mode, gitDirs] = await Promise.all([
    detectReadOnlySandboxMode(),
    gitMetadataDirectories(cwd),
  ]);
  const uid = process.getuid?.() ?? 0;
  const git = gitWritePaths(cwd, gitDirs);
  return { mode, sandbox: writableNetworkSandboxSettings(cwd, mode, uid, policy, git) };
}

/** A connection the sandbox refused, as a sandboxed command's result reports it. */
export interface RefusedConnection {
  host: string;
  /** Null when the report names no port. */
  port: number | null;
}

const VIOLATIONS_BLOCK = /<sandbox_violations>([\s\S]*?)(?:<\/sandbox_violations>|$)/g;
/** `deny network-outbound <host>:<port> (<reason>)`; an IPv6 host is in brackets. */
const NETWORK_DENIAL = /^deny network-outbound (\[[^\]]+\]|[^\s:]+)(?::(\d+))?(?:\s|$)/;

/**
 * The connections the Claude sandbox refused, from a command's result: Claude
 * Code appends a `<sandbox_violations>` block to the result of a sandboxed
 * command, one line per violation, a refused connection written
 * `deny network-outbound <host>:<port> (<reason>)`. Each host and port once,
 * in the order first seen. Other violations (file reads, writes) are left out.
 */
export function refusedConnectionsIn(output: string): RefusedConnection[] {
  const seen = new Map<string, RefusedConnection>();
  for (const block of output.matchAll(VIOLATIONS_BLOCK)) {
    for (const line of block[1].split(/\r?\n/)) {
      const denial = NETWORK_DENIAL.exec(line.trim());
      if (!denial) continue;
      const port = denial[2] ? Number(denial[2]) : null;
      const key = `${denial[1]}:${port ?? ''}`;
      if (!seen.has(key)) seen.set(key, { host: denial[1], port });
    }
  }
  return [...seen.values()];
}
