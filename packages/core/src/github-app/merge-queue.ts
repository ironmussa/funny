/**
 * GitHub's merge queue for a pull request (change factory-agent-roles, D8):
 * whether a base branch requires it, adding a pull request to it, and where
 * the pull request stands. Where the queue is required, GitHub itself tests
 * each change on the current base and merges it; the issue factory only
 * enqueues and follows.
 */

import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { GithubCallError, GithubRequestBody, RepoGithub } from './repo-github.js';

/** A branch as path segments: `release/1.x` keeps its slashes. */
const refPath = (ref: string) => ref.split('/').map(encodeURIComponent).join('/');

interface RestBranchRule {
  type: string;
}

/**
 * Whether an active rule of `branch` requires the merge queue
 * (`GET /rules/branches/{branch}`). False where rules are not available.
 */
export function requiresMergeQueue(
  github: RepoGithub,
  repo: string,
  branch: string,
): ResultAsync<boolean, GithubCallError> {
  return (
    github
      .json<RestBranchRule[]>(
        repo,
        'GET',
        `/repos/${repo}/rules/branches/${refPath(branch)}?per_page=100`,
      )
      .map((rules) => rules.some((rule) => rule.type === 'merge_queue'))
      // No rules for the branch (404), or a repository whose plan has no rules
      // at all (403, a private repository on GitHub Free): nothing requires the
      // queue. Seen on a real private repository, where every merge failed here.
      .orElse((e) => (e.status === 404 || e.status === 403 ? okAsync(false) : errAsync(e)))
  );
}

interface GraphqlAnswer<T> {
  data?: T | null;
  errors?: Array<{ message: string }>;
}

const PULL_REQUEST_QUEUE = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { id merged state mergeQueueEntry { state position } }
  }
}`;

const ENQUEUE = `mutation($id: ID!, $head: GitObjectID) {
  enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) {
    mergeQueueEntry { state }
  }
}`;

interface QueueQuery {
  repository?: {
    pullRequest?: {
      id: string;
      merged: boolean;
      state: string;
      mergeQueueEntry?: { state: string; position?: number | null } | null;
    } | null;
  } | null;
}

export type MergeQueueState =
  /**
   * In the queue: GitHub is testing it on the base, or it waits its turn.
   * `position`: its place in the queue (1 is next), or null when GitHub gave none.
   */
  | { kind: 'queued'; id: string; position: number | null }
  /** GitHub merged it. */
  | { kind: 'merged'; id: string }
  /** Open and not in the queue: never added, or removed (its checks failed there, or a conflict). */
  | { kind: 'not-queued'; id: string }
  /** Closed without a merge. */
  | { kind: 'closed'; id: string };

function graphql<T>(
  github: RepoGithub,
  repo: string,
  query: string,
  variables: GithubRequestBody,
): ResultAsync<GraphqlAnswer<T>, GithubCallError> {
  return github.json<GraphqlAnswer<T>>(repo, 'POST', '/graphql', { query, variables });
}

/** Where pull request `number` stands in its base branch's merge queue. */
export function mergeQueueState(
  github: RepoGithub,
  repo: string,
  number: number,
): ResultAsync<MergeQueueState, GithubCallError> {
  const [owner, name] = repo.split('/');
  return graphql<QueueQuery>(github, repo, PULL_REQUEST_QUEUE, { owner, name, number }).andThen(
    (answer): ResultAsync<MergeQueueState, GithubCallError> => {
      const pull = answer.data?.repository?.pullRequest;
      if (!pull) {
        return errAsync({
          message: `GitHub did not answer the merge queue state of #${number}: ${answer.errors?.[0]?.message ?? 'no pull request'}`,
        });
      }
      if (pull.merged) return okAsync({ kind: 'merged', id: pull.id });
      if (pull.mergeQueueEntry) {
        const position = pull.mergeQueueEntry.position ?? null;
        return okAsync({ kind: 'queued', id: pull.id, position });
      }
      return okAsync({ kind: pull.state === 'OPEN' ? 'not-queued' : 'closed', id: pull.id });
    },
  );
}

export type EnqueueResult =
  | { kind: 'queued' }
  /** GitHub had already merged it (a run resumed after its queue merged it). */
  | { kind: 'merged' }
  /** The head is no longer `expectedHeadSha`. */
  | { kind: 'head-moved' }
  /** GitHub refused: its reason (checks not ready, a rule, a conflict). */
  | { kind: 'refused'; reason: string };

