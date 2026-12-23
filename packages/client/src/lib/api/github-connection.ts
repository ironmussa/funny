import type {
  CompleteGithubConnectionBody,
  StartGithubConnectionBody,
} from '@funny/shared/contracts/github-connection';

import { trpc, trpcCall } from './_trpc';

export type { GithubConnectionStatus } from '@funny/shared/contracts/github-connection';

const procedures = trpc.githubConnection;

/** The caller's own GitHub connection through the deployment's App (github-app-one-click-connect). */
export const githubConnectionApi = {
  getGithubConnection: (projectId?: string) =>
    trpcCall(() => procedures.status.query({ projectId })),
  startGithubConnection: (data: StartGithubConnectionBody) =>
    trpcCall(() => procedures.start.mutate(data)),
  completeGithubConnection: (data: CompleteGithubConnectionBody) =>
    trpcCall(() => procedures.complete.mutate(data)),
  disconnectGithub: () => trpcCall(() => procedures.disconnect.mutate()),
};
