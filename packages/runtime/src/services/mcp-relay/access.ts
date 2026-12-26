/**
 * The access token for one relayed request (openspec
 * mcp-sign-in-for-every-agent, D5). The server says which token to use and
 * which runner renews it; this runner asks the authorization server when it is
 * the one. Nothing is kept here, so a sign-out counts at the next request.
 */

import { createHash } from 'node:crypto';

import { retryAsync, sleep } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';
import type { McpRenewalValue } from '@funny/shared/runner-data-operations';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import type { McpConnectionsClient } from './connections-client.js';
import { requestTokens, type OutboundFetch } from './token-endpoint.js';

/** How often a request that waits for another runner's renewal asks again. */
const WAIT_MS = 250;
/** Longer than the server's lease, so a runner that stopped does not end the wait. */
const MAX_WAIT_MS = 35_000;
const SETTLE_RETRIES = 3;

export type McpAccess =
  | { status: 'token'; serverUrl: string; token: string; renewed: boolean }
  | { status: 'ended' | 'unreachable' };

export interface McpAccessDeps {
  connections: Pick<McpConnectionsClient, 'token' | 'settle'>;
  fetch: OutboundFetch;
  wait?: (ms: number) => Promise<void>;
}

export interface McpAccessRequest {
  threadId: string;
  connectionId: string;
  /** The token the MCP server just refused, and whether it came from a renewal. */
  refused?: { token: string; renewed: boolean };
}

export function createMcpAccess(deps: McpAccessDeps) {
  const wait = deps.wait ?? sleep;

  /**
   * The old refresh token is gone once the authorization server answered, so
   * the new ones are sent until the server has them. A failure costs the
   * member a sign-in, not this request.
   */
  async function settle(fields: Parameters<McpConnectionsClient['settle']>[0]): Promise<void> {
    metric('mcp_relay.renewals', 1, {
      unit: '1',
      type: 'sum',
      attributes: { outcome: fields.outcome },
    });
    try {
      await retryAsync(() => deps.connections.settle(fields), {
        times: SETTLE_RETRIES,
        delayMs: (retry) => 500 * retry,
        sleep: wait,
      });
    } catch (error) {
      log.error('Could not store the result of an MCP sign-in renewal', {
        namespace: 'mcp-relay',
        connectionId: fields.connectionId,
        outcome: fields.outcome,
        error: errorMessage(error),
      });
    }
  }

  async function renew(
    { threadId, connectionId }: McpAccessRequest,
    serverUrl: string,
    renewal: McpRenewalValue,
    oldToken: string | undefined,
  ): Promise<McpAccess> {
    const { leaseId } = renewal;
    const granted = await requestTokens(
      renewal.tokenEndpoint,
      {
        grant_type: 'refresh_token',
        refresh_token: renewal.refreshToken,
        client_id: renewal.clientId,
        client_secret: renewal.clientSecret,
        resource: renewal.resource,
      },
      deps.fetch,
    );
    if (granted.isOk()) {
      const { accessToken, refreshToken, expiresAt } = granted.value;
      await settle({
        threadId,
        connectionId,
        leaseId,
        outcome: 'renewed',
        accessToken,
        refreshToken,
        expiresAt,
      });
      return { status: 'token', serverUrl, token: accessToken, renewed: true };
    }
    const { kind, message } = granted.error;
    log.warn('An MCP sign-in was not renewed', {
      namespace: 'mcp-relay',
      connectionId,
      kind,
      error: message,
    });
    await settle({ threadId, connectionId, leaseId, outcome: kind });
    if (kind === 'refused') return { status: 'ended' };
    return oldToken
      ? { status: 'token', serverUrl, token: oldToken, renewed: false }
      : { status: 'unreachable' };
  }

  return async function access(request: McpAccessRequest): Promise<McpAccess> {
    const { threadId, connectionId, refused } = request;
    for (let waited = 0; waited <= MAX_WAIT_MS; waited += WAIT_MS) {
      const answer = await deps.connections.token({
        threadId,
        connectionId,
        refusedTokenHash: refused && createHash('sha256').update(refused.token).digest('hex'),
        renewed: refused?.renewed ?? false,
      });
      if (answer.status === 'renew') {
        return renew(request, answer.serverUrl, answer.renewal, answer.token);
      }
      // A token another runner renewed while this request waited or was refused.
      if (answer.status === 'token') return { ...answer, renewed: refused !== undefined };
      if (answer.status !== 'wait') return { status: answer.status };
      await wait(WAIT_MS);
    }
    return { status: 'unreachable' };
  };
}

export type GetMcpAccess = ReturnType<typeof createMcpAccess>;
