import {
  pulseIndexQuerySchema,
  pulseMarkSeenSchema,
  pulseSetPausedSchema,
} from '@funny/shared/contracts/pulse';

import { unwrap } from '../failure.js';
import { protectedProcedure, router } from '../trpc.js';

export const pulseRouter = router({
  state: protectedProcedure
    .input(pulseIndexQuerySchema)
    .query(async ({ ctx, input }) => unwrap(await ctx.ports.pulse.state(ctx.userId, input))),
  ensureThread: protectedProcedure.mutation(async ({ ctx }) =>
    unwrap(await ctx.ports.pulse.ensureThread(ctx.userId)),
  ),
  markSeen: protectedProcedure
    .input(pulseMarkSeenSchema)
    .mutation(async ({ ctx, input }) => unwrap(await ctx.ports.pulse.markSeen(ctx.userId, input))),
  setPaused: protectedProcedure
    .input(pulseSetPausedSchema)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.pulse.setPaused(ctx.userId, input.paused)),
    ),
});
