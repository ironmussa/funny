import { unwrap } from '../failure.js';
import { protectedProcedure, router } from '../trpc.js';

// The caller's own thread sandboxes (thread-sandboxes).
export const sandboxesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) =>
    unwrap(await ctx.ports.sandboxes.list(ctx.userId)),
  ),
});
