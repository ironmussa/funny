/**
 * The PR detail (summary card, CI tab) in one GitHub GraphQL request.
 *
 * The REST path made five calls in two rounds: the PR, its reviews and the
 * default branch's `HEAD` check runs (only a fallback, and not about this PR),
 * then the head commit's check runs and the head commit itself (with its whole
 * diff, for the last-commit line). Measured on this repo: ~1.45 s. The GraphQL
 * request is one round, ~1.1 s, ~10 KB and 1 rate-limit point.
 */

import type { CICheck, MergeableState, PRCommit, PRDetail, ReviewDecision } from '@funny/shared';

import { githubGraphQL } from './helpers.js';

/** The workflow of an Actions check. It needs access to the repository's Actions. */
const WORKFLOW_FIELDS = 'workflowRun { event workflow { name } }';

const prDetailQuery = (workflowFields: string) => `
  query PullRequestDetail($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        number
        title
        body
        state
        isDraft
        merged
        mergeable
        mergeStateStatus
        reviewDecision
        reviewRequests(first: 1) { totalCount }
        url
        additions
        deletions
        changedFiles
        createdAt
        updatedAt
        author { __typename login avatarUrl }
        headRefName
        headRefOid
        baseRefName
        reviews(last: 100) { nodes { state author { __typename login } } }
        commits(last: 1) {
          totalCount
          nodes {
            commit {
              oid
              message
              committedDate
              author { name user { login avatarUrl } }
              checkSuites(first: 50) {
                nodes {
                  app { name logoUrl(size: 40) }
                  ${workflowFields}
                  checkRuns(first: 100) {
                    nodes { databaseId name title status conclusion url startedAt completedAt }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`;

