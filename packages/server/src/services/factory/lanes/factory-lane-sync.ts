import { CI_BLOCKED_CAUSE_TEXT } from '@funny/shared/ci-blocked-cause';

import { log } from '../../../lib/logger.js';
import type { ServerActivities } from '../../activities/server-activities.js';
import {
  RERUN_INTERVAL_MS,
  type FactoryLaneBranches,
  type FactoryRepoReader,
  type FactoryPullRequestRef,
  type FactoryPullRequests,
} from '../host/index.js';
/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * Keeping a lane's branch close to the branch the factory merges into
 * (openspec factory-lanes, D4), so the lane's final pull request holds only
 * the feature. A sync is not a flow run: it has no issue, and a run's review
 * and risk gates would judge the whole base as its change. Its state lives on
 * the lane row and moves only along `LANE_SYNC_TRANSITIONS`, with a
 * compare-and-set, so two server instances start one sync and a restart
 * resumes from the row.
 *
 * One step per watcher tick:
 *
 * - `idle`: when the base has a head the lane does not contain, and the last
 *   sync started more than an hour ago, start one (`merging`).
 * - `merging`: put the scratch branch `factory/sync/<lane>` at the lane's head
 *   and merge the base's head into it on GitHub (a merge commit, on the scratch
 *   branch, never on the lane). Clean: open the pull request into the lane
 *   (`checking`). Conflict: the agent (`resolving`).
 * - `resolving`: one thread on the enabler's runtime, on the scratch branch,
 *   merges the base and settles what the server could not. When its turn
 *   ends with the scratch branch containing the base, back to `checking`;
 *   otherwise it is asked again, three turns in all.
 * - `checking`: failing checks go to the agent too. Checks a GitHub limit kept
 *   from running (Actions budget, artifact storage, billing) are no one's to
 *   fix: the sync stays here, says so on the lane, and re-runs them every
 *   `RERUN_INTERVAL_MS` until they have a verdict again (a day at most, then a
 *   person). A pull request closed without merging is replaced by a new one
 *   from the scratch branch. When the pull request's
 *   checks are green, merge it with a merge commit (never squash: the lane must
 *   contain the base's commits, or every later sync conflicts again), holding
 *   the lane's merge group so it takes turns with the lane's runs. Back to
 *   `idle`. An agent-settled sync merges without the factory's reviewer: what
 *   it wrote is in the lane's final pull request, which a person reviews.
 * - `needs_human`: no agent, its attempts used up, checks that cannot run, or a
 *   refusal. It leaves by a
 *   member's retry, or by itself once the lane contains the base (a person
 *   merged it by hand).
 */
import type { CiState, FailingCheck } from '../host/index.js';
import type { FactoryLanesRepository, FactoryLaneView } from './factory-lanes.js';

export type LaneSyncState = 'idle' | 'merging' | 'resolving' | 'checking' | 'needs_human';

/** Every move of a lane's sync state: the states it leaves and the one it enters. */
export const LANE_SYNC_TRANSITIONS = {
  /** The base moved: bring it in. */
  start: { from: ['idle'], to: 'merging' },
  /** The merge on the scratch branch was clean, and its pull request is open. */
  clean: { from: ['merging'], to: 'checking' },
  /** The scratch branch already had the base: nothing to bring in. */
  nothing: { from: ['merging'], to: 'idle' },
  /** The pull request merged into the lane. */
  merged: { from: ['checking'], to: 'idle' },
  /** The merge conflicts: an agent settles it on the scratch branch. */
  conflict: { from: ['merging'], to: 'resolving' },
  /** The pull request's checks fail: the agent looks at them. */
  red: { from: ['checking'], to: 'resolving' },
  /** The sync's pull request was closed without merging: another one is open for it. */
  reopened: { from: ['checking'], to: 'checking' },
  /** A GitHub limit keeps the checks from running: wait here, and say so on the lane. */
  limited: { from: ['checking'], to: 'checking' },
  /** The agent's turn ended without the work done: it is asked again. */
  again: { from: ['resolving'], to: 'resolving' },
  /** The agent pushed a merge of the base: back to the checks. */
  resolved: { from: ['resolving'], to: 'checking' },
  /** A refusal, or the agent's attempts used up: a person looks. */
  fail: { from: ['merging', 'resolving', 'checking'], to: 'needs_human' },
  /** A member asks to try again. */
  retry: { from: ['needs_human'], to: 'merging' },
  /** The lane contains the base after all (a person merged it by hand). */
  settle: { from: ['needs_human'], to: 'idle' },
} as const satisfies Record<string, { from: readonly LaneSyncState[]; to: LaneSyncState }>;

