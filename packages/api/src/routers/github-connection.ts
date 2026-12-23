import {
  completeGithubConnectionBody,
  githubConnectionStatusInput,
  startGithubConnectionBody,
} from '@funny/shared/contracts/github-connection';

import { toTrpcError, unwrap } from '../failure.js';
import type { ApiPorts } from '../ports.js';
import { protectedProcedure, router } from '../trpc.js';

/** A named project must be one the caller can see; its repository is theirs to ask about. */
async function requireVisibleProject(ports: ApiPorts, projectId: string | null, userId: string) {
  if (!projectId) return;
  const refused = await ports.authz.projectAccess('view', projectId, userId);
  if (refused) throw toTrpcError(refused);
}

// The caller's own connection to GitHub (github-app-one-click-connect); any user.
export const githubConnectionRouter = router({
  status: protectedProcedure.input(githubConnectionStatusInput).query(async ({ ctx, input }) => {
    const projectId = input.projectId ?? null;
    await requireVisibleProject(ctx.ports, projectId, ctx.userId);
    const user = { id: ctx.userId, isAdmin: ctx.userRole === 'admin' };
    return unwrap(await ctx.ports.githubConnection.status(user, projectId));
  }),
  start: protectedProcedure.input(startGithubConnectionBody).mutation(async ({ ctx, input }) => {
    await requireVisibleProject(ctx.ports, input.projectId ?? null, ctx.userId);
    return unwrap(await ctx.ports.githubConnection.start(ctx.userId, input));
  }),
  complete: protectedProcedure
    .input(completeGithubConnectionBody)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.githubConnection.complete(ctx.userId, input)),
    ),
  disconnect: protectedProcedure.mutation(async ({ ctx }) =>
    unwrap(await ctx.ports.githubConnection.disconnect(ctx.userId)),
  ),
});
