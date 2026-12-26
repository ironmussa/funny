import {
  listMcpConnectionsInput,
  signOutMcpConnectionInput,
} from '@funny/shared/contracts/mcp-connections';

import { unwrap } from '../failure.js';
import { projectProcedure, router } from '../trpc.js';

// The caller's own sign-ins to a project's MCP servers (openspec
// mcp-sign-in-for-every-agent). Signing in goes through the runner
// (`/api/mcp/oauth/*`); no procedure returns a token.
export const mcpConnectionsRouter = router({
  list: projectProcedure('view')
    .input(listMcpConnectionsInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.mcpConnections.list(ctx.userId, input.projectId)),
    ),
  signOut: projectProcedure('view')
    .input(signOutMcpConnectionInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.mcpConnections.signOut(ctx.userId, input.projectId, input.id)),
    ),
});