export type LaneSyncEvent = keyof typeof LANE_SYNC_TRANSITIONS;

/** The state `event` leads to from `from`, or null when it does not apply there. */
export function nextLaneSyncState(from: LaneSyncState, event: LaneSyncEvent): LaneSyncState | null {
  const move = LANE_SYNC_TRANSITIONS[event];
  return move.from.some((state) => state === from) ? move.to : null;
}

/** A new sync of a lane starts at most this often, unless a member asks. */
export const LANE_SYNC_MIN_INTERVAL_MS = 60 * 60 * 1000;

/** How long a sync's pull request may show no check at all before a person is told. */
export const LANE_SYNC_NO_CHECKS_MS = 15 * 60 * 1000;

/** How long a sync waits for a GitHub limit to be lifted before a person is told. */
export const LANE_SYNC_LIMIT_WAIT_MS = 24 * 60 * 60 * 1000;

/** When each lane's blocked checks were last re-run, by lane id. */
const lastLimitReruns = new Map<string, number>();

/** How many turns the agent gets on one sync before a person is asked. */
const LANE_SYNC_MAX_ATTEMPTS = 3;

/** How long one sync may stay with its agent before a person is asked. */
const LANE_SYNC_AGENT_LIMIT_MS = 3 * 60 * 60 * 1000;

/** A thread's end. A runner interruption is not one: the runner resumes it, within the agent's time limit. */
const ENDED_THREAD: ReadonlySet<string> = new Set(['completed', 'failed', 'stopped']);

/** How long the sync holds the lane's merge group for its one merge call. */
const MERGE_TURN_MS = 2 * 60 * 1000;

/** What every message to the sync agent ends with. */
const RULES = [
  'Rules:',
  '- Keep it a merge: a merge commit of the base, never a rebase, a squash or a force push.',
  "- Run the project's checks before you push, and fix what the merge broke.",
  '- Push this branch to origin when you are done. Do not open a pull request, and do not push to any other branch.',
].join('\n');

/** The factory's own scratch branch of a lane's sync. */
const laneSyncBranch = (lane: Pick<FactoryLaneView, 'name'>): string => `factory/sync/${lane.name}`;

/** The concurrency group the lane's runs merge under (`MERGE_LANE_GROUP` of `factory-flow.ts`). */
const laneMergeGroup = (repo: string, branch: string): string => `merge:${repo}:${branch}`;

export interface LaneSyncDeps {
  lanes: Pick<FactoryLanesRepository, 'list' | 'moveSync'>;
  /** The branch operations, as the factory's enabler. */
  branches: FactoryLaneBranches;
  pullRequests: Pick<
    FactoryPullRequests,
    'ciState' | 'pullHead' | 'merge' | 'rerunBlockedChecks' | 'prState'
  >;
  /** When each lane's blocked checks were last re-run (ms), by lane id. Default: this process's. */
  limitReruns?: Map<string, number>;
  /**
   * The branch the lane syncs with: its own base (D13), else the branch the
   * factory merges into (never a run's base: the reader carries none).
   */
  baseBranch: (lane: FactoryLaneView) => Promise<string | null>;
  /** The lane's merge group, taken for the one merge call. */
  mergeTurn: {
    holders(group: string): Promise<string[]>;
    take(group: string, holder: string, untilMs: number): Promise<void>;
    release(group: string, holder: string): Promise<void>;
  };
  /**
   * The agent that settles a sync the server cannot: a thread on the enabler's
   * runtime, on the scratch branch. Absent: a conflict or failing checks wait
   * for a person.
   */
  agent?: {
    start(input: {
      title: string;
      prompt: string;
      /** The scratch branch the thread works on and pushes. */
      branch: string;
      /** The lane's branch, which the scratch branch was cut from. */
      baseBranch: string;
    }): Promise<{ threadId: string } | { error: string }>;
    /** Send the thread another message; whether it was taken. */
    followUp(threadId: string, content: string, branch: string): Promise<boolean>;
    /** The thread's status and when its last turn ended, or null when it is gone. */
    turn(threadId: string): Promise<{ status: string; completedAt: string | null } | null>;
  };
  /** Records each sync state transition (track-funny-actions). */
  activities?: Pick<ServerActivities, 'recordServerActivity'>;
  now?: () => number;
}

export interface LaneSyncTarget {
  factoryId: string;
  reader: FactoryRepoReader;
}

