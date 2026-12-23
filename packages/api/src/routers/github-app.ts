import {
  connectExistingGithubAppBody,
  githubAppAccountsInput,
  startGithubAppManifestBody,
} from '@funny/shared/contracts/github-app';

import { toTrpcError, unwrap } from '../failure.js';
import { adminProcedure, router } from '../trpc.js';

// Admin only. GitHub's manifest callback stays REST (the browser is sent there).
export const githubAppRouter = router({
  status: adminProcedure.query(async ({ ctx }) => unwrap(await ctx.ports.githubApp.status())),
  accounts: adminProcedure.input(githubAppAccountsInput).query(async ({ ctx, input }) => {
    const projectId = input?.projectId ?? null;
    if (projectId) {
      const refused = await ctx.ports.authz.projectAccess('view', projectId, ctx.userId);
      if (refused) throw toTrpcError(refused);
    }
    return unwrap(await ctx.ports.githubApp.accounts(ctx.userId, projectId));
  }),
  startManifest: adminProcedure
    .input(startGithubAppManifestBody)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.githubApp.startManifest(ctx.userId, input)),
    ),
  connectExisting: adminProcedure
    .input(connectExistingGithubAppBody)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.githubApp.connectExisting(ctx.userId, input)),
    ),
  disconnect: adminProcedure.mutation(async ({ ctx }) =>
    unwrap(await ctx.ports.githubApp.disconnect()),
  ),
});