/**
 * Add the pull request (its GraphQL `id`) to the merge queue, only while its
 * head is `expectedHeadSha`.
 */
export function enqueuePullRequest(
  github: RepoGithub,
  repo: string,
  id: string,
  expectedHeadSha: string,
): ResultAsync<EnqueueResult, GithubCallError> {
  return graphql<unknown>(github, repo, ENQUEUE, { id, head: expectedHeadSha }).map(
    (answer): EnqueueResult => {
      const error = answer.errors?.[0]?.message;
      if (!error) return { kind: 'queued' };
      // Already in the queue (a resumed run): it is where it should be.
      if (/already (queued|in the (merge )?queue)/i.test(error)) return { kind: 'queued' };
      if (/head (sha|oid)|expected head/i.test(error)) return { kind: 'head-moved' };
      return { kind: 'refused', reason: error };
    },
  );
}

const PULL_REQUEST_PENDING_MERGE = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { id merged state autoMergeRequest { enabledAt } mergeQueueEntry { state } }
  }
}`;

const DISABLE_AUTO_MERGE = `mutation($id: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { number } }
}`;

const DEQUEUE = `mutation($id: ID!) {
  dequeuePullRequest(input: { id: $id }) { mergeQueueEntry { state } }
}`;

interface PendingMergeQuery {
  repository?: {
    pullRequest?: {
      id: string;
      merged: boolean;
      state: string;
      autoMergeRequest?: { enabledAt: string } | null;
      mergeQueueEntry?: { state: string } | null;
    } | null;
  } | null;
}

export type CancelMergeResult =
  /** Its auto-merge was turned off and it left the merge queue, as it had them. */
  | { kind: 'cancelled'; autoMerge: boolean; dequeued: boolean }
  /** Nothing would merge it: no auto-merge, not queued, or no longer open. */
  | { kind: 'none' }
  /** GitHub had already merged it. */
  | { kind: 'merged' };

/**
 * Take back what would merge pull request `number` without the caller: turn
 * its auto-merge off and remove it from the merge queue. A run the member
 * stopped must not be merged by GitHub afterwards.
 */
export function cancelPendingMerge(
  github: RepoGithub,
  repo: string,
  number: number,
): ResultAsync<CancelMergeResult, GithubCallError> {
  const [owner, name] = repo.split('/');
  return graphql<PendingMergeQuery>(github, repo, PULL_REQUEST_PENDING_MERGE, {
    owner,
    name,
    number,
  }).andThen((answer) => {
    const pull = answer.data?.repository?.pullRequest;
    // A partial answer (errors beside data) may carry null for a field it
    // could not read: `autoMergeRequest: null` would then read as "nothing
    // to take back" while GitHub still merges it.
    const error = answer.errors?.[0]?.message;
    if (pull && !error) return takeBackPendingMerge(github, repo, pull);
    return errAsync({
      message: `GitHub did not answer the pending merge of #${number}: ${error ?? 'no pull request'}`,
    });
  });
}

type PendingMergePull = NonNullable<NonNullable<PendingMergeQuery['repository']>['pullRequest']>;

/** Turn off what `pull` has of auto-merge and the queue, in that order. */
function takeBackPendingMerge(
  github: RepoGithub,
  repo: string,
  pull: PendingMergePull,
): ResultAsync<CancelMergeResult, GithubCallError> {
  if (pull.merged) return okAsync({ kind: 'merged' });
  const autoMerge = !!pull.autoMergeRequest;
  const dequeued = !!pull.mergeQueueEntry;
  const mutations = [autoMerge && DISABLE_AUTO_MERGE, dequeued && DEQUEUE].filter(
    (query): query is string => typeof query === 'string',
  );
  if (pull.state !== 'OPEN' || mutations.length === 0) return okAsync({ kind: 'none' });
  const mutate = (query: string) =>
    graphql<unknown>(github, repo, query, { id: pull.id }).andThen((answer) => {
      const error = answer.errors?.[0]?.message;
      return error ? errAsync<void, GithubCallError>({ message: error }) : okAsync(undefined);
    });
  return mutations
    .reduce<ResultAsync<void, GithubCallError>>(
      (done, query) => done.andThen(() => mutate(query)),
      okAsync(undefined),
    )
    .map((): CancelMergeResult => ({ kind: 'cancelled', autoMerge, dequeued }));
}
