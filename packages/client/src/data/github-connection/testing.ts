import type { GithubAppAccounts } from '@funny/shared/contracts/github-app';

import type { GithubConnectionStatus } from '@/lib/api/github-connection';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { githubAppAccountsQuery, githubConnectionQuery } from './queries';

/** A complete status for tests and stories (connected and ready); overrides win. */
export function buildGithubConnection(
  overrides: Partial<GithubConnectionStatus> = {},
): GithubConnectionStatus {
  return { step: 'ready', login: 'octo', connection: 'active', repo: 'acme/app', ...overrides };
}

/** Make `accounts` what the create step offers, without a request. */
export function seedGithubAppAccounts(
  accounts: Partial<GithubAppAccounts> = {},
  layer: DataLayer = getDataLayer(),
): void {
  layer.queryClient.setQueryData<GithubAppAccounts>(githubAppAccountsQuery(undefined).queryKey, {
    accounts: [],
    hasToken: false,
    proposed: null,
    otherUsers: false,
    ...accounts,
  });
}

/** Make `status` the caller's step for `projectId`, without a request. */
export function seedGithubConnection(
  projectId: string | undefined,
  status: GithubConnectionStatus,
  layer: DataLayer = getDataLayer(),
): void {
  layer.queryClient.setQueryData<GithubConnectionStatus>(
    githubConnectionQuery(projectId).queryKey,
    status,
  );
}
