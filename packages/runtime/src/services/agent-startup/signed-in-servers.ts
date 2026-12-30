import { errorMessage } from '@funny/shared/errors';

import { log } from '../../lib/logger.js';
import {
  mcpConnectionsClient,
  type McpConnectionsClient,
} from '../mcp-relay/connections-client.js';
import { relayedMcpServer } from '../mcp-relay/relay.js';
import type { RuntimeThreadRecord } from '../server-interfaces.js';
import { isReadOnlyThread, runsInSandbox } from '../thread-context.js';
import type { SignedInServers } from './load-mcp-servers.js';

/**
 * The MCP servers the thread's owner signed in to (openspec
 * mcp-sign-in-for-every-agent). Undefined when there is none, for a sandbox or
 * a read-only thread (the server refuses both, and a read-only agent gets no
 * MCP server), and when the server cannot answer: the agent then starts
 * without them.
 */
export async function loadSignedInServers(
  thread: RuntimeThreadRecord | undefined,
  connections: Pick<McpConnectionsClient, 'list'> = mcpConnectionsClient,
): Promise<SignedInServers | undefined> {
  if (!thread || runsInSandbox(thread) || isReadOnlyThread(thread)) return undefined;
  const { id: threadId, userId } = thread;
  try {
    const listed = await connections.list(threadId);
    if (listed.length === 0) return undefined;
    return {
      connections: listed,
      entry: ({ id }, headers) => relayedMcpServer(id, { threadId, userId }, headers),
    };
  } catch (error) {
    log.warn('Could not list the MCP sign-ins of a thread', {
      namespace: 'agent',
      threadId,
      error: errorMessage(error),
    });
    return undefined;
  }
}
