import { threadMessageInputs } from '@funny/shared/contracts/thread-messages';

import { unwrap } from '../failure.js';
import { protectedProcedure, router, threadProcedure } from '../trpc.js';

/**
 * Messages other threads sent to a thread (openspec thread-to-thread-messages):
 * only the receiving thread's owner sees and decides them; a sharee gets 404.
 */
export const threadMessagesRouter = router({
  /** The caller's own threads with a held message: only their own rows are read. */
  listHeldThreads: protectedProcedure.query(async ({ ctx }) =>
    unwrap(await ctx.ports.threadMessages.listHeldThreads(ctx.userId)),
  ),
  listHeld: threadProcedure('owner')
    .input(threadMessageInputs.listHeld)
    .query(async ({ ctx }) =>
      unwrap(await ctx.ports.threadMessages.listHeld(ctx.userId, ctx.thread.id)),
    ),
  send: threadProcedure('owner')
    .input(threadMessageInputs.decide)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.threadMessages.send(ctx.userId, ctx.thread.id, input.messageId)),
    ),
  discard: threadProcedure('owner')
    .input(threadMessageInputs.decide)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.threadMessages.discard(ctx.userId, ctx.thread.id, input.messageId)),
    ),
  setDirect: threadProcedure('owner')
    .input(threadMessageInputs.setDirect)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.threadMessages.setDirect(ctx.userId, ctx.thread.id, input.direct)),
    ),
});
