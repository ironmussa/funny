/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The watcher's look at the comments on its runs' pull requests (openspec
 * factory-pr-comments): for each run whose pull request is open, record what
 * is new and, for a run waiting for a person, move its comments one step on
 * (`roles/factory-pr-comments.ts`). Built here because the role's threads,
 * follow-ups and reopens are the engine's.
 *
 * Runs in flight are read only while the factory has comments turned on: the
 * comments they record hold their merge. A parked run's comments already
 * recorded are still handled after the setting is turned off.
 */

import { errorMessage } from '@funny/shared/errors';
import { ok, err } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import { sendPush } from '../../web-push.js';
import { prNumberOf, type FactoryPullRequestRef, type FactoryPullRequests } from '../host/index.js';
import { createRoleRunner } from '../role-runner/index.js';
import { createPrCommentWatch, type PrCommentDeps } from '../roles/index.js';
import {
  createPrCommentsRepository,
  IN_FLIGHT_STATES,
  type FactoryRunView,
  type PrCommentsRepository,
} from '../runs/index.js';
import type { WatchedFactory } from '../settings/index.js';
import { threadCompletedAt } from './factory-flow-runs-support.js';
import { prCommentRoleThreads, storedThreadStatus } from './factory-role-threads.js';
import { sendFactoryFollowUp } from './factory-thread-requests.js';
import { stageAgentOf, type FactoryWatcherContext } from './factory-watcher-state.js';

const IN_FLIGHT = new Set<string>(IN_FLIGHT_STATES);

/** Whether the sweep looks at `run` this tick. */
function watched(run: FactoryRunView, readsNew: boolean): boolean {
  if (!run.prUrl || run.issueNumber === null) return false;
  if (run.state === 'waiting_human') return true;
  return readsNew && IN_FLIGHT.has(run.state);
}

/** Where a comment triage's worktree starts: the run's base branch, from the remote. */
async function worktreeBaseOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: 'local' | 'worktree' | 'sandbox',
  run: FactoryRunView,
) {
  if (mode !== 'worktree') return {};
  const configured = run.baseBranch || factory.baseBranch;
  if (configured) return { baseBranch: configured, baseFromRemote: true };
  const branch = await w.deps.github.defaultBranch({
    repo,
    ownerId: factory.userId,
    projectId: factory.projectId,
  });
  return branch.isOk()
    ? { baseBranch: branch.value, baseFromRemote: true }
    : { error: `the repository's default branch could not be read (${branch.error.message})` };
}

/** Whether the run has recorded comments the factory is still handling. */
async function hasCommentsInHand(comments: PrCommentsRepository, runId: string): Promise<boolean> {
  const all = await comments.ofRun(runId);
  return (
    all.isOk() &&
    all.value.some((record) => ['pending', 'triaging', 'addressing'].includes(record.state))
  );
}

/** Where one factory's sweep runs this tick. */
interface SweepScope {
  w: FactoryWatcherContext;
  factory: WatchedFactory;
  repo: string;
  mode: 'local' | 'worktree' | 'sandbox';
  comments: PrCommentsRepository;
}

/** A pull request of the factory's repository, read as the enabler. */
const refOf = (scope: SweepScope, number: number): FactoryPullRequestRef => ({
  repo: scope.repo,
  number,
  userId: scope.factory.userId,
  projectId: scope.factory.projectId,
});

/** The GitHub calls of the comment watch, on the factory's pull requests. */
function watchGithub(
  scope: SweepScope,
  number: number,
  github: NonNullable<FactoryPullRequests['comments']>,
): PrCommentDeps['github'] {
  const port = scope.w.deps.github.pullRequests;
  const ref = (prNumber: number) => refOf(scope, prNumber);
  return {
    list: async (prNumber) => (await github.list(ref(prNumber))).mapErr((e) => e.message),
    canWrite: async (login) => (await github.canWrite(ref(number), login)).mapErr((e) => e.message),
    replyInline: async (prNumber, commentId, body) =>
      (await github.replyInline(ref(prNumber), commentId, body)).mapErr((e) => e.message),
    comment: async (prNumber, body) =>
      (await github.comment(ref(prNumber), body)).mapErr((e) => e.message),
    head: async (prNumber) => {
      const head = await port.pullHead(ref(prNumber));
      return head.isOk() ? ok(head.value.sha) : err(head.error.message);
    },
    cancelAutoMerge: async (prNumber) => {
      if (!port.cancelMerge) return ok('off');
      return (await port.cancelMerge(ref(prNumber)))
        .map((outcome) => (outcome === 'merged' ? 'merged' : 'off'))
        .mapErr((e) => e.message);
    },
  };
}

