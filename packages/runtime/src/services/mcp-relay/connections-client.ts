/**
 * The server's side of the MCP sign-ins (openspec mcp-sign-in-for-every-agent,
 * D5), as the runner asks for it over the data channel.
 */

import type {
  DataOperationInput,
  DataOperationName,
  McpConnectionValue,
  McpTokenValue,
} from '@funny/shared/runner-data-operations';
import { z } from 'zod';

import { sendRemoteData } from '../remote-data-channel.js';
import type { RemoteDataRequest } from '../remote-thread-data-client.js';

/** The server refused: the runner or the thread may not have this sign-in. */
export class McpConnectionRefused extends Error {}

const refusalSchema = z.object({ error: z.string(), message: z.string() });
const connectionsSchema = z.object({
  connections: z.array(z.object({ id: z.string(), serverName: z.string(), serverUrl: z.string() })),
});
const tokenSchema = z.object({
  answer: z.discriminatedUnion('status', [
    z.object({ status: z.literal('token'), serverUrl: z.string(), token: z.string() }),
    z.object({
      status: z.literal('renew'),
      serverUrl: z.string(),
      token: z.string().optional(),
      renewal: z.object({
        leaseId: z.string(),
        refreshToken: z.string(),
        tokenEndpoint: z.string(),
        clientId: z.string(),
        clientSecret: z.string().optional(),
        resource: z.string(),
      }),
    }),
    z.object({ status: z.literal('wait') }),
    z.object({ status: z.literal('unreachable') }),
    z.object({ status: z.literal('ended') }),
  ]),
});
const storedSchema = z.object({ stored: z.boolean() });
const savedSchema = z.object({ id: z.string() });

type Fields<Name extends DataOperationName> = Omit<DataOperationInput<Name>, 'type'>;

export function createMcpConnectionsClient(request: RemoteDataRequest) {
  async function ask<Name extends DataOperationName, Schema extends z.ZodType>(
    name: Name,
    fields: Fields<Name>,
    schema: Schema,
  ): Promise<z.output<Schema>> {
    const response: unknown = await request(name, fields);
    const refusal = refusalSchema.safeParse(response);
    if (refusal.success) throw new McpConnectionRefused(refusal.data.message);
    return schema.parse(response);
  }

  return {
    /** The sign-ins the thread's agent is offered. */
    async list(threadId: string): Promise<McpConnectionValue[]> {
      const answer = await ask('data:list_mcp_connections', { threadId }, connectionsSchema);
      return answer.connections;
    },
    async token(fields: Fields<'data:get_mcp_token'>): Promise<McpTokenValue> {
      return (await ask('data:get_mcp_token', fields, tokenSchema)).answer;
    },
    async settle(fields: Fields<'data:settle_mcp_renewal'>): Promise<boolean> {
      return (await ask('data:settle_mcp_renewal', fields, storedSchema)).stored;
    },
    async save(fields: Fields<'data:save_mcp_connection'>): Promise<string> {
      return (await ask('data:save_mcp_connection', fields, savedSchema)).id;
    },
  };
}

export type McpConnectionsClient = ReturnType<typeof createMcpConnectionsClient>;

export const mcpConnectionsClient = createMcpConnectionsClient((name, payload) =>
  sendRemoteData(name, payload),
);
