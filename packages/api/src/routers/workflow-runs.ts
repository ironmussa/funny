import {
  answerWorkflowApprovalInput,
  startWorkflowRunInput,
} from '@funny/shared/contracts/workflow-runs';
import { z } from 'zod';

import { unwrap } from '../failure.js';
import {
  projectProcedure,
  protectedProcedure,
  resourceProcedure,
  router,
  threadProcedure,
} from '../trpc.js';
import { byId } from './by-id.js';

/** A run is its thread owner's only: anyone else gets 404. */
const ownRun = resourceProcedure((ports, userId, id) =>
  ports.workflowRuns.authorizeAccess(userId, id),
);

/** Stored workflow runs (openspec durable-workflow-runs, D10). */
export const workflowRunsRouter = router({
  list: projectProcedure('view')
    .input(z.object({ projectId: z.string().min(1) }))
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.workflowRuns.list(ctx.userId, input.projectId)),
    ),
  /** What the caller's runs ask, in every project. */
  approvals: protectedProcedure.query(async ({ ctx }) =>
    unwrap(await ctx.ports.workflowRuns.approvals(ctx.userId)),
  ),
  get: ownRun
    .input(byId)
    .query(async ({ ctx, input }) => unwrap(await ctx.ports.workflowRuns.get(input.id))),
  start: threadProcedure('owner')
    .input(startWorkflowRunInput)
    .mutation(async ({ ctx, input: { id, ...request } }) =>
      unwrap(await ctx.ports.workflowRuns.start(id, request)),
    ),
  cancel: ownRun
    .input(byId)
    .mutation(async ({ ctx, input }) => unwrap(await ctx.ports.workflowRuns.cancel(input.id))),
  resume: ownRun
    .input(byId)
    .mutation(async ({ ctx, input }) => unwrap(await ctx.ports.workflowRuns.resume(input.id))),
  answer: ownRun
    .input(answerWorkflowApprovalInput)
    .mutation(async ({ ctx, input: { id, ...answer } }) =>
      unwrap(await ctx.ports.workflowRuns.answer(id, answer)),
    ),
});
