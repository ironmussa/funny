/**
 * One GitHub GraphQL request for the Issues panel: a page of issues, the PRs
 * GitHub links to each of them, and the repository's open PRs.
 *
 * It replaces three REST calls (issue search + `pulls?state=open` +
 * `pulls?state=closed`, 100 full PR objects each). The closed-PR list alone
 * was ~2.5 MB and 2–3 s and only fed the PR badges. Measured on this repo, the
 * GraphQL request takes ~0.8 s, weighs 10–35 KB and costs 1 rate-limit point.
 *
 * - `closedByPullRequestsReferences` is GitHub's own issue ↔ PR link (closing
 *   keywords in the PR description, or a manual link from the sidebar).
 * - The open PRs keep the branch-name link (`issue-42-fix` without `Fixes
 *   #42`) and the closing keyword in a PR title, both read by `linkIssues`.
 *
 * GraphQL search pages by cursor, not by page number: the response carries
 * `nextCursor` and the next request sends it back as `cursor`.
 */

import type { GitHubIssue } from '@funny/shared';

import { isNumber } from '../../lib/value-guards.js';
import { githubGraphQL } from './helpers.js';
import {
  EMPTY_ISSUE_FILTERS,
  hasIssueFilters,
  type IssueFilters,
  issueFilterTerms,
  issueListOrder,
} from './issue-filters.js';
import type { LinkablePR } from './issue-links.js';

/** What one issue carries, the same from the search and from the list. */
const ISSUE_FIELDS = `
  fragment IssueFields on Issue {
    number
    title
    url
    state
    body
    createdAt
    updatedAt
    comments { totalCount }
    subIssuesSummary { total completed }
    issueDependenciesSummary { blockedBy }
    status { name category { key } }
    author { __typename login avatarUrl }
    assignees(first: 10) { nodes { login avatarUrl } }
    labels(first: 10) { nodes { name color } }
    closedByPullRequestsReferences(first: 5, includeClosedPrs: true) {
      nodes { number url title state merged headRefName }
    }
  }
`;

const OPEN_PULL_REQUESTS = `
  pullRequests(first: 100, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) {
    nodes { number url title state merged headRefName }
  }
`;

const ISSUES_WITH_LINKS_QUERY = `
  query IssuesWithLinks($q: String!, $first: Int!, $after: String, $owner: String!, $repo: String!) {
    search(query: $q, type: ISSUE_ADVANCED, first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ...IssueFields }
    }
    repository(owner: $owner, name: $repo) { ${OPEN_PULL_REQUESTS} }
  }
  ${ISSUE_FIELDS}
`;

/** The repository's own issue list, which needs no search index. */
const ISSUE_LIST_WITH_LINKS_QUERY = `
  query IssueListWithLinks($states: [IssueState!], $field: IssueOrderField!, $direction: OrderDirection!, $first: Int!, $after: String, $owner: String!, $repo: String!) {
    repository(owner: $owner, name: $repo) {
      issues(first: $first, after: $after, states: $states, orderBy: { field: $field, direction: $direction }) {
        pageInfo { hasNextPage endCursor }
        nodes { ...IssueFields }
      }
      ${OPEN_PULL_REQUESTS}
    }
  }
  ${ISSUE_FIELDS}
`;

const LIST_STATES = {
  open: ['OPEN'],
  closed: ['CLOSED'],
  all: ['OPEN', 'CLOSED'],
};

interface PRNode {
  number: number;
  url: string;
  title: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  merged: boolean;
  headRefName: string;
}

interface IssueNode {
  number?: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED';
  body: string | null;
  createdAt: string;
  updatedAt: string;
  comments: { totalCount: number };
  subIssuesSummary: { total: number; completed: number };
  issueDependenciesSummary: { blockedBy: number };
  status: { name: string; category: { key: string } } | null;
  author: { login: string; avatarUrl: string } | null;
  assignees: { nodes: Array<{ login: string; avatarUrl: string }> } | null;
  labels: { nodes: Array<{ name: string; color: string }> } | null;
  closedByPullRequestsReferences: { nodes: PRNode[] } | null;
}

interface IssuePage {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: IssueNode[];
}

export interface IssuesWithLinksData {
  search: IssuePage;
  repository: { pullRequests: { nodes: PRNode[] } } | null;
}

interface IssueListWithLinksData {
  repository: { issues: IssuePage; pullRequests: { nodes: PRNode[] } } | null;
}

export interface IssuesWithLinks {
  issues: GitHubIssue[];
  pullRequests: LinkablePR[];
  hasMore: boolean;
  nextCursor: string | null;
}

