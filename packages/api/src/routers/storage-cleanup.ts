import {
  projectCleanupInput,
  saveCleanupPolicyInput,
  saveProjectCleanupInput,
} from '@funny/shared/contracts/storage-cleanup';

import { unwrap } from '../failure.js';
import { projectProcedure, protectedProcedure, router } from '../trpc.js';

const MANAGE_FORBIDDEN = "Changing a project's worktree cleanup needs manage access to the project";

// Storage cleanup (openspec storage-cleanup): the caller's own policy
// (Settings → Worktrees → Cleanup), "Delete now", and a project's
// "Automatic worktree cleanup" override (Inherit, Off or Custom).
export const storageCleanupRouter = router({
  get: protectedProcedure.query(async ({ ctx }) =>
    unwrap(await ctx.ports.storageCleanup.get(ctx.userId)),
  ),
  save: protectedProcedure
    .input(saveCleanupPolicyInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.storageCleanup.save(ctx.userId, input)),
    ),
  runNow: protectedProcedure.mutation(async ({ ctx }) =>
    unwrap(await ctx.ports.storageCleanup.runNow(ctx.userId)),
  ),
  getProject: projectProcedure('view')
    .input(projectCleanupInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.storageCleanup.getProject(input.projectId)),
    ),
  saveProject: projectProcedure('manage', MANAGE_FORBIDDEN)
    .input(saveProjectCleanupInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.storageCleanup.saveProject(ctx.userId, input.projectId, input.cleanup),
      ),
    ),
});