/** What the agent part of a sync needs from the sync it belongs to. */
interface LaneSyncAgentContext {
  deps: LaneSyncDeps;
  now: () => number;
  move(
    lane: FactoryLaneView,
    event: LaneSyncEvent,
    changes?: Parameters<FactoryLanesRepository['moveSync']>[2],
  ): Promise<boolean>;
  failed(lane: FactoryLaneView, why: string): Promise<boolean>;
  contains(branch: string, sha: string): Promise<boolean | null>;
}

/**
 * The part of a lane sync its agent takes: handing it a conflict or failing
 * checks, judging its turn, and opening the sync's pull request.
 */
function createLaneSyncAgent({ deps, now, move, failed, contains }: LaneSyncAgentContext) {
  /** The sync's pull request into the lane (the open one, if it has one already); null: it failed. */
  async function openSyncPullRequest(lane: FactoryLaneView, from: string): Promise<number | null> {
    const opened = await deps.branches.openPullRequest({
      head: laneSyncBranch(lane),
      base: lane.branch,
      title: `Sync ${lane.branch} with ${from}`,
      body: [
        `The issue factory brings \`${from}\` into the lane \`${lane.branch}\` so the lane stays close to it.`,
        '',
        'It is merged with a merge commit once its checks pass. Do not squash it: the lane must contain the commits it brings in.',
      ].join('\n'),
    });
    if (opened.isOk()) return opened.value;
    await failed(lane, `The sync pull request could not be opened: ${opened.error.message}`);
    return null;
  }

  /**
   * Hand the sync to its agent: a new thread on the scratch branch the first
   * time, a follow-up on the same thread afterwards. With no agent, or its
   * attempts used up, a person is asked instead, with `problem` as the reason.
   */
  async function askAgent(
    lane: FactoryLaneView,
    event: 'conflict' | 'red' | 'again',
    what: { from: string; problem: string; ask: string },
  ): Promise<void> {
    const agent = deps.agent;
    if (!agent) {
      await failed(
        lane,
        `${what.problem} Settle it by hand on ${lane.branch}; the lane goes on by itself afterwards.`,
      );
      return;
    }
    const attempts = lane.syncAttempts + 1;
    if (attempts > LANE_SYNC_MAX_ATTEMPTS) {
      await failed(
        lane,
        `${what.problem} The agent did not settle it in ${LANE_SYNC_MAX_ATTEMPTS} attempts.`,
      );
      return;
    }
    const scratch = laneSyncBranch(lane);
    if (lane.syncThreadId) {
      // The turn that just ended: the follow-up's turn ends at another time.
      const turn = await agent.turn(lane.syncThreadId);
      if (!(await agent.followUp(lane.syncThreadId, what.ask, scratch))) {
        await failed(lane, `${what.problem} The agent's thread could not be continued.`);
        return;
      }
      await move(lane, event, {
        syncAttempts: attempts,
        syncTurnAt: turn?.completedAt ?? null,
        syncError: null,
      });
      return;
    }
    const started = await agent.start({
      title: `[Factory sync] ${lane.branch}`.slice(0, 200),
      prompt: what.ask,
      branch: scratch,
      baseBranch: lane.branch,
    });
    if ('error' in started) {
      await failed(lane, `${what.problem} The agent could not start: ${started.error}`);
      return;
    }
    await move(lane, event, {
      syncThreadId: started.threadId,
      syncAttempts: attempts,
      syncTurnAt: null,
      syncError: null,
    });
  }

  async function checkAgentTimeout(lane: FactoryLaneView): Promise<void> {
    const started = lane.syncStartedAt ? Date.parse(lane.syncStartedAt) : now();
    if (now() - started > LANE_SYNC_AGENT_LIMIT_MS) {
      await failed(lane, 'The sync agent did not finish in time.');
    }
  }

  async function resolveEndedTurn(
    lane: FactoryLaneView,
    sha: string,
    turnStatus: string,
  ): Promise<void> {
    const from = (await deps.baseBranch(lane)) ?? 'the base branch';
    const scratch = laneSyncBranch(lane);
    const pushed = await contains(scratch, sha);
    if (pushed === null) return;
    if (pushed) {
      const number = lane.syncPrNumber ?? (await openSyncPullRequest(lane, from));
      if (number !== null) await move(lane, 'resolved', { syncPrNumber: number });
      return;
    }
    await askAgent(lane, 'again', {
      from,
      problem: `The agent's turn ended (${turnStatus}) and ${scratch} does not contain ${from} yet.`,
      ask: [
        `The branch \`${scratch}\` on origin still does not contain \`origin/${from}\` (commit ${sha}): the merge was not pushed.`,
        RULES,
      ].join('\n\n'),
    });
  }

  /**
   * The agent's turn: nothing while it works; once it ended, back to the
   * checks when the scratch branch contains the base, else another attempt.
   * A turn is judged once (`syncTurnAt`): the follow-up's turn ends later.
   */
  async function whenResolving(lane: FactoryLaneView): Promise<void> {
    const sha = lane.syncBaseSha;
    if (!deps.agent || !lane.syncThreadId || !sha) {
      await failed(lane, 'The sync lost its agent. Retry it.');
      return;
    }
    const turn = await deps.agent.turn(lane.syncThreadId);
    if (!turn) {
      await failed(lane, "The sync agent's thread is gone. Retry the sync.");
      return;
    }
    const judged = turn.completedAt !== null && turn.completedAt === lane.syncTurnAt;
    if (!ENDED_THREAD.has(turn.status) || judged) {
      await checkAgentTimeout(lane);
      return;
    }
    await resolveEndedTurn(lane, sha, turn.status);
  }

  return { openSyncPullRequest, askAgent, whenResolving };
}

