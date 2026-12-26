/**
 * The caller's sign-ins to the MCP servers of a project (openspec
 * mcp-sign-in-for-every-agent): inputs and answers of the `mcpConnections` tRPC
 * procedures. No answer has a token.
 */

import { z } from 'zod';

const projectId = z.string().min(1);

export const listMcpConnectionsInput = z.object({ projectId }).strict();
export const signOutMcpConnectionInput = z.object({ projectId, id: z.string().min(1) }).strict();

export interface McpConnectionSummary {
  id: string;
  serverName: string;
  /** The address signed in to: a server configured with another one does not use it. */
  serverUrl: string;
  /** `ended`: the member has to sign in again. */
  state: 'active' | 'ended';
  /** When it stops working (ISO 8601), for a sign-in that cannot be renewed. */
  endsAt?: string;
}
