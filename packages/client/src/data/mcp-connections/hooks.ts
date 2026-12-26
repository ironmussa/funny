import type { McpConnectionSummary } from '@/lib/api/mcp-connections';

import { useDataQuery } from '../hooks';
import { mcpConnectionsQuery } from './queries';

const NONE: McpConnectionSummary[] = [];

/** The caller's sign-ins to the project's MCP servers, by name; empty while loading or without a project. */
export function useMcpConnections(projectId: string | undefined): McpConnectionSummary[] {
  const query = { ...mcpConnectionsQuery(projectId ?? ''), enabled: projectId !== undefined };
  return useDataQuery(query).data ?? NONE;
}
