import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { mcpConnectionsApi } from '@/lib/api/mcp-connections';

import { refreshMcpConnections } from './queries';

/**
 * Sign out of an MCP server. Not optimistic: it must not show as signed out
 * while agents still reach the server. The list is re-read on success.
 */
export function signOutOfMcpServer(projectId: string, id: string): ResultAsync<void, DomainError> {
  return mcpConnectionsApi.signOut(projectId, id).map(() => refreshMcpConnections(projectId));
}