type LaneSyncAgent = ReturnType<typeof createLaneSyncAgent>;

/** What a `factory.lane_sync` activity records. */
export type LaneSyncActivityInput = {
  lane: string;
  branch: string;
  event: string;
  to: LaneSyncState;
  prNumber?: number;
};

/** The `factory.lane_sync` activity's input; `prNumber` only when the sync has a pull request. */
export function syncActivityInput(
  lane: Pick<FactoryLaneView, 'name' | 'branch'>,
  event: string,
  to: LaneSyncState,
  prNumber: number | undefined,
): LaneSyncActivityInput {
  const input: LaneSyncActivityInput = { lane: lane.name, branch: lane.branch, event, to };
  if (prNumber !== undefined) input.prNumber = prNumber;
  return input;
}

/** Move a lane's sync with `event` (compare-and-set); log and record the move when it won. */
async function moveLaneSync(
  deps: Pick<LaneSyncDeps, 'lanes' | 'activities'>,
  target: LaneSyncTarget,
  lane: FactoryLaneView,
  event: LaneSyncEvent,
  changes: Parameters<FactoryLanesRepository['moveSync']>[2] = {},
): Promise<boolean> {
  const moved = await deps.lanes.moveSync(lane.id, LANE_SYNC_TRANSITIONS[event], changes);
  const won = moved.isOk() && moved.value;
  if (won) {
    const to = LANE_SYNC_TRANSITIONS[event].to;
    log.info('Issue factory lane sync moved', {
      namespace: 'factory',
      factoryId: target.factoryId,
      lane: lane.name,
      event,
      to,
      error: changes.syncError ?? undefined,
    });
    const prNumber = changes.syncPrNumber ?? lane.syncPrNumber ?? undefined;
    await deps.activities?.recordServerActivity(
      {
        kind: 'factory.lane_sync',
        userId: target.reader.ownerId,
        projectId: target.reader.projectId,
        title: `Lane ${lane.name} sync: ${event} -> ${to}`,
        input: syncActivityInput(lane, event, to, prNumber),
        origin: 'system',
      },
      changes.syncError
        ? { ok: false, error: changes.syncError, effects: [] }
        : { ok: true, effects: [] },
    );
  }
  return won;
}

/**
 * The part of a lane sync that waits for a GitHub limit: naming the limit on
 * the lane and re-running the checks it kept from running.
 */
