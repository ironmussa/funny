import {
  answerSecretRequestInput,
  declineSecretRequestInput,
  getSecretRequestInput,
} from '@funny/shared/contracts/secret-requests';

import { unwrap } from '../failure.js';
import { router, threadProcedure } from '../trpc.js';

/**
 * Secrets an agent asked its thread's owner for (openspec
 * agent-secret-requests). Anyone who sees the thread sees the card; only the
 * owner answers or declines, so a steer sharee gets 404 there.
 */
export const secretRequestsRouter = router({
  get: threadProcedure('view')
    .input(getSecretRequestInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.secretRequests.get(ctx.userId, ctx.thread.id, input.requestId)),
    ),
  answer: threadProcedure('owner')
    .input(answerSecretRequestInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.secretRequests.answer(ctx.userId, {
          threadId: ctx.thread.id,
          requestId: input.requestId,
          value: input.value,
          shared: input.shared,
          allowInSandbox: input.allowInSandbox,
        }),
      ),
    ),
  decline: threadProcedure('owner')
    .input(declineSecretRequestInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.secretRequests.decline(ctx.userId, ctx.thread.id, input.requestId)),
    ),
});
