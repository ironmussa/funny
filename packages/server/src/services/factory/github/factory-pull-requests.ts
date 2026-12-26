/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * A factory run's pull request on GitHub, for the `wait_ci` / `merge` flow
 * steps (change factory-flow-execution, group 2). The GitHub logic is the
 * issue factory's, shared from `@funny/core/github-app`
 * (`createPullRequestCi`); this binds it to the server's GitHub App token for
 * the run's repository, capped by the factory ENABLER's own access
 * (`accessCapToken`), never another user's credentials. A merge needs write
 * access and green checks; nothing here bypasses branch protections.
 */

import {
  cancelPendingMerge,
  canWriteToRepo,
  commentOnPullRequest,
  listPullRequestComments,
  replyToReviewComment,
  baseChangesSince,
  baseDistance,
  commentReview,
  commitParents,
  createGithubIntegration,
  createPullRequestCi,
  type PullRequestCi,
  createRepoCheckOps,
  createRepoGithub,
  enqueuePullRequest,
  listPullRequestFiles,
  blockedCiStates,
  mergeQueueState,
  mergeStates,
  REGRESSION_PROOF_CHECK,
  requiresMergeQueue,
  REVIEW_STATUS_CONTEXT,
  setCommitStatus,
  updateBranch,
  type EnqueueResult,
  type FailingCheck,
  type GithubCallError,
  type MergeMethod,
  type RepoGithub,
} from '@funny/core/github-app';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { serverActivities, type ServerActivities } from '../../activities/server-activities.js';
import type { AccessLevel, IssueError, RepoToken } from '../../github-app/token-issuer.js';
import type {
  FactoryCloseOutcome,
  FactoryHostMergeQueue,
  FactoryMergeOptions,
  FactoryMergeOutcome,
  FactoryPullRequestRef,
  FactoryPullRequests,
  FactoryPullState,
  FactoryReplacedBy,
  HostAccessError,
  HostAccessErrorKind,
  QueueReading,
} from '../host/index.js';
import { retryTransientGithub } from './factory-github-retry.js';
import { toHostCallError } from './factory-host-errors.js';
import { hostLanding } from './factory-host-facing.js';

export type {
  FactoryMergeOptions,
  FactoryMergeOutcome,
  FactoryProofCheck,
  FactoryPullRequestRef,
  FactoryPullRequests,
  FactoryReplacedBy,
} from '../host/index.js';

/** The host's access error, under the names this adapter and its tests use. */
export type FactoryPullRequestErrorKind = HostAccessErrorKind;
export type FactoryPullRequestError = HostAccessError;

/** The comment left on a pull request closed because a newer run replaced its run. */
function replacedComment(by: FactoryReplacedBy): string {
  const issue = by.issueNumber === null ? 'this change' : `#${by.issueNumber}`;
  const where = by.prNumber === null ? '' : ` Its pull request is #${by.prNumber}.`;
  return `Closed from funny's issue factory: a newer run of ${issue} replaced the run that opened this pull request.${where}`;
}

const WORKFLOW_RUN = /\/actions\/runs\/(\d+)(?:\/|$)/;