function createLaneSyncLimit(
  { deps, now, move, failed }: Pick<LaneSyncAgentContext, 'deps' | 'now' | 'move' | 'failed'>,
  target: LaneSyncTarget,
) {
  const limitReruns = deps.limitReruns ?? lastLimitReruns;

  /** Re-run the checks a GitHub limit blocked, at most every `RERUN_INTERVAL_MS`. */
  async function rerunLimited(
    lane: FactoryLaneView,
    pr: FactoryPullRequestRef,
    checks: FailingCheck[],
  ): Promise<void> {
    const rerunChecks = deps.pullRequests.rerunBlockedChecks;
    const last = limitReruns.get(lane.id) ?? null;
    if (!rerunChecks || (last !== null && now() - last < RERUN_INTERVAL_MS)) return;
    // Marked before the call: a refusal is not asked again on every tick.
    limitReruns.set(lane.id, now());
    const rerun = await rerunChecks(pr, checks);
    // Nothing was asked of the host: saying "re-ran" would be false.
    if (rerun.isOk() && rerun.value === 0) return;
    await deps.activities?.recordServerActivity(
      {
        kind: 'factory.ci_rerun',
        userId: target.reader.ownerId,
        projectId: target.reader.projectId,
        title: `Re-ran the checks a GitHub limit blocked on #${pr.number}`,
        input: { prNumber: pr.number, checks: checks.map((check) => check.name).slice(0, 20) },
        origin: 'system',
      },
      rerun.isOk() ? { ok: true, effects: [] } : { ok: false, error: rerun.error.message },
    );
    if (rerun.isErr()) {
      log.warn('Issue factory could not re-run the checks a GitHub limit blocked on a lane sync', {
        namespace: 'factory',
        factoryId: target.factoryId,
        lane: lane.name,
        pullRequest: pr.number,
        error: rerun.error.message,
      });
    }
  }

  /**
   * Checks only a GitHub limit keeps from running: the sync waits in
   * `checking` with the limit named on the lane, and re-runs them. A day
   * after the sync started, a person is told.
   */
  async function whenLimited(
    lane: FactoryLaneView,
    pr: FactoryPullRequestRef,
    checks: FailingCheck[],
  ): Promise<void> {
    const causes = [
      ...new Set(
        checks.flatMap((check) => (check.cause ? [CI_BLOCKED_CAUSE_TEXT[check.cause]] : [])),
      ),
    ];
    const names = checks.map((check) => check.name).join(', ');
    const what = `${causes.join(', ')}: the checks of the sync pull request #${pr.number} cannot run (${names}).`;
    const started = lane.syncStartedAt ? Date.parse(lane.syncStartedAt) : now();
    if (now() - started > LANE_SYNC_LIMIT_WAIT_MS) {
      limitReruns.delete(lane.id);
      await failed(lane, `${what} The limit was not lifted in a day. Retry the sync once it is.`);
      return;
    }
    const waiting = `${what} The factory re-runs them until the limit is lifted.`;
    if (lane.syncError !== waiting) await move(lane, 'limited', { syncError: waiting });
    await rerunLimited(lane, pr, checks);
  }

  return { whenLimited, forget: (lane: FactoryLaneView) => limitReruns.delete(lane.id) };
}

/**
 * The part of a lane sync that waits for its pull request's checks: handing
 * failing ones to the agent, replacing a closed pull request, and merging the
 * pull request into the lane once they are green.
 */
