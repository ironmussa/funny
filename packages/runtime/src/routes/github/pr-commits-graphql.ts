/**
 * What GitHub's REST commit list of a pull request leaves out: every author of
 * a commit (its co-authors too) and how its checks ended. One GraphQL request
 * per 100 commits, which asks for counts and not for the checks themselves.
 */

import type { PRCommit, PRCommitAuthor, PRCommitChecks } from '@funny/shared';

import { githubGraphQL } from './helpers.js';

const PR_COMMITS_QUERY = `
  query PullRequestCommits($owner: String!, $repo: String!, $number: Int!, $after: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        commits(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            commit {
              oid
              authors(first: 10) { nodes { name avatarUrl user { login } } }
              statusCheckRollup {
                state
                contexts(first: 1) {
                  totalCount
                  checkRunCountsByState { state count }
                  statusContextCountsByState { state count }
                }
              }
            }
          }
        }
      }
    }
  }
`;

interface StateCount {
  state: string;
  count: number;
}

export interface PRCommitNode {
  oid: string;
  authors: {
    nodes: Array<{ name: string | null; avatarUrl: string; user: { login: string } | null }>;
  } | null;
  statusCheckRollup: {
    state: string;
    contexts: {
      totalCount: number;
      checkRunCountsByState: StateCount[] | null;
      statusContextCountsByState: StateCount[] | null;
    };
  } | null;
}

interface PRCommitsData {
  repository: {
    pullRequest: {
      commits: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<{ commit: PRCommitNode }>;
      };
    } | null;
  } | null;
}

export type PRCommitExtras = Pick<PRCommit, 'authors' | 'checks'>;

function checksState(state: string): PRCommitChecks['state'] {
  if (state === 'SUCCESS') return 'passed';
  if (state === 'FAILURE' || state === 'ERROR') return 'failed';
  return 'running';
}

/** The checks as GitHub counts them: a skipped or neutral one is in the total, not in `passed`. */
function mapChecks(rollup: PRCommitNode['statusCheckRollup']): PRCommitChecks | null {
  if (!rollup || rollup.contexts.totalCount === 0) return null;
  const { totalCount, checkRunCountsByState, statusContextCountsByState } = rollup.contexts;
  const passed = [...(checkRunCountsByState ?? []), ...(statusContextCountsByState ?? [])]
    .filter((entry) => entry.state === 'SUCCESS')
    .reduce((sum, entry) => sum + entry.count, 0);
  return { state: checksState(rollup.state), passed, total: totalCount };
}

export function mapCommitExtras(node: PRCommitNode): PRCommitExtras {
  const authors = (node.authors?.nodes ?? []).map((author): PRCommitAuthor => ({
    name: author.user?.login ?? author.name ?? '',
    avatar_url: author.avatarUrl,
  }));
  return {
    authors: authors.filter((author) => author.name),
    checks: mapChecks(node.statusCheckRollup),
  };
}

/** The authors and checks of a pull request's commits, by SHA. */
export async function fetchPRCommitExtras(
  owner: string,
  repo: string,
  number: number,
  token: string,
): Promise<Map<string, PRCommitExtras>> {
  const extras = new Map<string, PRCommitExtras>();
  let after: string | null = null;
  do {
    const data: PRCommitsData = await githubGraphQL<PRCommitsData>(
      PR_COMMITS_QUERY,
      { owner, repo, number, after },
      token,
    );
    const page = data.repository?.pullRequest?.commits;
    for (const { commit } of page?.nodes ?? []) extras.set(commit.oid, mapCommitExtras(commit));
    after = page?.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return extras;
}
