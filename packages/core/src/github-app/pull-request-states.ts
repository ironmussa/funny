/**
 * The state of many pull requests of one repository in one GitHub request
 * (`itemsByNumber`).
 */

import type { ResultAsync } from 'neverthrow';

import { itemsByNumber } from './items-by-number.js';
import type { MergeState } from './pull-requests.js';
import type { GithubCallError, RepoGithub } from './repo-github.js';

interface GraphqlPull {
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  headRefOid: string;
  baseRefName: string;
  autoMergeRequest: { enabledAt: string } | null;
}

const FIELDS = 'state headRefOid baseRefName autoMergeRequest { enabledAt }';

const STATES: Record<GraphqlPull['state'], MergeState['state']> = {
  OPEN: 'open',
  MERGED: 'merged',
  CLOSED: 'closed',
};

function stateOf(pull: GraphqlPull): MergeState {
  return {
    state: STATES[pull.state],
    autoMerge: pull.autoMergeRequest !== null,
    headSha: pull.headRefOid,
    baseRef: pull.baseRefName,
  };
}

/**
 * The state, head, base and auto-merge of each of `numbers` in `repo`, with one
 * request per 50 pull requests. A number GitHub does not know is left out of
 * the map; a failed request fails the whole read.
 */
export function mergeStates(
  github: RepoGithub,
  repo: string,
  numbers: readonly number[],
): ResultAsync<Map<number, MergeState>, GithubCallError> {
  return itemsByNumber<GraphqlPull, MergeState>(github, repo, numbers, {
    what: 'pull requests',
    alias: 'pr',
    select: (n) => `pullRequest(number: ${n}) { ${FIELDS} }`,
    map: stateOf,
  });
}
