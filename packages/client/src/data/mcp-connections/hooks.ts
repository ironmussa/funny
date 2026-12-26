import type { McpConnectionSummary } from '@/lib/api/mcp-connections';

import { useDataQuery } from '../hooks';
import { mcpConnectionsQuery } from './queries';

const NONE: McpConnectionSummary[] = [];

/**
 * The caller's sign-ins to the project's MCP servers, by name; empty while
 * loading or without a project. `failed`: they could not be read, which is not
 * the same as having none.
 */
export function useMcpConnections(projectId: string | undefined) {
  const query = { ...mcpConnectionsQuery(projectId ?? ''), enabled: projectId !== undefined };
  const { data, isError } = useDataQuery(query);
  return { connections: data ?? NONE, failed: isError };
}
