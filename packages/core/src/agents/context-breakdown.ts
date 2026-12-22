import type { SDKControlGetContextUsageResponse } from '@anthropic-ai/claude-agent-sdk';
import type { ContextBreakdown } from '@funny/shared';

/** Rows kept per detail list: the snapshot is persisted client-side per thread. */
const MAX_DETAIL_ROWS = 200;

/** Largest first, at most {@link MAX_DETAIL_ROWS}. */
function largest<T extends { tokens: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.tokens - a.tokens).slice(0, MAX_DETAIL_ROWS);
}

/** `mcp__fallow__audit` → `audit`; a name without the server's prefix is kept. */
function shortToolName(name: string, server: string): string {
  const prefix = `mcp__${server}__`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

/**
 * Map the Claude Agent SDK's `getContextUsage()` response to the provider-neutral
 * {@link ContextBreakdown} carried on `agent:context_usage`. Drops render-only
 * data (the CLI's grid and theme colors) and aggregates MCP tools per server so
 * the snapshot stays small enough to persist client-side.
 */
export function toContextBreakdown(
  usage: SDKControlGetContextUsageResponse,
  capturedAt: Date = new Date(),
): ContextBreakdown {
  const servers = new Map<string, { name: string; tools: number; tokens: number }>();
  for (const tool of usage.mcpTools ?? []) {
    const entry = servers.get(tool.serverName) ?? { name: tool.serverName, tools: 0, tokens: 0 };
    entry.tools += 1;
    entry.tokens += tool.tokens;
    servers.set(tool.serverName, entry);
  }

  return {
    model: usage.model,
    totalTokens: usage.totalTokens,
    maxTokens: usage.maxTokens,
    percentage: usage.percentage,
    categories: (usage.categories ?? []).map((c) => ({
      id: c.id || undefined,
      name: c.name,
      tokens: c.tokens,
      kind: c.kind,
    })),
    mcpServers: [...servers.values()].sort((a, b) => b.tokens - a.tokens),
    memoryFiles: (usage.memoryFiles ?? []).map((f) => ({
      path: f.path,
      type: f.type,
      tokens: f.tokens,
    })),
    mcpTools: largest(
      (usage.mcpTools ?? []).map((t) => ({
        name: shortToolName(t.name, t.serverName),
        server: t.serverName,
        tokens: t.tokens,
        deferred: t.isLoaded === false,
      })),
    ),
    skills: largest(
      (usage.skills?.skillFrontmatter ?? []).map((s) => ({
        name: s.name,
        source: s.pluginName ?? s.source,
        tokens: s.tokens,
      })),
    ),
    agents: largest(
      (usage.agents ?? []).map((a) => ({ name: a.agentType, source: a.source, tokens: a.tokens })),
    ),
    deferredSystemTools: largest(
      (usage.deferredBuiltinTools ?? [])
        .filter((t) => !t.isLoaded)
        .map((t) => ({ name: t.name, tokens: t.tokens })),
    ),
    capturedAt: capturedAt.toISOString(),
  };
}
