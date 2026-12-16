/**
 * The state of many pull requests of one repository in one GitHub request: a
 * GraphQL query with an alias per pull request. Reading them one by one over
 * REST costs one call each from the installation's 5,000 an hour; a caller that
 * looks at every pull request it waits on every minute spent them all.
 */

import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { MergeState } from './pull-requests.js';
import type { GithubCallError, RepoGithub } from './repo-github.js';

/** Pull requests asked for per GraphQL request (GitHub caps a query's cost, not its aliases). */
const CHUNK = 50;

interface GraphqlPull {
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  headRefOid: string;
  baseRefName: string;
  autoMergeRequest: { enabledAt: string } | null;
}

interface GraphqlAnswer {
  data?: { repository: Record<string, GraphqlPull | null> | null } | null;
  errors?: Array<{ message: string; type?: string }>;
}

const FIELDS = 'state headRefOid baseRefName autoMergeRequest { enabledAt }';

function queryFor(numbers: readonly number[]): string {
  const pulls = numbers.map((n) => `pr${n}: pullRequest(number: ${n}) { ${FIELDS} }`).join(' ');
  return `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${pulls} } }`;
}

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

function chunk(
  github: RepoGithub,
  repo: string,
  numbers: readonly number[],
): ResultAsync<Map<number, MergeState>, GithubCallError> {
  const [owner, name] = repo.split('/');
  return github
    .json<GraphqlAnswer>(repo, 'POST', '/graphql', {
      query: queryFor(numbers),
      variables: { owner, name },
    })
    .andThen((answer) => {
      const pulls = answer.data?.repository;
      // A number that is not a pull request comes back null with a NOT_FOUND
      // error; anything else without data is a failure of the whole request.
      if (!pulls) {
        const why = answer.errors?.[0]?.message ?? 'no repository in the answer';
        return errAsync<Map<number, MergeState>, GithubCallError>({
          message: `GitHub could not read the pull requests of ${repo}: ${why}`,
        });
      }
      const states = new Map<number, MergeState>();
      for (const n of numbers) {
        const pull = pulls[`pr${n}`];
        if (pull) states.set(n, stateOf(pull));
      }
      return okAsync(states);
    });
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
  const unique = [...new Set(numbers)].filter((n) => Number.isSafeInteger(n) && n > 0);
  let result: ResultAsync<Map<number, MergeState>, GithubCallError> = okAsync(new Map());
  for (let i = 0; i < unique.length; i += CHUNK) {
    const part = unique.slice(i, i + CHUNK);
    result = result.andThen((all) =>
      chunk(github, repo, part).map((states) => {
        for (const [n, state] of states) all.set(n, state);
        return all;
      }),
    );
  }
  return result;
}
