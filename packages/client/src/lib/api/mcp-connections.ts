/** The caller's sign-ins to a project's MCP servers (openspec mcp-sign-in-for-every-agent), over tRPC. */
import { trpc, trpcCall } from './_trpc';

export type { McpConnectionSummary } from '@funny/shared/contracts/mcp-connections';

const procedures = trpc.mcpConnections;

export const mcpConnectionsApi = {
  list: (projectId: string) => trpcCall(() => procedures.list.query({ projectId })),
  signOut: (projectId: string, id: string) =>
    trpcCall(() => procedures.signOut.mutate({ projectId, id })),
};