/**
 * GitHub advanced search syntax for one repository's issues, with the panel's
 * filters and sort (newest first without any).
 */
export function issueSearchQuery(
  owner: string,
  repo: string,
  state: 'open' | 'closed' | 'all',
  filters: IssueFilters = EMPTY_ISSUE_FILTERS,
): string {
  const terms = [`repo:${owner}/${repo}`, 'is:issue'];
  if (state !== 'all') terms.push(`state:${state}`);
  return [...terms, ...issueFilterTerms(filters)].join(' ');
}

function toLinkablePR(pr: PRNode, closes: number[]): LinkablePR {
  return {
    number: pr.number,
    url: pr.url,
    title: pr.title,
    state: pr.state === 'OPEN' ? 'open' : 'closed',
    merged: pr.merged,
    headRef: pr.headRefName,
    closes,
  };
}

function toGitHubIssue(node: IssueNode & { number: number }): GitHubIssue {
  return {
    number: node.number,
    title: node.title,
    state: node.state === 'OPEN' ? 'open' : 'closed',
    body: node.body || null,
    created_at: node.createdAt,
    updated_at: node.updatedAt,
    html_url: node.url,
    user: node.author ? { login: node.author.login, avatar_url: node.author.avatarUrl } : null,
    assignees: (node.assignees?.nodes ?? []).map((assignee) => ({
      login: assignee.login,
      avatar_url: assignee.avatarUrl,
    })),
    labels: node.labels?.nodes ?? [],
    comments: node.comments.totalCount,
    sub_issues_summary: node.subIssuesSummary,
    issue_dependencies_summary: { blocked_by: node.issueDependenciesSummary.blockedBy },
    status: node.status && { name: node.status.name, category: node.status.category.key },
  };
}

/** Maps the GraphQL response to the REST issue shape the client already reads. */
export function mapIssuesWithLinks(data: IssuesWithLinksData): IssuesWithLinks {
  const prs = new Map<number, LinkablePR>();
  const addPR = (node: PRNode, closes: number[]) => {
    const known = prs.get(node.number);
    if (known) known.closes.push(...closes);
    else prs.set(node.number, toLinkablePR(node, [...closes]));
  };

  const issues: GitHubIssue[] = [];
  // Search can return an empty object for a node it cannot show (no number).
  for (const node of data.search.nodes) {
    if (!isNumber(node.number)) continue;
    issues.push(toGitHubIssue({ ...node, number: node.number }));
    for (const pr of node.closedByPullRequestsReferences?.nodes ?? []) addPR(pr, [node.number]);
  }
  for (const pr of data.repository?.pullRequests.nodes ?? []) addPR(pr, []);

  return {
    issues,
    pullRequests: [...prs.values()],
    hasMore: data.search.pageInfo.hasNextPage,
    nextCursor: data.search.pageInfo.hasNextPage ? data.search.pageInfo.endCursor : null,
  };
}

interface IssuesPageRequest {
  state: 'open' | 'closed' | 'all';
  perPage: number;
  cursor: string | null;
  token: string;
  filters?: IssueFilters;
}

/**
 * One page of issues and their PRs. Without filters it reads the repository's
 * own list: GitHub's search leaves some repositories out of its index and then
 * answers "no issues", with no error, for a repository that has them. Only the
 * filters need the search. A cursor belongs to the request that gave it; the
 * filters decide the request, so the next page always asks the same one.
 */
export async function fetchIssuesWithLinks(
  owner: string,
  repo: string,
  opts: IssuesPageRequest,
): Promise<IssuesWithLinks> {
  const filters = opts.filters ?? EMPTY_ISSUE_FILTERS;
  const page = { first: opts.perPage, after: opts.cursor, owner, repo };
  if (hasIssueFilters(filters)) {
    const data = await githubGraphQL<IssuesWithLinksData>(
      ISSUES_WITH_LINKS_QUERY,
      { ...page, q: issueSearchQuery(owner, repo, opts.state, filters) },
      opts.token,
    );
    return mapIssuesWithLinks(data);
  }
  const { repository } = await githubGraphQL<IssueListWithLinksData>(
    ISSUE_LIST_WITH_LINKS_QUERY,
    { ...page, states: LIST_STATES[opts.state], ...issueListOrder(filters.sort) },
    opts.token,
  );
  if (!repository) throw new Error(`GitHub repository not found: ${owner}/${repo}`);
  return mapIssuesWithLinks({ search: repository.issues, repository });
}