interface CheckRunNode {
  databaseId: number;
  name: string;
  title?: string | null;
  status: string;
  conclusion: string | null;
  url: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

interface CheckSuiteNode {
  app: { name: string; logoUrl?: string } | null;
  /** Absent for an app other than Actions, or when the token cannot read Actions. */
  workflowRun?: { event: string; workflow: { name: string } } | null;
  checkRuns: { nodes: CheckRunNode[] } | null;
}

interface PRDetailNode {
  number: number;
  title: string;
  body: string | null;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  merged: boolean;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  /** `CLEAN`, `HAS_HOOKS`, `BLOCKED`, `BEHIND`, `UNSTABLE`, `DIRTY`, `DRAFT` or `UNKNOWN`. */
  mergeStateStatus: string;
  /** Null where no rule of the repository requires a review. */
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  reviewRequests: { totalCount: number } | null;
  url: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  createdAt: string;
  updatedAt: string;
  author: { login: string; avatarUrl: string } | null;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  reviews: { nodes: Array<{ state: string; author: { login: string } | null }> } | null;
  commits: {
    totalCount: number;
    nodes: Array<{
      commit: {
        oid: string;
        message: string;
        committedDate: string;
        author: { name: string | null; user: { login: string; avatarUrl: string } | null } | null;
        checkSuites: {
          nodes: CheckSuiteNode[];
        } | null;
      };
    }>;
  };
}

export interface PRDetailData {
  repository: { pullRequest: PRDetailNode | null } | null;
}

/** Latest decisive review per author, then ranked. A comment alone decides nothing. */
function decisionFromReviews(reviews: Array<{ state: string; login: string }>): ReviewDecision {
  const latestByAuthor = new Map<string, string>();
  for (const r of reviews) {
    if (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED') {
      latestByAuthor.set(r.login, r.state);
    }
  }
  const states = [...latestByAuthor.values()];
  if (states.includes('CHANGES_REQUESTED')) return 'CHANGES_REQUESTED';
  return states.includes('APPROVED') ? 'APPROVED' : null;
}

/**
 * GitHub's own decision, which it only gives where the repository's rules require a review;
 * elsewhere the one its reviews add up to. A review still asked for outranks an approval.
 */
function reviewDecision(pr: PRDetailNode): ReviewDecision {
  const decision =
    pr.reviewDecision ??
    decisionFromReviews(
      (pr.reviews?.nodes ?? []).map((r) => ({ state: r.state, login: r.author?.login ?? '' })),
    );
  if (decision === 'CHANGES_REQUESTED' || decision === 'REVIEW_REQUIRED') return decision;
  return (pr.reviewRequests?.totalCount ?? 0) > 0 ? 'REVIEW_REQUESTED' : decision;
}

/** GraphQL check status → the REST values the client reads (waiting/pending count as queued). */
function checkStatus(status: string): CICheck['status'] {
  if (status === 'COMPLETED') return 'completed';
  if (status === 'IN_PROGRESS') return 'in_progress';
  return 'queued';
}

/** An App without its own logo has a path of github.com's, which funny's pages cannot load. */
function appLogoUrl(url: string | undefined): string | null {
  return url?.startsWith('https://') ? url : null;
}

function mapCheckRun(run: CheckRunNode, suite: CheckSuiteNode): CICheck {
  return {
    id: run.databaseId,
    name: run.name,
    status: checkStatus(run.status),
    // SAFETY: GraphQL's CheckConclusionState values (SUCCESS, FAILURE, NEUTRAL,
    // CANCELLED, SKIPPED, TIMED_OUT, ACTION_REQUIRED, STALE, STARTUP_FAILURE)
    // lowercase to exactly the REST CICheckConclusion strings.
    conclusion: (run.conclusion?.toLowerCase() ?? null) as CICheck['conclusion'],
    html_url: run.url,
    started_at: run.startedAt,
    completed_at: run.completedAt,
    app_name: suite.app?.name ?? null,
    app_logo_url: appLogoUrl(suite.app?.logoUrl),
    workflow_name: suite.workflowRun?.workflow.name ?? null,
    event: suite.workflowRun?.event ?? null,
    title: run.title || null,
  };
}

const PASSING_CONCLUSIONS = new Set<CICheck['conclusion']>(['success', 'neutral', 'skipped']);

function tallyChecks(checks: CICheck[]) {
  const tally = { passed: 0, failed: 0, pending: 0 };
  for (const ck of checks) {
    if (ck.status !== 'completed') tally.pending++;
    else if (PASSING_CONCLUSIONS.has(ck.conclusion)) tally.passed++;
    else tally.failed++;
  }
  return tally;
}

/** `mergeStateStatus`es in which GitHub finds nothing missing, checks included. */
const CLEAN_MERGE_STATES = new Set(['CLEAN', 'HAS_HOOKS']);

/** `mergeable` alone only says the branches do not conflict, so it does not make a PR ready. */
function mergeableState(
  pr: PRDetailNode,
  review: ReviewDecision,
  pendingChecks: number,
): MergeableState {
  if (pr.mergeable === 'CONFLICTING') return 'conflicting';
  if (pr.mergeable !== 'MERGEABLE' || pr.mergeStateStatus === 'UNKNOWN') return 'unknown';
  const ready =
    CLEAN_MERGE_STATES.has(pr.mergeStateStatus) &&
    !pr.isDraft &&
    pendingChecks === 0 &&
    (review === null || review === 'APPROVED');
  return ready ? 'mergeable' : 'blocked';
}

/** Maps the GraphQL PR to the REST-era `PRDetail` the client reads; `null` when it does not exist. */
export function mapPRDetail(data: PRDetailData): PRDetail | null {
  const pr = data.repository?.pullRequest;
  if (!pr) return null;
  const head = pr.commits.nodes[0]?.commit;
  const checks = (head?.checkSuites?.nodes ?? []).flatMap((suite) =>
    (suite.checkRuns?.nodes ?? []).map((run) => mapCheckRun(run, suite)),
  );
  const tally = tallyChecks(checks);
  const review = reviewDecision(pr);
  const lastCommit: PRCommit | null = head
    ? {
        sha: head.oid,
        message: head.message,
        author: head.author?.user
          ? { login: head.author.user.login, avatar_url: head.author.user.avatarUrl }
          : null,
        author_name: head.author?.name ?? null,
        date: head.committedDate,
      }
    : null;

  return {
    number: pr.number,
    title: pr.title,
    body: pr.body ?? '',
    state: pr.state === 'OPEN' ? 'open' : 'closed',
    draft: pr.isDraft,
    merged: pr.merged,
    mergeable_state: mergeableState(pr, review, tally.pending),
    html_url: pr.url,
    additions: pr.additions,
    deletions: pr.deletions,
    changed_files: pr.changedFiles,
    commits: pr.commits.totalCount,
    head: { ref: pr.headRefName, sha: pr.headRefOid },
    base: { ref: pr.baseRefName },
    user: pr.author ? { login: pr.author.login, avatar_url: pr.author.avatarUrl } : null,
    review_decision: review,
    checks,
    checks_passed: tally.passed,
    checks_failed: tally.failed,
    checks_pending: tally.pending,
    created_at: pr.createdAt,
    updated_at: pr.updatedAt,
    last_commit: lastCommit,
  };
}

export async function fetchPRDetail(
  owner: string,
  repo: string,
  number: number,
  token: string,
): Promise<PRDetail | null> {
  const read = (workflowFields: string) =>
    githubGraphQL<PRDetailData>(prDetailQuery(workflowFields), { owner, repo, number }, token);
  try {
    return mapPRDetail(await read(WORKFLOW_FIELDS));
  } catch (error) {
    // One field the token may not read fails the whole request: a token without access to
    // Actions still gets the pull request, without the workflows' names.
    if (!(error instanceof Error) || !/not accessible/i.test(error.message)) throw error;
    return mapPRDetail(await read(''));
  }
}
