/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The watcher's look at its lanes' finish pull requests (openspec
 * factory-delivery, D4 to D6): for each active lane whose finish pull request
 * is open, read its review decision and its comments, and move them on
 * (`roles/factory-lane-pr-comments.ts`): a requested change becomes a
 * follow-up issue the factory works in the lane, and the finish pull request
 * is rebuilt, as "Finish lane" does, once those runs merged. Built here
 * because the role's threads, the queue and the finish use case are the
 * engine's.
 *
 * Best effort: nothing here keeps the rest of the tick from running.
 */

import { errorMessage } from '@funny/shared/errors';
import { err, ok } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import { serverActivities } from '../../activities/server-activities.js';
import { sendPush } from '../../web-push.js';
import type { FactoryPullRequestRef, FactoryPullRequests } from '../github/index.js';
import type { FactoryLaneView, FactoryLanesRepository } from '../lanes/index.js';
import { createRoleRunner } from '../role-runner/index.js';
import {
  createLaneCommentWatch,
  type LaneCommentDeps,
  type LaneFollowUpActivity,
} from '../roles/index.js';
import { createPrCommentsRepository, type PrCommentsRepository } from '../runs/index.js';
import { createLaneFinish, openRunsOfLane, type WatchedFactory } from '../settings/index.js';
import { prCommentRoleThreads } from './factory-role-threads.js';
import { stageAgentOf, type FactoryWatcherContext } from './factory-watcher-state.js';

interface LaneSweepScope {
  w: FactoryWatcherContext;
  factory: WatchedFactory;
  repo: string;
  mode: 'local' | 'worktree' | 'sandbox';
  lanes: FactoryLanesRepository;
  comments: PrCommentsRepository;
}

const refOf = (scope: LaneSweepScope, number: number): FactoryPullRequestRef => ({
  repo: scope.repo,
  number,
  userId: scope.factory.userId,
  projectId: scope.factory.projectId,
});

/** The branch the lane's finish pull request merges into, as "Finish lane" picks it. */
function intoOf(scope: LaneSweepScope, lane: FactoryLaneView): string {
  const { factory } = scope;
  return (
    lane.finishInto ??
    lane.finishBranch ??
    (factory.laneFinishBranch || null) ??
    lane.baseBranch ??
    (factory.baseBranch || null) ??
    'the base branch'
  );
}

/** The ports of the lane's comment watch. */
function laneDeps(
  scope: LaneSweepScope,
  lane: FactoryLaneView,
  prNumber: number,
  github: NonNullable<FactoryPullRequests['comments']>,
): LaneCommentDeps {
  const { w, factory, repo } = scope;
  const d = w.deps;
  const reader = { repo, ownerId: factory.userId, projectId: factory.projectId };
  const ref = (n: number) => refOf(scope, n);
  const activities = d.activities ?? serverActivities;
  return {
    comments: scope.comments,
    roles: createRoleRunner(prCommentRoleThreads(d, factory)),
    agent: () => stageAgentOf(d, factory, 'comments'),
    github: {
      list: async (n) => (await github.list(ref(n))).mapErr((e) => e.message),
      canWrite: async (login) =>
        (await github.canWrite(ref(prNumber), login)).mapErr((e) => e.message),
      replyInline: async (n, commentId, body) =>
        (await github.replyInline(ref(n), commentId, body)).mapErr((e) => e.message),
      comment: async (n, body) => (await github.comment(ref(n), body)).mapErr((e) => e.message),
      createIssue: async (issue) => {
        if (!d.github.createIssue) return err('this deployment cannot open issues');
        const created = await d.github.createIssue(reader, issue);
        return created.isOk() ? ok(created.value.number) : err(created.error.message);
      },
      issueClosed: async (issueNumber) => {
        const issue = await d.github.getIssue(reader, issueNumber);
        return issue.isOk() ? ok(issue.value.state === 'closed') : err(issue.error.message);
      },
    },
    setFinishReview: async (review) => {
      await scope.lanes.setFinishReview(lane.id, review);
    },
    enqueue: async (issueNumber, title) => {
      const queued = await w.runs.enqueue({
        factoryId: factory.id,
        issueNumbers: [issueNumber],
        issueTitles: new Map([[issueNumber, title]]),
        flowName: factory.flowName,
      });
      if (queued.isErr()) {
        log.warn('Issue factory could not queue a lane follow-up issue', {
          namespace: 'factory',
          lane: lane.name,
          issueNumber,
          error: queued.error.message,
        });
      }
    },
    laneRuns: async () => {
      const runs = await w.runs.list(factory.id);
      return runs.isOk()
        ? runs.value
            .filter((run) => run.lane === lane.name)
            .map((run) => ({ issueNumber: run.issueNumber, state: run.state }))
        : [];
    },
    openRuns: async () => (await openRunsOfLane(lane)).unwrapOr(['unknown']),
    rebuild: async () => {
      const finished = await createLaneFinish({
        github: d.github,
        lanes: scope.lanes,
        activities,
      }).finish(factory.userId, factory.projectId, lane.name);
      return finished.isOk() ? { ok: true } : { ok: false, error: finished.error.message };
    },
    record: async (title, input: LaneFollowUpActivity, error) => {
      await activities.recordServerActivity(
        {
          kind: 'factory.lane_review_follow_up',
          userId: factory.userId,
          projectId: factory.projectId,
          title,
          input: { lane: lane.name, prNumber, ...input },
          origin: 'system',
        },
        error ? { ok: false, error } : { ok: true, effects: [] },
      );
    },
    notify: d.notify ?? sendPush,
    mode: scope.mode,
  };
}

/** One lane: watch its open finish pull request, or drop its comments once it is not open. */
async function sweepLane(
  scope: LaneSweepScope,
  lane: FactoryLaneView,
  github: NonNullable<FactoryPullRequests['comments']>,
): Promise<void> {
  const prNumber = lane.finishPrNumber;
  if (lane.state !== 'active' || prNumber === null) return;
  const state = await scope.w.deps.github.pullRequests.prState(refOf(scope, prNumber));
  if (state.isErr()) return;
  const watch = createLaneCommentWatch(
    laneDeps(scope, lane, prNumber, github),
    scope.factory,
    scope.repo,
  );
  if (state.value !== 'open') {
    await watch.drop(lane);
    return;
  }
  await watch.watch(
    {
      id: lane.id,
      factoryId: lane.factoryId,
      name: lane.name,
      branch: lane.branch,
      into: intoOf(scope, lane),
      label: `${scope.factory.laneLabelPrefix}${lane.name}`,
      finishReview: lane.finishReview,
    },
    prNumber,
  );
}

/** The lane sweep of one factory's tick. */
export async function sweepLaneCommentsOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: 'local' | 'worktree' | 'sandbox',
  lanes: FactoryLanesRepository,
): Promise<void> {
  const github = w.deps.github.pullRequests.comments;
  if (!github) return;
  const all = await lanes.list(factory.id);
  if (all.isErr()) return;
  const scope: LaneSweepScope = {
    w,
    factory,
    repo,
    mode,
    lanes,
    comments: createPrCommentsRepository(),
  };
  for (const lane of all.value) {
    if (w.stopped) return;
    await sweepLane(scope, lane, github).catch((cause: unknown) => {
      log.error('Issue factory failed while handling a finish pull request', {
        namespace: 'factory',
        factoryId: factory.id,
        lane: lane.name,
        error: errorMessage(cause),
      });
    });
  }
}