function createLaneSyncChecks(
  { deps, now, move, failed }: Pick<LaneSyncAgentContext, 'deps' | 'now' | 'move' | 'failed'>,
  target: LaneSyncTarget,
  { openSyncPullRequest, askAgent }: Pick<LaneSyncAgent, 'openSyncPullRequest' | 'askAgent'>,
  limit: ReturnType<typeof createLaneSyncLimit>,
) {
  const { repo } = target.reader;
  const whenLimited = limit.whenLimited;

  const pullRequestOf = (lane: FactoryLaneView, number: number): FactoryPullRequestRef => ({
    repo,
    number,
    branch: laneSyncBranch(lane),
    userId: target.reader.ownerId,
    projectId: target.reader.projectId,
  });

  /** Why checks that are not green stop the sync, or null while it should keep waiting. */
  function checksProblem(lane: FactoryLaneView, ci: CiState): string | null {
    if (ci.kind === 'failing' || ci.kind === 'blocked') {
      const names = ci.checks.map((check) => check.name).join(', ');
      return `The checks of the sync pull request #${lane.syncPrNumber} fail (${names}).`;
    }
    if (ci.kind !== 'none') return null;
    const started = lane.syncStartedAt ? Date.parse(lane.syncStartedAt) : now();
    return now() - started > LANE_SYNC_NO_CHECKS_MS
      ? `No check ran for the sync pull request #${lane.syncPrNumber}: the repository's workflows may not run for pull requests into ${lane.branch}.`
      : null;
  }

  /**
   * A sync pull request that was closed without merging has no checks to wait
   * for: GitHub closes it when a retry puts the scratch branch back at the
   * lane's head, a moment before the merge commit lands. Open another one from
   * the scratch branch and wait for its checks. Answers whether it handled the
   * tick.
   */
  async function replaceClosedPullRequest(
    lane: FactoryLaneView,
    pr: FactoryPullRequestRef,
  ): Promise<boolean> {
    const state = await deps.pullRequests.prState(pr);
    if (state.isErr() || state.value !== 'closed') return false;
    const from = (await deps.baseBranch(lane)) ?? 'the base branch';
    const number = await openSyncPullRequest(lane, from);
    if (number === null) return true;
    await move(lane, 'reopened', {
      syncPrNumber: number,
      syncStartedAt: new Date(now()).toISOString(),
      syncError: null,
    });
    return true;
  }

  /** Failing checks are code: the agent's, like a conflict. */
  async function whenFailing(
    lane: FactoryLaneView,
    pr: FactoryPullRequestRef,
    ci: CiState,
    checks: FailingCheck[],
  ): Promise<void> {
    const from = (await deps.baseBranch(lane)) ?? 'the base branch';
    const failing = checks
      .map((check) => `- ${check.name}${check.excerpt ? `\n${check.excerpt}` : ''}`)
      .join('\n');
    await askAgent(lane, 'red', {
      from,
      problem: checksProblem(lane, ci) ?? 'The checks of the sync pull request fail.',
      ask: [
        `After merging \`origin/${from}\` into \`${laneSyncBranch(lane)}\`, these checks of its pull request #${pr.number} fail:`,
        failing,
        'Fix what the merge broke on this branch.',
        RULES,
      ].join('\n\n'),
    });
  }

  /** Checks with no verdict yet: keep waiting, or tell a person why the sync stops. */
  async function whenWaiting(lane: FactoryLaneView, ci: CiState): Promise<void> {
    // The checks ran again after a limit: its note no longer describes the lane.
    if (ci.kind === 'pending' && lane.syncError) {
      await move(lane, 'limited', { syncError: null });
    }
    const problem = checksProblem(lane, ci);
    if (problem) await failed(lane, problem);
  }

  /** What checks that are not green ask for. Answers whether they are green. */
  async function whenNotGreen(
    lane: FactoryLaneView,
    pr: FactoryPullRequestRef,
    ci: CiState,
  ): Promise<boolean> {
    if (ci.kind === 'none' && (await replaceClosedPullRequest(lane, pr))) return false;
    if (ci.kind === 'failing') {
      await whenFailing(lane, pr, ci, ci.checks);
      return false;
    }
    if (ci.kind === 'blocked' && ci.checks.every((check) => check.cause)) {
      await whenLimited(lane, pr, ci.checks);
      return false;
    }
    if (ci.kind === 'green') return true;
    await whenWaiting(lane, ci);
    return false;
  }

  /** Whether anyone but `holder` holds the merge group. */
  const heldByAnother = async (group: string, holder: string): Promise<boolean> =>
    (await deps.mergeTurn.holders(group)).some((other) => other !== holder);

  /** Merge the sync's pull request at `sha` with a merge commit, and record what GitHub answered. */
  async function mergeIntoLane(
    lane: FactoryLaneView,
    pr: FactoryPullRequestRef,
    sha: string,
  ): Promise<void> {
    const outcome = await deps.pullRequests.merge(pr, { sha, method: 'merge', deleteBranch: true });
    if (outcome.isErr()) return;
    if (outcome.value.kind === 'merged') {
      await move(lane, 'merged', {
        lastSyncedBaseSha: lane.syncBaseSha,
        syncBaseSha: null,
        syncPrNumber: null,
        syncError: null,
      });
      limit.forget(lane);
      await deps.branches.deleteBranch(laneSyncBranch(lane));
    } else if (outcome.value.kind === 'not-mergeable') {
      await failed(
        lane,
        `GitHub refused to merge the sync pull request #${pr.number} with a merge commit: ${outcome.value.reason}. The repository must allow merge commits.`,
      );
    }
  }

  async function whenChecking(lane: FactoryLaneView): Promise<void> {
    if (lane.syncPrNumber === null) {
      await failed(lane, 'The sync has no pull request. Retry it.');
      return;
    }
    const pr = pullRequestOf(lane, lane.syncPrNumber);
    const ci = await deps.pullRequests.ciState(pr);
    if (ci.isErr()) return;
    if (!(await whenNotGreen(lane, pr, ci.value))) return;
    const head = await deps.pullRequests.pullHead(pr);
    if (head.isErr()) return;

    // One merge into the lane at a time: the lane's runs merge under this group.
    const group = laneMergeGroup(repo, lane.branch);
    const holder = `lane-sync:${lane.id}`;
    if (await heldByAnother(group, holder)) return;
    await deps.mergeTurn.take(group, holder, now() + MERGE_TURN_MS);
    try {
      // A run was granted the group at the same moment: it goes first.
      if (await heldByAnother(group, holder)) return;
      await mergeIntoLane(lane, pr, head.value.sha);
    } finally {
      await deps.mergeTurn.release(group, holder);
    }
  }

  return { whenChecking };
}

