/**
 * Code tours: thread-scoped PR / code code tours, their
 * diagrams, code references, risks, and reviewer progress.
 */

import {
  generateCodeTourInput,
  listCodeToursQuery,
  saveCodeTourInput,
  threadIdInput,
  updateCodeTourProgressInput,
} from '@funny/shared/contracts/code-tour';

import { unwrap } from '../failure.js';
import { protectedProcedure, router } from '../trpc.js';

export const codeToursRouter = router({
  list: protectedProcedure
    .input(listCodeToursQuery)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.codeTours.list(ctx.userId, input.projectId)),
    ),
  getForThread: protectedProcedure
    .input(threadIdInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.codeTours.getForThread(ctx.userId, input.threadId)),
    ),
  save: protectedProcedure
    .input(saveCodeTourInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.codeTours.save(ctx.userId, input.threadId, input.document)),
    ),
  updateProgress: protectedProcedure
    .input(updateCodeTourProgressInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.codeTours.updateProgress(ctx.userId, input.threadId, input.progress)),
    ),
  remove: protectedProcedure
    .input(threadIdInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.codeTours.remove(ctx.userId, input.threadId)),
    ),
  generate: protectedProcedure
    .input(generateCodeTourInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.codeTours.generate(ctx.userId, input)),
    ),
});
