/**
 * Many issues of one repository as GitHub has them now, in one request
 * (`itemsByNumber`), with the fields the REST issue endpoint answers.
 */

import type { ResultAsync } from 'neverthrow';

import { itemsByNumber } from './items-by-number.js';
import type { GithubCallError, RepoGithub } from './repo-github.js';

/** One issue, or the pull request that has its number. */
export interface IssueState {
  number: number;
  title: string;
  url: string;
  /** A merged pull request is closed, as GitHub's issues endpoint says. */
  state: 'open' | 'closed';
  pullRequest: boolean;
  createdAt: string;
  /** When it last changed (an edit, a comment, a label). */
  updatedAt: string;
  labels: string[];
  /** Its text; empty for a pull request, whose text is not read. */
  body: string;
}

interface GraphqlIssue {
  kind: 'Issue' | 'PullRequest';
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  createdAt: string;
  updatedAt: string;
  labels: { nodes: Array<{ name: string } | null> | null } | null;
  /** Asked of an issue only. */
  body?: string;
}

/** An issue carries at most 100 labels, so one page has them all. */
const FIELDS = 'number title url state createdAt updatedAt labels(first: 100) { nodes { name } }';

function stateOf(raw: GraphqlIssue): IssueState {
  return {
    number: raw.number,
    title: raw.title,
    url: raw.url,
    state: raw.state === 'OPEN' ? 'open' : 'closed',
    pullRequest: raw.kind === 'PullRequest',
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    labels: (raw.labels?.nodes ?? []).flatMap((label) => (label ? [label.name] : [])),
    body: raw.body ?? '',
  };
}

/**
 * Each of `numbers` in `repo`, with one request per 50. A number GitHub does
 * not know, or cannot read, is left out of the map; a failed request fails the
 * whole read.
 */
export function issueStates(
  github: RepoGithub,
  repo: string,
  numbers: readonly number[],
): ResultAsync<Map<number, IssueState>, GithubCallError> {
  return itemsByNumber<GraphqlIssue, IssueState>(github, repo, numbers, {
    what: 'issues',
    alias: 'issue',
    select: (n) =>
      `issueOrPullRequest(number: ${n}) { kind: __typename ... on Issue { ${FIELDS} body } ... on PullRequest { ${FIELDS} } }`,
    map: stateOf,
  });
}