/** The GitHub Actions workflow run a check links to (`…/actions/runs/<id>/job/<id>`), or null. */
export function workflowRunIdOf(url: string | undefined): number | null {
  const id = url ? Number(WORKFLOW_RUN.exec(url)?.[1]) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

const NO_RERUNNER: FactoryPullRequestError = {
  kind: 'not-configured',
  message: 'No Actions re-runner is configured.',
};

/** Ask GitHub to re-run the failed jobs of each workflow run behind `checks`; answers how many. */
function rerunFailedJobs(
  github: ReturnType<typeof createRepoGithub>,
  repo: string,
  checks: readonly FailingCheck[],
): ResultAsync<number, GithubCallError> {
  const runIds = [
    ...new Set(
      checks.flatMap((check) => {
        const id = workflowRunIdOf(check.url);
        return id === null ? [] : [id];
      }),
    ),
  ];
  return ResultAsync.combine(
    runIds.map((id) =>
      github.json(repo, 'POST', `/repos/${repo}/actions/runs/${id}/rerun-failed-jobs`),
    ),
  ).map(() => runIds.length);
}

export interface FactoryPullRequestsDeps {
  /**
   * A token for `repo` capped by the owner token's access — in production the
   * issuer of `github-app/token-issuer.ts`, as the watcher's GitHub side uses.
   */
  issue(repo: string, ownerToken: string | null): ResultAsync<RepoToken, IssueError>;
  /** The personal token whose access caps the App token — in production `accessCapToken`. */
  ownerToken(userId: string, projectId: string): Promise<string | null>;
  /** A token that may only write checks (`issueCheckPublisher`); absent: no check is published. */
  issueCheckPublisher?(repo: string, ownerToken: string | null): ResultAsync<RepoToken, IssueError>;
  /** A token that may only write commit statuses (`issueStatusPublisher`); absent: no status is set. */
  issueStatusPublisher?(
    repo: string,
    ownerToken: string | null,
  ): ResultAsync<RepoToken, IssueError>;
  /** A token that may only re-run Actions jobs (`issueActionsRerunner`); absent: nothing is re-run. */
  issueActionsRerunner?(
    repo: string,
    ownerToken: string | null,
  ): ResultAsync<RepoToken, IssueError>;
  /** The connected App's id, to tell a check pinned to it; absent or null: nothing is held. */
  appId?(): ResultAsync<string | null, IssueError>;
  fetch?: typeof fetch;
  api?: string;
  /** Records each merge as a `factory.merge` activity of the enabler (default: the server's). */
  activities?: Pick<ServerActivities, 'recordServerActivity'>;
  /** The waits before a write GitHub failed to answer is tried again (default: three, see `factory-github-retry.ts`). */
  transientRetryDelaysMs?: readonly number[];
  /** Injected wait between those attempts, for tests. */
  retrySleep?: (ms: number) => PromiseLike<void>;
}

/** How a write GitHub failed to answer is tried again (`factory-github-retry.ts`). */
const retryOptionsOf = (
  deps: Pick<FactoryPullRequestsDeps, 'transientRetryDelaysMs' | 'retrySleep'>,
  what: string,
  signal: AbortSignal | undefined,
) => ({ what, signal, delaysMs: deps.transientRetryDelaysMs, sleep: deps.retrySleep });

/** What to do about each way a token could not be minted. */
function accessError(error: IssueError, repo: string): FactoryPullRequestError {
  switch (error.kind) {
    case 'not-configured':
      return {
        kind: 'not-configured',
        message: `${error.message}. An admin connects the GitHub App in Preferences > GitHub.`,
      };
    case 'not-installed':
      return {
        kind: 'not-installed',
        // The issuer's message names the App's install page when its slug is known.
        message: error.message.includes('https://')
          ? error.message
          : `The GitHub App is not installed on ${repo}. Install it on that repository.`,
      };
    case 'no-access':
      return {
        kind: 'no-access',
        message: `${error.message}. The factory's enabler connects their GitHub account, or saves a token with access to ${repo}, in Preferences > GitHub.`,
      };
    case 'not-reachable':
      return {
        kind: 'no-access',
        message: `${error.message}. The factory's enabler chooses its repositories in Preferences > GitHub.`,
      };
    default:
      return { kind: 'github-error', message: error.message };
  }
}

/** A failed call as the port's error: the recorded kind, and the failure as the host's rules class it. */
function callError(error: GithubCallError): FactoryPullRequestError {
  const { kind: failure, ...said } = toHostCallError(error);
  const kind =
    error.kind === 'not-installed' || error.kind === 'not-configured' || error.kind === 'no-access'
      ? error.kind
      : 'github-error';
  return { ...said, kind, failure };
}

/**
 * A merge the factory made for its enabler (track-funny-actions): the merged
 * pull request, and the remote branch when it was deleted. A branch left
 * behind fails the activity, not the merge step.
 */
function recordFactoryMerge(
  activities: NonNullable<FactoryPullRequestsDeps['activities']>,
  pr: FactoryPullRequestRef,
  branchError: string | null,
  deleted: boolean,
) {
  return activities.recordServerActivity(
    {
      kind: 'factory.merge',
      userId: pr.userId,
      projectId: pr.projectId,
      title: `Merged ${pr.repo}#${pr.number}`,
      input: { prNumber: pr.number },
      origin: 'system',
    },
    branchError
      ? {
          ok: false,
          error: `Merged, but the branch ${pr.branch} could not be deleted: ${branchError}`,
          effects: [{ effect: 'pr-merged', target: `${pr.repo}#${pr.number}` }],
        }
      : {
          ok: true,
          effects: [
            { effect: 'pr-merged', target: `${pr.repo}#${pr.number}` },
            ...(deleted && pr.branch
              ? [{ effect: 'remote-branch-deleted' as const, target: pr.branch }]
              : []),
          ],
        },
  );
}

/** The input of a `factory.close-pr` activity (`ACTIVITY_KINDS`). */
type ClosePrActivityInput = {
  prNumber: number;
  issueNumber?: number;
  replacedBy?: number;
};

/**
 * A replaced run's pull request a member closed (track-funny-actions). A
 * branch left behind fails the activity, not the close.
 */
function recordFactoryClose(
  activities: NonNullable<FactoryPullRequestsDeps['activities']>,
  pr: FactoryPullRequestRef,
  by: FactoryReplacedBy,
  result: { closed: boolean; branchError: string | null; deleted: boolean },
  origin: 'user' | 'system',
) {
  const closed = result.closed
    ? [{ effect: 'pr-closed' as const, target: `${pr.repo}#${pr.number}` }]
    : [];
  const input: ClosePrActivityInput = { prNumber: pr.number };
  if (by.issueNumber !== null) input.issueNumber = by.issueNumber;
  if (by.prNumber !== null) input.replacedBy = by.prNumber;
  return activities.recordServerActivity(
    {
      kind: 'factory.close-pr',
      userId: pr.userId,
      projectId: pr.projectId,
      title: `Closed ${pr.repo}#${pr.number}`,
      input,
      origin,
    },
    result.branchError
      ? {
          ok: false,
          error: `Closed, but the branch ${pr.branch} could not be deleted: ${result.branchError}`,
          effects: closed,
        }
      : {
          ok: true,
          effects: [
            ...closed,
            ...(result.deleted && pr.branch
              ? [{ effect: 'remote-branch-deleted' as const, target: pr.branch }]
              : []),
          ],
        },
  );
}

/** `FactoryPullRequests.closeReplaced`, over the enabler's write-capped GitHub calls. */
function closeReplacedPullRequest(
  github: PullRequestCi,
  activities: NonNullable<FactoryPullRequestsDeps['activities']>,
  pr: FactoryPullRequestRef,
  by: FactoryReplacedBy,
  origin: 'user' | 'system' = 'user',
): ResultAsync<FactoryCloseOutcome, FactoryPullRequestError> {
  return github
    .mergeState(pr.repo, pr.number)
    .mapErr(callError)
    .andThen((merge): ResultAsync<FactoryCloseOutcome, FactoryPullRequestError> => {
      if (merge.state === 'merged') return okAsync({ kind: 'merged' });
      const wasOpen = merge.state === 'open';
      const closed = wasOpen
        ? github
            .comment(pr.repo, pr.number, replacedComment(by))
            .andThen(() => github.close(pr.repo, pr.number))
        : okAsync<void, GithubCallError>(undefined);
      return closed.mapErr(callError).andThen(() => {
        const branch = pr.branch;
        // A branch that stays is reported on the activity; the pull request is closed either way.
        const deletion: ResultAsync<string | null, never> = branch
          ? github
              .deleteBranch(pr.repo, branch, merge.baseRef || undefined)
              .map((): string | null => null)
              .orElse((error) => okAsync(error.message))
          : okAsync(null);
        return deletion.andThen((branchError) => {
          const deleted = !!branch && branchError === null;
          const outcome: FactoryCloseOutcome = {
            kind: wasOpen ? 'closed' : 'already-closed',
            branchDeleted: deleted,
          };
          return ResultAsync.fromSafePromise(
            recordFactoryClose(
              activities,
              pr,
              by,
              { closed: wasOpen, branchError, deleted },
              origin,
            ),
          ).map(() => outcome);
        });
      });
    });
}

/** A token for the run's repository, refused when the enabler's level is below `needs`. */
const repoTokenFor =
  (deps: Pick<FactoryPullRequestsDeps, 'ownerToken' | 'issue'>) =>
  (pr: FactoryPullRequestRef, needs: AccessLevel) =>
  (repo: string): ResultAsync<string, FactoryPullRequestError> =>
    ResultAsync.fromSafePromise(deps.ownerToken(pr.userId, pr.projectId))
      .andThen((ownerToken) =>
        deps.issue(repo, ownerToken).mapErr((error) => accessError(error, repo)),
      )
      .andThen((token) =>
        needs === 'write' && token.level !== 'write'
          ? errAsync<string, FactoryPullRequestError>({
              kind: 'no-access',
              message: `The factory's enabler can only read ${repo}; merging needs write access.`,
            })
          : okAsync(token.token),
      );

/**
 * The port's batch reads (`pullStates`, `blockedCiStates`): many pull requests
 * of one repository per GitHub request, read with `githubFor`'s token.
 */
function batchReads(
  githubFor: (owner: Omit<FactoryPullRequestRef, 'number' | 'branch'>) => RepoGithub,
): Pick<FactoryPullRequests, 'pullStates' | 'blockedCiStates'> {
  return {
    pullStates: (owner, numbers) => readPullStates(githubFor(owner), owner.repo, numbers),
    blockedCiStates: (owner, numbers) =>
      blockedCiStates(githubFor(owner), owner.repo, numbers).mapErr(callError),
  };
}

/** `pullStates`: many pull requests of `repo` in one GitHub request, as the port's shape. */
function readPullStates(
  github: RepoGithub,
  repo: string,
  numbers: readonly number[],
): ResultAsync<Map<number, FactoryPullState>, FactoryPullRequestError> {
  return mergeStates(github, repo, numbers)
    .map(
      (states) =>
        new Map(
          [...states].map(([n, merge]): [number, FactoryPullState] => [
            n,
            {
              state: merge.state,
              sha: merge.headSha,
              baseRef: merge.baseRef,
              autoMerge: merge.autoMerge,
            },
          ]),
        ),
    )
    .mapErr(callError);
}

/** A pull request's description (`FactoryPullRequests.body`). */
function pullRequestBody(
  githubFor: (pr: FactoryPullRequestRef, needs: AccessLevel) => RepoGithub,
): NonNullable<FactoryPullRequests['body']> {
  const path = (pr: FactoryPullRequestRef) => `/repos/${pr.repo}/pulls/${pr.number}`;
  return {
    read: (pr) =>
      githubFor(pr, 'read')
        .json<{ body: string | null }>(pr.repo, 'GET', path(pr))
        .map((pull) => pull.body ?? '')
        .mapErr(callError),
    write: (pr, body) =>
      githubFor(pr, 'write')
        .json(pr.repo, 'PATCH', path(pr), { body })
        .map(() => undefined)
        .mapErr(callError),
  };
}

/** GitHub's merge queue for a pull request, with the client `githubFor` builds for it. */
function githubMergeQueue(
  githubFor: (pr: FactoryPullRequestRef, needs: AccessLevel) => RepoGithub,
): FactoryHostMergeQueue {
  return {
    required: (pr, baseRef) =>
      requiresMergeQueue(githubFor(pr, 'read'), pr.repo, baseRef).mapErr(callError),

    enqueue(pr, headSha) {
      const github = githubFor(pr, 'write');
      // Only a pull request that is open and not queued yet is added: one the
      // queue already merged (a run resumed after it) or still holds is where
      // it should be, and GitHub would refuse it as closed or queued.
      return mergeQueueState(github, pr.repo, pr.number)
        .andThen((state): ResultAsync<EnqueueResult, GithubCallError> => {
          if (state.kind === 'merged') return okAsync({ kind: 'merged' });
          if (state.kind === 'queued') return okAsync({ kind: 'queued' });
          return enqueuePullRequest(github, pr.repo, state.id, headSha);
        })
        .mapErr(callError);
    },

    state: (pr) =>
      mergeQueueState(githubFor(pr, 'read'), pr.repo, pr.number)
        .map((state): QueueReading => ({
          kind: state.kind,
          position: state.kind === 'queued' ? state.position : null,
        }))
        .mapErr(callError),
  };
}

/**
 * GitHub's pull requests: the host's port, and the merge queue's three calls
 * by the names this adapter has always had (its own tests call them).
 */
export type GithubPullRequests = FactoryPullRequests & {
  mergeQueueRequired: FactoryHostMergeQueue['required'];
  enqueue: FactoryHostMergeQueue['enqueue'];
  queueState: FactoryHostMergeQueue['state'];
};

export function createFactoryPullRequests(deps: FactoryPullRequestsDeps): GithubPullRequests {
  const activities = deps.activities ?? serverActivities;

  const recordMerge = (pr: FactoryPullRequestRef, branchError: string | null, deleted: boolean) =>
    recordFactoryMerge(activities, pr, branchError, deleted);

  const tokenFor = repoTokenFor(deps);

  const repoGithubFor = (pr: FactoryPullRequestRef, needs: AccessLevel) =>
    createRepoGithub({
      tokenFor: tokenFor(pr, needs),
      fetch: deps.fetch,
      api: deps.api,
      userAgent: 'funny-issue-factory',
    });
  const pullRequestsFor = (pr: FactoryPullRequestRef, needs: AccessLevel) =>
    createPullRequestCi(repoGithubFor(pr, needs));

  /** GitHub calls with a server-only token (`issuer`): one that writes checks or statuses only. */
  const serverOnlyGithub = (
    pr: FactoryPullRequestRef,
    issuer: (repo: string, ownerToken: string | null) => ResultAsync<RepoToken, IssueError>,
  ) =>
    createRepoGithub({
      tokenFor: (repo) =>
        ResultAsync.fromSafePromise(deps.ownerToken(pr.userId, pr.projectId))
          .andThen((ownerToken) =>
            issuer(repo, ownerToken).mapErr((error) => accessError(error, repo)),
          )
          .map((token) => token.token),
      fetch: deps.fetch,
      api: deps.api,
      userAgent: 'funny-issue-factory',
    });

  /** Whether GitHub holds the proof's check on `baseRef`, pinned to this App. */
  const proofCheckHeld = (
    pr: FactoryPullRequestRef,
    baseRef: string,
  ): ResultAsync<boolean, FactoryPullRequestError> => {
    if (!deps.appId || !baseRef) return okAsync(false);
    return deps
      .appId()
      .mapErr((error) => accessError(error, pr.repo))
      .andThen((appId) =>
        appId && /^\d+$/.test(appId)
          ? createRepoCheckOps(repoGithubFor(pr, 'read'))
              .isCheckHeldByApp(pr.repo, baseRef, REGRESSION_PROOF_CHECK, Number(appId))
              .mapErr(callError)
          : okAsync(false),
      );
  };

  /**
   * Merge `sha` directly. Refused because the head moved: not merged. Refused
   * for an unmet requirement: auto-merge when allowed and GitHub holds the
   * proof's check, else not merged with how to let the factory auto-merge.
   *
   * A merge GitHub failed to answer (a 5xx) is tried again, but only after
   * reading the pull request: GitHub merges behind a 502 at times, and a
   * second merge of a merged pull request is a refusal.
   */
  const mergePinned = (
    pr: FactoryPullRequestRef,
    sha: string,
    method: MergeMethod,
    options: FactoryMergeOptions,
  ): ResultAsync<FactoryMergeOutcome, FactoryPullRequestError> =>
    retryTransientGithub(
      () =>
        createRepoCheckOps(repoGithubFor(pr, 'write')).pinnedMerge(pr.repo, pr.number, sha, method),
      {
        ...retryOptionsOf(deps, `merge of ${pr.repo}#${pr.number}`, options.signal),
        alreadyDone: () =>
          pullRequestsFor(pr, 'read')
            .mergeState(pr.repo, pr.number)
            .map((state) =>
              state.state === 'merged' ? { kind: 'merged' as const, method } : null,
            ),
      },
    )
      .mapErr(callError)
      .andThen((result): ResultAsync<FactoryMergeOutcome, FactoryPullRequestError> => {
        if (result.kind === 'merged') {
          return okAsync({ kind: 'merged', method: result.method, branchDeleted: false });
        }
        const refused = `GitHub refused to merge the proved commit ${sha}: ${result.reason}`;
        if (!result.headMoved && options.autoMergeAtSha) {
          return autoMergeOrMerge(pullRequestsFor(pr, 'write'), pr, method, sha);
        }
        if (result.headMoved || !options.autoMergeWhenHeld) {
          return okAsync({ kind: 'not-mergeable', reason: refused });
        }
        return pullRequestsFor(pr, 'read')
          .mergeState(pr.repo, pr.number)
          .mapErr(callError)
          .andThen((state) =>
            state.headSha !== sha
              ? okAsync<FactoryMergeOutcome, FactoryPullRequestError>({
                  kind: 'not-mergeable',
                  reason: `The pull request head moved from the proved commit ${sha}.`,
                })
              : proofCheckHeld(pr, state.baseRef).andThen((held) =>
                  held
                    ? autoMergeOrMerge(pullRequestsFor(pr, 'write'), pr, method, sha)
                    : okAsync<FactoryMergeOutcome, FactoryPullRequestError>({
                        kind: 'not-mergeable',
                        reason: `${refused}. The factory enables auto-merge only where GitHub holds the proof: require the "${REGRESSION_PROOF_CHECK}" check from this GitHub App on ${state.baseRef || 'the base branch'} (a ruleset or branch protection).`,
                      }),
                ),
          );
      });

  const queue = githubMergeQueue(repoGithubFor);

  return {
    ...batchReads((owner) => repoGithubFor({ ...owner, number: 0 }, 'read')),
    retarget: (pr, base) =>
      repoGithubFor(pr, 'write')
        .json(pr.repo, 'PATCH', `/repos/${pr.repo}/pulls/${pr.number}`, { base })
        .map(() => undefined)
        .mapErr((e): FactoryPullRequestError => ({ kind: 'github-error', message: e.message })),
    body: pullRequestBody(repoGithubFor),
    integrationFor: (owner) =>
      hostLanding(
        createGithubIntegration(repoGithubFor({ ...owner, repo: '', number: 0 }, 'write')),
      ),
    ciState(pr, required) {
      return pullRequestsFor(pr, 'read').ciState(pr.repo, pr.number, required).mapErr(callError);
    },

    prState(pr) {
      return pullRequestsFor(pr, 'read')
        .mergeState(pr.repo, pr.number)
        .map((merge) => merge.state)
        .mapErr(callError);
    },

    cancelMerge(pr) {
      return cancelPendingMerge(repoGithubFor(pr, 'write'), pr.repo, pr.number)
        .map((result) => result.kind)
        .mapErr(callError);
    },

    closeReplaced(pr, by, origin) {
      return closeReplacedPullRequest(pullRequestsFor(pr, 'write'), activities, pr, by, origin);
    },

    pullHead(pr) {
      return pullRequestsFor(pr, 'read')
        .mergeState(pr.repo, pr.number)
        .map((merge) => ({
          sha: merge.headSha,
          baseRef: merge.baseRef,
          autoMerge: merge.autoMerge,
        }))
        .mapErr(callError);
    },

    changedFiles(pr) {
      return listPullRequestFiles(repoGithubFor(pr, 'read'), pr.repo, pr.number).mapErr(callError);
    },

    baseDistance(pr, baseRef, headSha) {
      return baseDistance(repoGithubFor(pr, 'read'), pr.repo, baseRef, headSha).mapErr(callError);
    },

    updateBranch(pr, headSha, signal) {
      // Safe to repeat: the request names the head it expects, so one that did
      // take effect behind an error is answered "head moved" the second time.
      return retryTransientGithub(
        () => updateBranch(repoGithubFor(pr, 'write'), pr.repo, pr.number, headSha),
        retryOptionsOf(deps, `update-branch of ${pr.repo}#${pr.number}`, signal),
      ).mapErr(callError);
    },

    commitParents(pr, sha) {
      return commitParents(repoGithubFor(pr, 'read'), pr.repo, sha).mapErr(callError);
    },

    baseChanges(pr, headSha, baseRef) {
      return baseChangesSince(repoGithubFor(pr, 'read'), pr.repo, headSha, baseRef).mapErr(
        callError,
      );
    },

    // GitHub's merge queue, under the port's name and (for this adapter's
    // own callers) as the three calls it is made of.
    queue,
    mergeQueueRequired: queue.required,
    enqueue: queue.enqueue,
    queueState: queue.state,

    publishProofCheck(pr, check) {
      const issuer = deps.issueCheckPublisher;
      if (!issuer) {
        return errAsync<void, FactoryPullRequestError>({
          kind: 'not-configured',
          message: 'No check publisher is configured.',
        });
      }
      return createRepoCheckOps(serverOnlyGithub(pr, issuer))
        .createCheckRun({
          repo: pr.repo,
          headSha: check.headSha,
          name: REGRESSION_PROOF_CHECK,
          conclusion: check.conclusion,
          title: check.title,
          summary: check.summary,
        })
        .map(() => undefined)
        .mapErr(callError);
    },

    rerunBlockedChecks: (pr, checks) =>
      deps.issueActionsRerunner
        ? rerunFailedJobs(serverOnlyGithub(pr, deps.issueActionsRerunner), pr.repo, checks).mapErr(
            callError,
          )
        : errAsync(NO_RERUNNER),

    publishReview(pr, review) {
      const issuer = deps.issueStatusPublisher;
      const commented = review.body
        ? commentReview(repoGithubFor(pr, 'write'), pr.repo, pr.number, {
            commitId: review.sha,
            body: review.body,
          }).mapErr(callError)
        : okAsync<unknown, FactoryPullRequestError>(undefined);
      return commented.andThen(() => {
        if (!issuer) return okAsync({ status: false });
        return (
          setCommitStatus(serverOnlyGithub(pr, issuer), pr.repo, review.sha, {
            context: REVIEW_STATUS_CONTEXT,
            state: review.allowsMerge ? 'success' : 'failure',
            description: review.description,
          })
            .map(() => ({ status: true }))
            // The comment is on the pull request: a status GitHub refused is not an error.
            .orElse(() => okAsync({ status: false }))
        );
      });
    },

    comments: pullRequestComments(repoGithubFor),

    merge(pr, options = {}) {
      const github = pullRequestsFor(pr, 'write');
      return github
        .ciState(pr.repo, pr.number, options.requiredChecks)
        .mapErr(callError)
        .andThen((ci): ResultAsync<FactoryMergeOutcome, FactoryPullRequestError> => {
          const mergeable = ci.kind === 'green' || (ci.kind === 'none' && options.allowNoChecks);
          if (!mergeable) return okAsync({ kind: 'not-green', ci });
          const merged = options.sha
            ? mergePinned(pr, options.sha, options.method ?? 'squash', options)
            : autoMergeOrMerge(github, pr, options.method);
          return merged.andThen(
            (outcome): ResultAsync<FactoryMergeOutcome, FactoryPullRequestError> => {
              if (outcome.kind !== 'merged') return okAsync(outcome);
              if (!options.deleteBranch || !pr.branch) {
                return ResultAsync.fromSafePromise(recordMerge(pr, null, false)).map(() => outcome);
              }
              const branch = pr.branch;
              // Pull requests stacked on this one move to its base first (D10):
              // GitHub closes them when their base branch is deleted.
              return github
                .mergeState(pr.repo, pr.number)
                .andThen((merge) => github.deleteBranch(pr.repo, branch, merge.baseRef))
                .map(() => null)
                .orElse((error) => okAsync<string | null, never>(error.message))
                .andThen((branchError) =>
                  // The merge stands; a branch left behind is not a failed merge.
                  ResultAsync.fromSafePromise(recordMerge(pr, branchError, !branchError)).map(
                    (): FactoryMergeOutcome => ({ ...outcome, branchDeleted: !branchError }),
                  ),
                );
            },
          );
        });
    },
  };
}

/** What people and bots wrote on a pull request, and the factory's replies (openspec factory-pr-comments). */
function pullRequestComments(
  repoGithubFor: (
    pr: FactoryPullRequestRef,
    needs: AccessLevel,
  ) => ReturnType<typeof createRepoGithub>,
): NonNullable<FactoryPullRequests['comments']> {
  return {
    list: (pr) =>
      listPullRequestComments(repoGithubFor(pr, 'read'), pr.repo, pr.number).mapErr(callError),
    canWrite: (pr, login) =>
      canWriteToRepo(repoGithubFor(pr, 'read'), pr.repo, login).mapErr(callError),
    replyInline: (pr, commentId, body) =>
      replyToReviewComment(repoGithubFor(pr, 'write'), pr.repo, pr.number, commentId, body).mapErr(
        callError,
      ),
    comment: (pr, body) =>
      commentOnPullRequest(repoGithubFor(pr, 'write'), pr.repo, pr.number, body).mapErr(callError),
  };
}

/** GitHub's auto-merge, or a merge now when the pull request already meets every requirement. */
function autoMergeOrMerge(
  github: ReturnType<typeof createPullRequestCi>,
  pr: FactoryPullRequestRef,
  method: MergeMethod | undefined,
  /** Only this head: a push since it was proved enables nothing. */
  expectedHeadSha?: string,
): ResultAsync<FactoryMergeOutcome, FactoryPullRequestError> {
  return github
    .enableAutoMerge(pr.repo, pr.number, method, expectedHeadSha)
    .mapErr(callError)
    .map((result): FactoryMergeOutcome => {
      if (result.kind === 'enabled') return { kind: 'auto-merge-enabled', method: result.method };
      if (result.kind !== 'merged') return { kind: 'not-mergeable', reason: result.reason };
      return { kind: 'merged', method: result.method, branchDeleted: false };
    });
}
