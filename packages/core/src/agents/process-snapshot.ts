/**
 * The process options that decide whether a follow-up can go to a live agent
 * process (`AgentOrchestrator`), or needs a new one.
 */
import type { McpServerEntry, McpServerMap } from './mcp-server-map.js';
import type { AgentNetworkPolicy } from './network-policy.js';
import type { ClaudeProcessOptions } from './types.js';

/**
 * Subset of process options compared to decide whether a follow-up prompt
 * can be issued on a live process via `sendPrompt()` instead of respawning.
 */
export interface ProcessOptionsSnapshot {
  provider: string;
  model: string;
  cwd: string;
  permissionMode: string;
  effort?: string;
  fastMode: boolean;
  redirectChecks: boolean;
  /** Stable JSON of mcpServers — '' when none. */
  mcpServersKey: string;
  /** `StartAgentOptions.secretsKey` — '' when the start delivers no secret. */
  secretsKey: string;
  /** The hosts its commands may reach — '' when they are not limited. */
  networkPolicyKey: string;
  /** The tool lists and policy, which a process applies only as it was created: `toolLimitsKeyOf`. */
  toolLimitsKey: string;
}

/** Stable JSON of mcpServers (keys sorted) — '' when none. */
function mcpServersKeyOf(mcpServers: McpServerMap | undefined): string {
  if (!mcpServers) return '';
  try {
    const sorted: Record<string, McpServerEntry> = {};
    for (const k of Object.keys(mcpServers).sort()) sorted[k] = mcpServers[k];
    return JSON.stringify(sorted);
  } catch {
    return '__unstable__';
  }
}

/** The tool limits of a start, whatever the order of its lists. */
function toolLimitsKeyOf(opts: ToolLimits): string {
  const list = (tools: string[] | undefined) => (tools ? [...new Set(tools)].sort() : null);
  return JSON.stringify([
    opts.toolPolicy ?? 'default',
    list(opts.allowedTools),
    list(opts.disallowedTools),
  ]);
}

type ToolLimits = Pick<ClaudeProcessOptions, 'allowedTools' | 'disallowedTools' | 'toolPolicy'>;

export function snapshotProcessOptions(
  opts: ToolLimits & {
    provider?: string;
    model?: string;
    cwd?: string;
    permissionMode?: string;
    effort?: string;
    fastMode?: boolean;
    redirectChecks?: boolean;
    mcpServers?: McpServerMap;
    secretsKey?: string;
    networkPolicy?: AgentNetworkPolicy;
  },
): ProcessOptionsSnapshot {
  return {
    provider: opts.provider ?? '',
    model: opts.model ?? '',
    cwd: opts.cwd ?? '',
    permissionMode: opts.permissionMode ?? '',
    effort: opts.effort,
    fastMode: opts.fastMode ?? false,
    redirectChecks: opts.redirectChecks ?? false,
    mcpServersKey: mcpServersKeyOf(opts.mcpServers),
    secretsKey: opts.secretsKey ?? '',
    networkPolicyKey: opts.networkPolicy
      ? JSON.stringify([...opts.networkPolicy.allow].sort())
      : '',
    toolLimitsKey: toolLimitsKeyOf(opts),
  };
}

/** Whether a live process started with `prev` can serve a start with `next`. */
export function isCompatibleSnapshot(
  prev: ProcessOptionsSnapshot | undefined,
  next: ProcessOptionsSnapshot,
): boolean {
  if (!prev) return false;
  // Every field of the snapshot gates reuse.
  // SAFETY: `next` is built by snapshotProcessOptions as a plain object
  // literal of exactly the ProcessOptionsSnapshot fields, so its own keys
  // are keys of that type.
  return (Object.keys(next) as (keyof ProcessOptionsSnapshot)[]).every(
    (key) => prev[key] === next[key],
  );
}
