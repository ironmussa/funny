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
import { prNumberOf, type FactoryPullRequestRef } from '../github/index.js';
import { createRoleRunner } from '../role-runner/index.js';
import { createPrCommentWatch } from '../roles/index.js';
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
import type { FactoryWatcherContext } from './factory-watcher-state.js';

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

/**
 * Record and handle the comments on the pull requests of `factory`'s runs.
 * `runs` are the factory's runs as listed this tick.
 */
export async function sweepPrComments(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: 'local' | 'worktree' | 'sandbox',
  runs: readonly FactoryRunView[],
  comments: PrCommentsRepository = createPrCommentsRepository(),
): Promise<void> {
  if (w.stopped) return;
  const port = w.deps.github.pullRequests;
  const github = port.comments;
  if (!github) return;
  const readsNew = factory.prCommentsSince !== null;
  const d = w.deps;
  const ref = (number: number): FactoryPullRequestRef => ({
    repo,
    number,
    userId: factory.userId,
    projectId: factory.projectId,
  });
  for (const run of runs) {
    if (w.stopped) return;
    if (!watched(run, readsNew)) continue;
    const number = prNumberOf(run.prUrl);
    if (number === null) continue;
    // Turned off: only a run with comments still being handled is worth a GitHub read.
    if (!readsNew && !(await hasCommentsInHand(comments, run.id))) continue;
    const state = await port.prState(ref(number));
    if (state.isErr()) continue;
    const watch = createPrCommentWatch(
      {
        comments,
        roles: createRoleRunner(prCommentRoleThreads(d, factory), { runId: run.id }),
        github: {
          list: async (prNumber) => (await github.list(ref(prNumber))).mapErr((e) => e.message),
          canWrite: async (login) =>
            (await github.canWrite(ref(number), login)).mapErr((e) => e.message),
          replyInline: async (prNumber, commentId, body) =>
            (await github.replyInline(ref(prNumber), commentId, body)).mapErr((e) => e.message),
          comment: async (prNumber, body) =>
            (await github.comment(ref(prNumber), body)).mapErr((e) => e.message),
          head: async (prNumber) => {
            const head = await port.pullHead(ref(prNumber));
            return head.isOk() ? ok(head.value.sha) : err(head.error.message);
          },
        },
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
        worktreeBase: () => worktreeBaseOf(w, factory, repo, mode, run),
        mode,
      },
      factory,
      repo,
    );
    try {
      if (state.value === 'open') await watch.watch(run, number);
      else await watch.drop(run);
    } catch (cause) {
      log.error('Issue factory failed while handling pull request comments', {
        namespace: 'factory',
        factoryId: factory.id,
        runId: run.id,
        error: String(cause),
      });
    }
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
  const all = await w.runs.list(factory.id);
  if (all.isErr()) return;
  await sweepPrComments(w, factory, repo, mode, all.value).catch((cause: unknown) => {
    log.error('Issue factory failed while sweeping pull request comments', {
      namespace: 'factory',
      factoryId: factory.id,
      error: errorMessage(cause),
    });
  });
}
