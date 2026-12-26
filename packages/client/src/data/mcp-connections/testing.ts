import type { McpConnectionSummary } from '@/lib/api/mcp-connections';

import { getDataLayer } from '../runtime';
import { mcpConnectionsQuery } from './queries';

/** Make `connections` the sign-ins a project's settings show, without a request. */
export function seedMcpConnections(projectId: string, connections: McpConnectionSummary[]): void {
  getDataLayer().queryClient.setQueryData<McpConnectionSummary[]>(
    mcpConnectionsQuery(projectId).queryKey,
    connections,
  );
}
