/**
 * Review walkthroughs: thread-scoped PR / code review walkthroughs, their
 * diagrams, code references, risks, and reviewer progress.
 */

import {
  saveWalkthroughInput,
  threadIdInput,
  updateWalkthroughProgressInput,
} from '@funny/shared/contracts/walkthrough';

import { unwrap } from '../failure.js';
import { protectedProcedure, router } from '../trpc.js';

export const walkthroughsRouter = router({
  getForThread: protectedProcedure
    .input(threadIdInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.walkthroughs.getForThread(ctx.userId, input.threadId)),
    ),
  save: protectedProcedure
    .input(saveWalkthroughInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.walkthroughs.save(ctx.userId, input.threadId, input.document)),
    ),
  updateProgress: protectedProcedure
    .input(updateWalkthroughProgressInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.walkthroughs.updateProgress(ctx.userId, input.threadId, input.progress),
      ),
    ),
  remove: protectedProcedure
    .input(threadIdInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.walkthroughs.remove(ctx.userId, input.threadId)),
    ),
});
