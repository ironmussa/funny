/**
 * The caller's sign-ins to a project's MCP servers (openspec
 * mcp-sign-in-for-every-agent), for the `mcpConnections` tRPC router. No answer
 * carries a token.
 */

import { failure, type ApiFailure, type McpConnectionsPort } from '@funny/api';
import type { McpConnectionSummary } from '@funny/shared/contracts/mcp-connections';
import { errAsync, okAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import {
  mcpConnectionsService,
  type McpConnectionError,
} from '../../services/mcp-connections/service.js';
import type { McpConnectionRow } from '../../services/mcp-connections/store.js';

function toSummary(row: McpConnectionRow): McpConnectionSummary {
  const endsAt = row.refreshTokenEnc ? null : row.accessExpiresAt;
  // One that cannot be renewed is over at its end, before an agent finds out.
  const active = row.state === 'active' && !(endsAt && Date.parse(endsAt) <= Date.now());
  return {
    id: row.id,
    serverName: row.serverName,
    serverUrl: row.serverUrl,
    state: active ? 'active' : 'ended',
    ...(active && endsAt && { endsAt }),
  };
}

function storageFailure(error: McpConnectionError): ApiFailure {
  log.error('MCP connections storage failure', {
    namespace: 'mcp-connections',
    error: error.message,
  });
  return failure(500, 'Internal error');
}

export const mcpConnectionsPort: McpConnectionsPort = {
  async list(userId, projectId) {
    return mcpConnectionsService
      .list(userId, projectId)
      .map((rows) => rows.map(toSummary))
      .mapErr(storageFailure);
  },
  async signOut(userId, projectId, id) {
    return mcpConnectionsService
      .signOut(userId, projectId, id)
      .mapErr(storageFailure)
      .andThen((found) =>
        found ? okAsync({ ok: true as const }) : errAsync(failure(404, 'Sign-in not found')),
      );
  },
};
