import { spawnRequestInput } from '@funny/shared/contracts/spawn-requests';

import { unwrap } from '../failure.js';
import { router, threadProcedure } from '../trpc.js';

/**
 * Threads an agent asked to start on another of its owner's runners (openspec
 * spawn-thread-on-another-runner). Anyone who sees the asking thread sees the
 * card; only its owner approves or declines, so a steer sharee gets 404 there.
 */
export const spawnRequestsRouter = router({
  get: threadProcedure('view')
    .input(spawnRequestInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.spawnRequests.get(ctx.userId, ctx.thread.id, input.requestId)),
    ),
  approve: threadProcedure('owner')
    .input(spawnRequestInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.spawnRequests.approve(ctx.userId, ctx.thread.id, input.requestId)),
    ),
  decline: threadProcedure('owner')
    .input(spawnRequestInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.spawnRequests.decline(ctx.userId, ctx.thread.id, input.requestId)),
    ),
});
