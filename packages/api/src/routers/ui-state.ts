import { uiStatePatchBody } from '@funny/shared/contracts/ui-state';

import { unwrap } from '../failure.js';
import { protectedProcedure, router } from '../trpc.js';

// The caller's interface state that follows them between browsers.
export const uiStateRouter = router({
  get: protectedProcedure.query(async ({ ctx }) => unwrap(await ctx.ports.uiState.get(ctx.userId))),
  patch: protectedProcedure
    .input(uiStatePatchBody)
    .mutation(async ({ ctx, input }) => unwrap(await ctx.ports.uiState.patch(ctx.userId, input))),
});
