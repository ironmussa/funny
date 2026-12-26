import { mcpConnectionsApi, type McpConnectionSummary } from '@/lib/api/mcp-connections';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * The caller's sign-ins to a project's MCP servers. A request-shaped list with
 * no realtime event: one that ended while the settings are open shows on the
 * next read.
 */
export function mcpConnectionsQuery(projectId: string) {
  return {
    queryKey: ['mcp-connections', projectId] as const,
    queryFn: (): Promise<McpConnectionSummary[]> => unwrapResult(mcpConnectionsApi.list(projectId)),
    staleTime: 10_000,
  };
}

/** Re-read the list: the member signed in or out. */
export function refreshMcpConnections(projectId: string, layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: mcpConnectionsQuery(projectId).queryKey });
}
