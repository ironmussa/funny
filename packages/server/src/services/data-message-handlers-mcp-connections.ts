/**
 * @domain subdomain: Extensions
 * @domain subdomain-type: generic
 * @domain type: handler
 * @domain layer: application
 *
 * Executors for runner → server data messages about sign-ins to MCP servers
 * (openspec mcp-sign-in-for-every-agent), part of the dispatch table in
 * `data-message-handlers.ts`. Data scope checked that the runner may serve the
 * project; the service adds the thread owner and their `steer`.
 */

import type { DataOperationHandlers } from './data-message-handler-types.js';
import type { McpConnectionError } from './mcp-connections/service.js';

const failure = <Type extends string>(type: Type, error: McpConnectionError) => ({
  type,
  error: error.kind,
  message: error.message,
});

const service = async () => (await import('./mcp-connections/service.js')).mcpConnectionsService;

export const MCP_CONNECTION_DATA_HANDLERS = {
  'data:list_mcp_connections': async ({ runnerId, ownerId, input }) => {
    const type = 'data:list_mcp_connections_response';
    const listed = await (
      await service()
    ).listForThread({ threadId: input.threadId, runnerId, runnerOwnerId: ownerId });
    return listed.isOk() ? { type, connections: listed.value } : failure(type, listed.error);
  },
  'data:get_mcp_token': async ({ runnerId, ownerId, input }) => {
    const type = 'data:get_mcp_token_response';
    const { threadId, connectionId, refusedTokenHash, renewed } = input;
    const answer = await (
      await service()
    ).tokenFor({
      threadId,
      connectionId,
      refusedTokenHash,
      renewed,
      runnerId,
      runnerOwnerId: ownerId,
    });
    return answer.isOk() ? { type, answer: answer.value } : failure(type, answer.error);
  },
  'data:settle_mcp_renewal': async ({ runnerId, ownerId, input }) => {
    const type = 'data:settle_mcp_renewal_response';
    const { type: _type, ...result } = input;
    const settled = await (
      await service()
    ).settleRenewal({ ...result, runnerId, runnerOwnerId: ownerId });
    return settled.isOk() ? { type, stored: settled.value } : failure(type, settled.error);
  },
  'data:save_mcp_connection': async ({ runnerId, ownerId, input }) => {
    const type = 'data:save_mcp_connection_response';
    const { type: _type, ...signIn } = input;
    const saved = await (
      await service()
    ).signedIn(
      { runnerId, runnerOwnerId: ownerId },
      {
        ...signIn,
        clientSecret: signIn.clientSecret || null,
        scope: signIn.scope || null,
        refreshToken: signIn.refreshToken || null,
        expiresAt: signIn.expiresAt || null,
      },
    );
    return saved.isOk() ? { type, id: saved.value } : failure(type, saved.error);
  },
} satisfies Partial<DataOperationHandlers>;
