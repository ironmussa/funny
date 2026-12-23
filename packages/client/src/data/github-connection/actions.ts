import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { githubConnectionApi } from '@/lib/api/github-connection';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { refreshGithubConnection } from './queries';

/** Forget the caller's connection; the steps are read again on success. */
export function disconnectGithub(
  layer: DataLayer = getDataLayer(),
): ResultAsync<void, DomainError> {
  return githubConnectionApi.disconnectGithub().map(() => refreshGithubConnection(layer));
}