/** The comment watch's ports for `run`: its threads, follow-ups and reopen are the engine's. */
function watchDeps(
  scope: SweepScope,
  run: FactoryRunView,
  number: number,
  github: NonNullable<FactoryPullRequests['comments']>,
): PrCommentDeps {
  const { w, factory } = scope;
  const d = w.deps;
  return {
    comments: scope.comments,
    roles: createRoleRunner(prCommentRoleThreads(d, factory), { runId: run.id }),
    agent: () => stageAgentOf(d, factory, 'comments'),
    github: watchGithub(scope, number, github),
    implementer: {
      send: (threadId, content) =>
        d.followUp
          ? d.followUp(factory.userId, threadId, content)
          : sendFactoryFollowUp(d.ports, factory.userId, threadId, content),
      turn: async (threadId) => ({
        status: await storedThreadStatus(threadId),
        completedAt: await threadCompletedAt(threadId),
      }),
    },
    reopen: async (parked) => {
      // As a take-over: the implementer's turn is the work, its steps after it run again.
      const reopened = await w.runs.reopen(parked, parked.threadIds);
      return reopened.isOk() && reopened.value !== 'not-reopenable';
    },
    notify: d.notify ?? sendPush,
    worktreeBase: () => worktreeBaseOf(w, factory, scope.repo, scope.mode, run),
    mode: scope.mode,
  };
}

/** The run's pull request number when the sweep looks at it this tick, else null. */
async function sweptNumber(scope: SweepScope, run: FactoryRunView): Promise<number | null> {
  const readsNew = scope.factory.prCommentsSince !== null;
  if (!watched(run, readsNew)) return null;
  const number = prNumberOf(run.prUrl);
  if (number === null) return null;
  // Turned off: only a run with comments still being handled is worth a GitHub read.
  if (!readsNew && !(await hasCommentsInHand(scope.comments, run.id))) return null;
  return number;
}

/** Record and handle the comments on one run's pull request. */
async function sweepRun(
  scope: SweepScope,
  run: FactoryRunView,
  github: NonNullable<FactoryPullRequests['comments']>,
): Promise<void> {
  const number = await sweptNumber(scope, run);
  if (number === null) return;
  const state = await scope.w.deps.github.pullRequests.prState(refOf(scope, number));
  if (state.isErr()) return;
  const watch = createPrCommentWatch(
    watchDeps(scope, run, number, github),
    scope.factory,
    scope.repo,
  );
  try {
    if (state.value === 'open') await watch.watch(run, number);
    else await watch.drop(run);
  } catch (cause) {
    log.error('Issue factory failed while handling pull request comments', {
      namespace: 'factory',
      factoryId: scope.factory.id,
      runId: run.id,
      error: String(cause),
    });
  }
}

/**
 * The sweep of one factory's tick: its runs as listed now. Best effort: the
 * comments never keep the rest of the tick (resume, admission) from running.
 */
export async function sweepPrCommentsOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: 'local' | 'worktree' | 'sandbox',
): Promise<void> {
  // A watched run is open (in flight, or parked for a person): read only those.
  const all = await w.runs.listOpen(factory.id);
  if (all.isErr()) return;
  const github = w.deps.github.pullRequests.comments;
  if (!github) return;
  const scope: SweepScope = { w, factory, repo, mode, comments: createPrCommentsRepository() };
  const sweep = async () => {
    for (const run of all.value) {
      if (w.stopped) return;
      await sweepRun(scope, run, github);
    }
  };
  await sweep().catch((cause: unknown) => {
    log.error('Issue factory failed while sweeping pull request comments', {
      namespace: 'factory',
      factoryId: factory.id,
      error: errorMessage(cause),
    });
  });
}