/** The head of the branch the lane syncs with, with its name; null when unreadable now. */
async function readBaseHead(
  deps: Pick<LaneSyncDeps, 'baseBranch' | 'branches'>,
  lane: FactoryLaneView,
): Promise<{ branch: string; sha: string } | null> {
  const base = await deps.baseBranch(lane);
  if (!base) return null;
  const sha = await deps.branches.branchHead(base);
  return sha.isOk() && sha.value ? { branch: base, sha: sha.value } : null;
}

/** The lane contains its base's head: remember it (and when), so it is not asked again. */
async function markUpToDate(
  deps: Pick<LaneSyncDeps, 'lanes'>,
  lane: FactoryLaneView,
  sha: string,
): Promise<boolean> {
  const moved = await deps.lanes.moveSync(
    lane.id,
    { from: ['idle'], to: 'idle' },
    { lastSyncedBaseSha: sha },
  );
  return moved.isOk() && moved.value;
}

/** Start a sync that brings the base's head `sha` into the lane (`idle -> merging`). */
function startLaneSync(
  deps: Pick<LaneSyncDeps, 'lanes' | 'activities'>,
  target: LaneSyncTarget,
  lane: FactoryLaneView,
  sha: string,
  now: () => number,
): Promise<boolean> {
  return moveLaneSync(deps, target, lane, 'start', {
    syncBaseSha: sha,
    syncStartedAt: new Date(now()).toISOString(),
    syncAttempts: 0,
    syncError: null,
    syncPrNumber: null,
    syncThreadId: null,
    syncTurnAt: null,
  });
}

/** What looking at a lane at once needs: no pull request, merge turn or agent. */
export type LaneSyncCheckDeps = Pick<
  LaneSyncDeps,
  'lanes' | 'branches' | 'baseBranch' | 'activities' | 'now'
>;

/** What a member's "Sync with base" found when it looked at the lane at once. */
export type LaneSyncCheck =
  /** The lane already contains its base's head; its last sync is now. */
  | { outcome: 'up-to-date'; base: string }
  /** The base has commits the lane lacks: the sync started (`merging`). */
  | { outcome: 'started'; base: string }
  /** The base has commits the lane lacks, and the factory is paused: nothing starts. */
  | { outcome: 'behind'; base: string }
  /** Another server or the watcher moved the lane first: its sync is under way. */
  | { outcome: 'in-flight' }
  /** GitHub could not be read now: the watcher's next tick looks again. */
  | { outcome: 'unreadable' };

/**
 * A member's "Sync with base" on an idle lane: look at the base now instead of
 * waiting for the watcher's tick, so the member sees what it found. Unlike the
 * watcher it looks even when the base's head is the one last seen, and it does
 * not wait for the hour between syncs. The merge itself is the watcher's next
 * step (`merging`), which the caller wakes it for. A paused factory's watcher
 * takes no sync step, so with `mayStart` false a behind lane is only reported.
 */
export async function checkLaneNow(
  deps: LaneSyncCheckDeps,
  target: LaneSyncTarget,
  lane: FactoryLaneView,
  { mayStart }: { mayStart: boolean },
): Promise<LaneSyncCheck> {
  if (lane.state !== 'active' || lane.syncState !== 'idle') return { outcome: 'in-flight' };
  const base = await readBaseHead(deps, lane);
  if (!base) return { outcome: 'unreadable' };
  const read = await deps.branches.branchContains(lane.branch, base.sha);
  if (read.isErr()) return { outcome: 'unreadable' };
  if (read.value) {
    return (await markUpToDate(deps, lane, base.sha))
      ? { outcome: 'up-to-date', base: base.branch }
      : { outcome: 'in-flight' };
  }
  if (!mayStart) return { outcome: 'behind', base: base.branch };
  return (await startLaneSync(deps, target, lane, base.sha, deps.now ?? Date.now))
    ? { outcome: 'started', base: base.branch }
    : { outcome: 'in-flight' };
}

