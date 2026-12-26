/**
 * Sign-ins to MCP servers (openspec mcp-sign-in-for-every-agent). The runner
 * talks to the MCP server and to its authorization server; the server keeps the
 * tokens and decides which runner renews one, since a refresh token often works
 * once. None is persistent: the runner's outbox is on disk and would hold
 * tokens. None is a sandbox's: what runs in one is readable by others.
 *
 * `refs` checks the runner's scope; the service adds that the runner is the
 * thread owner's and that the owner holds `steer`.
 */

import { z } from 'zod';

import { defineDataOperation, returns, type AgentToolAnswer } from './define.js';
import { id, optionalText, threadCommand } from './fields.js';
import { readThreadId, sendInput, sendInputThreadId } from './wire.js';

/** A sign-in as an agent's start needs it: no token. */
export interface McpConnectionValue {
  id: string;
  serverName: string;
  serverUrl: string;
}

/** What the runner sends to the token endpoint to renew an access token. */
export interface McpRenewalValue {
  leaseId: string;
  refreshToken: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  resource: string;
}

/**
 * - `token`: use this one.
 * - `renew`: the caller renews; `token` is the old one while it still works.
 * - `wait`: another runner is renewing; ask again shortly.
 * - `unreachable`: a renewal just failed and no token works now.
 * - `ended`: the member has to sign in again.
 */
export type McpTokenValue =
  | { status: 'token'; serverUrl: string; token: string }
  | { status: 'renew'; serverUrl: string; token?: string; renewal: McpRenewalValue }
  | { status: 'wait' }
  | { status: 'unreachable' }
  | { status: 'ended' };

export const MCP_CONNECTION_OPERATIONS = [
  defineDataOperation({
    name: 'data:list_mcp_connections',
    kind: 'listMcpConnections',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: threadCommand,
    output:
      returns<
        AgentToolAnswer<'data:list_mcp_connections_response', { connections: McpConnectionValue[] }>
      >(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
  defineDataOperation({
    name: 'data:get_mcp_token',
    kind: 'getMcpToken',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({
      threadId: id,
      connectionId: id,
      refusedTokenHash: optionalText,
      renewed: z.boolean().default(false),
    }),
    output: returns<AgentToolAnswer<'data:get_mcp_token_response', { answer: McpTokenValue }>>(),
    toWire: sendInput,
    fromWire: (value) => ({
      threadId: value.threadId,
      connectionId: value.connectionId,
      refusedTokenHash: value.refusedTokenHash,
      renewed: value.renewed,
    }),
  }),
  defineDataOperation({
    name: 'data:settle_mcp_renewal',
    kind: 'settleMcpRenewal',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({
      threadId: id,
      connectionId: id,
      leaseId: id,
      outcome: z.enum(['renewed', 'refused', 'unreachable']),
      accessToken: optionalText,
      refreshToken: optionalText,
      expiresAt: optionalText,
    }),
    output: returns<AgentToolAnswer<'data:settle_mcp_renewal_response', { stored: boolean }>>(),
    toWire: sendInput,
    fromWire: (value) => ({
      threadId: value.threadId,
      connectionId: value.connectionId,
      leaseId: value.leaseId,
      outcome: value.outcome,
      accessToken: value.accessToken,
      refreshToken: value.refreshToken,
      expiresAt: value.expiresAt,
    }),
  }),
  defineDataOperation({
    name: 'data:save_mcp_connection',
    kind: 'saveMcpConnection',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({
      projectId: id,
      serverName: id,
      serverUrl: id,
      resource: id,
      tokenEndpoint: id,
      clientId: id,
      clientSecret: optionalText,
      scope: optionalText,
      accessToken: id,
      refreshToken: optionalText,
      expiresAt: optionalText,
    }),
    output: returns<AgentToolAnswer<'data:save_mcp_connection_response', { id: string }>>(),
    toWire: sendInput,
    fromWire: (value) => ({
      projectId: value.projectId,
      serverName: value.serverName,
      serverUrl: value.serverUrl,
      resource: value.resource,
      tokenEndpoint: value.tokenEndpoint,
      clientId: value.clientId,
      clientSecret: value.clientSecret,
      scope: value.scope,
      accessToken: value.accessToken,
      refreshToken: value.refreshToken,
      expiresAt: value.expiresAt,
    }),
  }),
] as const;
