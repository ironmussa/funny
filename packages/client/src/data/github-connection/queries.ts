import type { GithubAppAccounts } from '@funny/shared/contracts/github-app';

import { githubAppApi } from '@/lib/api/github-app';
import { githubConnectionApi, type GithubConnectionStatus } from '@/lib/api/github-connection';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * The caller's one next step to connect GitHub, as the server decides it
 * (openspec github-app-one-click-connect). It changes on GitHub, with no event:
 * readers read it again when the user comes back to funny.
 */

const CONNECTION_KEY = ['github-connection'] as const;

/** `projectId`: about that project's repository; without it, about the account alone. */
export function githubConnectionQuery(projectId: string | undefined) {
  return {
    queryKey: [...CONNECTION_KEY, projectId ?? null] as const,
    queryFn: (): Promise<GithubConnectionStatus> =>
      unwrapResult(githubConnectionApi.getGithubConnection(projectId)),
    staleTime: 15_000,
  };
}

/** Where an admin can create the App, proposing the account of the project's repository. */
export function githubAppAccountsQuery(projectId: string | undefined) {
  return {
    queryKey: ['github-app-accounts', projectId ?? null] as const,
    queryFn: (): Promise<GithubAppAccounts> =>
      unwrapResult(githubAppApi.getGithubAppAccounts(projectId)),
    staleTime: 60_000,
  };
}

/** Read every step again: the connection or the App changed. */
export function refreshGithubConnection(layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: CONNECTION_KEY });
}