export function createLaneSync(deps: LaneSyncDeps, target: LaneSyncTarget) {
  const now = deps.now ?? Date.now;

  const move = (
    lane: FactoryLaneView,
    event: LaneSyncEvent,
    changes: Parameters<FactoryLanesRepository['moveSync']>[2] = {},
  ) => moveLaneSync(deps, target, lane, event, changes);

  const failed = (lane: FactoryLaneView, why: string) => move(lane, 'fail', { syncError: why });

  const baseHead = (lane: FactoryLaneView) => readBaseHead(deps, lane);

  async function contains(branch: string, sha: string): Promise<boolean | null> {
    const read = await deps.branches.branchContains(branch, sha);
    return read.isOk() ? read.value : null;
  }

  const { openSyncPullRequest, askAgent, whenResolving } = createLaneSyncAgent({
    deps,
    now,
    move,
    failed,
    contains,
  });

  const limit = createLaneSyncLimit({ deps, now, move, failed }, target);
  const { whenChecking } = createLaneSyncChecks(
    { deps, now, move, failed },
    target,
    { openSyncPullRequest, askAgent },
    limit,
  );

  async function whenIdle(lane: FactoryLaneView): Promise<void> {
    const base = await baseHead(lane);
    if (!base || base.sha === lane.lastSyncedBaseSha) return;
    const has = await contains(lane.branch, base.sha);
    if (has === null) return;
    if (has) {
      await markUpToDate(deps, lane, base.sha);
      return;
    }
    const last = lane.syncStartedAt ? Date.parse(lane.syncStartedAt) : null;
    if (last !== null && now() - last < LANE_SYNC_MIN_INTERVAL_MS) return;
    const started = await startLaneSync(deps, target, lane, base.sha, now);
    if (started) await whenMerging({ ...lane, syncBaseSha: base.sha }, base.branch);
  }

  async function whenMerging(lane: FactoryLaneView, baseName?: string): Promise<void> {
    const sha = lane.syncBaseSha;
    if (!sha) {
      await failed(lane, 'The sync lost the commit it was bringing in. Retry it.');
      return;
    }
    const head = await deps.branches.branchHead(lane.branch);
    if (head.isErr()) return;
    if (!head.value) {
      await failed(lane, `The branch ${lane.branch} does not exist on GitHub any more.`);
      return;
    }
    const scratch = laneSyncBranch(lane);
    const reset = await deps.branches.resetBranch(scratch, head.value);
    if (reset.isErr()) {
      await failed(lane, `The branch ${scratch} could not be prepared: ${reset.error.message}`);
      return;
    }
    const from = baseName ?? 'the base branch';
    const merged = await deps.branches.mergeInto(scratch, sha, `Merge ${from} into ${lane.branch}`);
    if (merged.isErr()) {
      await failed(
        lane,
        `GitHub could not merge ${from} into ${lane.branch}: ${merged.error.message}`,
      );
      return;
    }
    if (merged.value === 'conflict') {
      await askAgent(lane, 'conflict', {
        from,
        problem: `Merging ${from} into ${lane.branch} conflicts.`,
        ask: [
          `Merge \`origin/${from}\` (commit ${sha}) into this branch, \`${scratch}\`. It conflicts: settle each conflict so that both sides' changes still do what they were meant to.`,
          RULES,
        ].join('\n\n'),
      });
      return;
    }
    if (merged.value === 'nothing') {
      await move(lane, 'nothing', { lastSyncedBaseSha: sha, syncBaseSha: null });
      return;
    }
    const number = await openSyncPullRequest(lane, from);
    if (number !== null) await move(lane, 'clean', { syncPrNumber: number });
  }

  async function whenNeedsHuman(lane: FactoryLaneView): Promise<void> {
    const base = await baseHead(lane);
    if (!base) return;
    if (await contains(lane.branch, base.sha)) {
      await move(lane, 'settle', {
        lastSyncedBaseSha: base.sha,
        syncBaseSha: null,
        syncPrNumber: null,
        syncError: null,
      });
    }
  }

  async function step(lane: FactoryLaneView): Promise<void> {
    switch (lane.syncState) {
      case 'idle':
        return whenIdle(lane);
      case 'merging':
        return whenMerging(lane);
      case 'resolving':
        return whenResolving(lane);
      case 'checking':
        return whenChecking(lane);
      case 'needs_human':
        return whenNeedsHuman(lane);
      default:
        return undefined;
    }
  }

  return {
    /** Advance the sync of each active lane of the factory by one step. */
    async tick(): Promise<void> {
      const lanes = await deps.lanes.list(target.factoryId);
      if (lanes.isErr()) return;
      for (const lane of lanes.value) {
        if (lane.state !== 'active') continue;
        await step(lane).catch((cause: unknown) => {
          log.warn('Issue factory lane sync step failed', {
            namespace: 'factory',
            factoryId: target.factoryId,
            lane: lane.name,
            error: cause instanceof Error ? cause.message : String(cause),
          });
        });
      }
    },
  };
}
