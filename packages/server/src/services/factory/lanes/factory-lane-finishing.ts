/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * Building a lane's finish pull request (openspec factory-lanes, D8). When the
 * branch the lane finishes into contains the branch it started from, the pull
 * request comes from the lane itself. When it does not (a lane cut from
 * `main` that finishes into a `qa` that lacks `main`), a pull request from the
 * lane would carry every commit of the base that `qa` lacks. The lane's own
 * commits (not its merges of the base) are then picked onto
 * `factory/finish/<lane>`, cut from the finish branch, and the pull request
 * comes from there.
 *
 * Mechanical first: each commit is picked on GitHub (`cherryPick`), with the
 * `(cherry picked from commit …)` line `git cherry-pick -x` writes. A pick
 * that conflicts goes to an agent (`resolving`): a thread on the enabler's
 * runtime, on the finish branch, picks the remaining commits with
 * `git cherry-pick -x` and settles the conflicts. Once the branch carries
 * every commit of the lane (read from those lines), the pull request opens.
 * Three turns, or three hours, then a person (`needs_human`), who settles it
 * on the same branch (with `-x`) and asks for "Finish lane" again: a branch
 * that carries every commit is used as it is.
 *
 * The state lives on the lane row and moves only along
 * `LANE_FINISH_TRANSITIONS`, with a compare-and-set.
 */
import { and, asc, eq } from 'drizzle-orm';

import { db } from '../../../db/index.js';
import { factoryRuns } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import type { ServerActivities } from '../../activities/server-activities.js';
import type { FactoryLaneBranches, FactoryRepoReader, LaneOwnCommit } from '../github/index.js';
import type { LaneSyncDeps } from './factory-lane-sync.js';
import type { FactoryLanesRepository, FactoryLaneView } from './factory-lanes.js';

type LaneFinishState = 'idle' | 'resolving' | 'needs_human';

/** The legal moves of a lane's finish; each is written with a compare-and-set. */
const LANE_FINISH_TRANSITIONS = {
  /** A pick conflicts: the agent settles it (a member's retry after a person too). */
  conflict: { from: ['idle', 'needs_human'], to: 'resolving' },
  /** The agent started, or was asked again. */
  again: { from: ['resolving'], to: 'resolving' },
  /** The finish pull request opened. */
  opened: { from: ['idle', 'needs_human', 'resolving'], to: 'idle' },
  /** The agent did not settle it: a person does. */
  fail: { from: ['resolving'], to: 'needs_human' },
} as const satisfies Record<string, { from: readonly LaneFinishState[]; to: LaneFinishState }>;

type LaneFinishEvent = keyof typeof LANE_FINISH_TRANSITIONS;

/** How many turns the agent gets before a person is asked. */
const LANE_FINISH_MAX_ATTEMPTS = 3;

/** How long the finish may stay with its agent before a person is asked. */
const LANE_FINISH_AGENT_LIMIT_MS = 3 * 60 * 60 * 1000;

const ENDED_THREAD: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'stopped',
  'interrupted',
]);

/** The factory's branch a lane's commits are picked onto. */
export const laneFinishBranch = (lane: Pick<FactoryLaneView, 'name'>): string =>
  `factory/finish/${lane.name}`;

/** What the finish pull request carries when "Finish into" lacks the lane's base. */
export interface CarriedCommits {
  /** The lane's base, which the finish branch does not contain. */
  from: string;
  /** The factory's branch the lane's commits were picked onto. */
  branch: string;
  count: number;
  /** Whether the agent settled picks that conflicted. */
  byAgent: boolean;
}

export interface LaneFinishDeps {
  lanes: Pick<FactoryLanesRepository, 'list' | 'moveFinish'>;
  branches: FactoryLaneBranches;
  /** The agent that settles picks that conflict; absent: a person does. */
  agent?: LaneSyncDeps['agent'];
  activities?: Pick<ServerActivities, 'recordServerActivity'>;
  now?: () => number;
}

export interface LaneFinishTarget {
  reader: FactoryRepoReader;
}

/** The issues the lane's runs merged, oldest first, as lines of a pull request body. */
async function mergedIssueLines(lane: FactoryLaneView): Promise<string[]> {
  const rows = await db
    .select({ issueNumber: factoryRuns.issueNumber, issueTitle: factoryRuns.issueTitle })
    .from(factoryRuns)
    .where(
      and(
        eq(factoryRuns.factoryId, lane.factoryId),
        eq(factoryRuns.lane, lane.name),
        eq(factoryRuns.state, 'merged'),
      ),
    )
    .orderBy(asc(factoryRuns.completedAt));
  const seen = new Set<number>();
  return rows.flatMap((row) => {
    if (row.issueNumber <= 0 || seen.has(row.issueNumber)) return [];
    seen.add(row.issueNumber);
    return [`- #${row.issueNumber}${row.issueTitle ? ` ${row.issueTitle}` : ''}`];
  });
}

const carriedNote = (lane: FactoryLaneView, into: string, carried: CarriedCommits): string[] => [
  `\`${into}\` does not contain \`${carried.from}\`, the branch the lane started from and synced with, so a pull request from \`${lane.branch}\` would carry every commit of \`${carried.from}\` that \`${into}\` lacks. This one carries only the lane's own ${carried.count} commit(s), picked onto \`${into}\` in \`${carried.branch}\`, without the lane's merges of \`${carried.from}\`.`,
  '',
  ...(carried.byAgent
    ? [
        "**Some picks conflicted and the factory's agent settled them**: review the commits it changed with care (they rely on code of `" +
          carried.from +
          '` that `' +
          into +
          '` lacks).',
        '',
      ]
    : []),
];

/** The finish pull request's body. */
async function finishBody(
  lane: FactoryLaneView,
  into: string,
  carried: CarriedCommits | null,
): Promise<string> {
  const issues = await mergedIssueLines(lane);
  return [
    `The issue factory developed this feature on the lane \`${lane.branch}\`. This pull request merges it into \`${into}\`.`,
    '',
    ...(carried ? carriedNote(lane, into, carried) : []),
    '**A person must review and merge it.** The factory does not merge it, and it was not reviewed as a whole: each task was reviewed on its own, and a sync an agent settled was not reviewed at all.',
    '',
    issues.length > 0 ? 'Issues merged into the lane:' : 'No issue was merged into the lane yet.',
    ...issues,
  ].join('\n');
}

/** What building the finish branch came to. */
export type FinishBuild =
  | { kind: 'ready'; branch: string; carried: CarriedCommits }
  /** A pick conflicts: `remaining` are that commit and the ones after it. */
  | { kind: 'conflict'; commit: LaneOwnCommit; remaining: LaneOwnCommit[] }
  | { kind: 'error'; message: string };

/**
 * Put the lane's own commits on `factory/finish/<lane>`, cut from `into`. A
 * branch that already carries every one of them (an agent's or a person's
 * work) is used as it is; otherwise it is cut again and picked commit by
 * commit, up to the first that conflicts.
 */
export async function buildFinishBranch(
  branches: FactoryLaneBranches,
  lane: FactoryLaneView,
  from: string,
  into: string,
): Promise<FinishBuild> {
  const own = await branches.ownCommits(from, lane.branch);
  if (own.isErr()) {
    return {
      kind: 'error',
      message: `The lane's own commits could not be listed: ${own.error.message}`,
    };
  }
  if (own.value.length === 0) {
    return { kind: 'error', message: `The lane ${lane.name} has no commits of its own to finish.` };
  }
  const scratch = laneFinishBranch(lane);
  const carried = (byAgent: boolean): FinishBuild => ({
    kind: 'ready',
    branch: scratch,
    carried: { from, branch: scratch, count: own.value.length, byAgent },
  });
  const existing = await branches.branchHead(scratch);
  if (existing.isOk() && existing.value) {
    const picked = await branches.pickedCommits(into, scratch);
    if (picked.isOk() && own.value.every((commit) => picked.value.has(commit.sha))) {
      return carried(true);
    }
  }
  const onto = await branches.branchHead(into);
  if (onto.isErr() || !onto.value) {
    return { kind: 'error', message: `The branch ${into} could not be read on GitHub.` };
  }
  const reset = await branches.resetBranch(scratch, onto.value);
  if (reset.isErr()) {
    return {
      kind: 'error',
      message: `The branch ${scratch} could not be prepared: ${reset.error.message}`,
    };
  }
  for (const [index, commit] of own.value.entries()) {
    const pick = await branches.cherryPick(scratch, commit.sha);
    if (pick.isErr()) {
      return {
        kind: 'error',
        message: `Commit ${commit.sha.slice(0, 9)} could not be picked onto ${into}: ${pick.error.message}`,
      };
    }
    if (pick.value === 'conflict') {
      return { kind: 'conflict', commit, remaining: own.value.slice(index) };
    }
  }
  return carried(false);
}

type FinishStage = 'opened' | 'resolving' | 'needs_human';

/** What a `factory.finish_lane` activity of a finish records. */
interface FinishActivityInput {
  lane: string;
  branch: string;
  stage: FinishStage;
  base?: string;
  prNumber?: number;
}

const FINISH_TITLES: Record<FinishStage, (lane: string, prNumber?: number) => string> = {
  opened: (lane, prNumber) => `Opened finish pull request #${prNumber} for lane ${lane}`,
  resolving: (lane) => `Lane ${lane} finish: a pick conflicts, the agent settles it`,
  needs_human: (lane) => `Lane ${lane} finish needs a person`,
};

/** Record one step of a lane's finish (track-funny-actions). */
async function recordFinish(
  deps: Pick<LaneFinishDeps, 'activities'>,
  target: LaneFinishTarget,
  lane: FactoryLaneView,
  stage: FinishStage,
  extra: { base?: string; prNumber?: number; error?: string; origin?: 'user' | 'system' },
): Promise<void> {
  const input: FinishActivityInput = { lane: lane.name, branch: lane.branch, stage };
  if (extra.base) input.base = extra.base;
  if (extra.prNumber !== undefined) input.prNumber = extra.prNumber;
  await deps.activities?.recordServerActivity(
    {
      kind: 'factory.finish_lane',
      userId: target.reader.ownerId,
      projectId: target.reader.projectId,
      title: FINISH_TITLES[stage](lane.name, extra.prNumber),
      input,
      origin: extra.origin ?? 'system',
    },
    extra.error ? { ok: false, error: extra.error, effects: [] } : { ok: true, effects: [] },
  );
}

/**
 * Open the finish pull request from `head` into `into` and record it on the
 * lane (`opened`). Resolves its number, or why it could not.
 */
export async function openFinishPullRequest(
  deps: Pick<LaneFinishDeps, 'lanes' | 'branches' | 'activities'>,
  target: LaneFinishTarget,
  lane: FactoryLaneView,
  head: string,
  into: string,
  carried: CarriedCommits | null,
  origin: 'user' | 'system',
): Promise<{ prNumber: number } | { error: string }> {
  const opened = await deps.branches.openPullRequest({
    head,
    base: into,
    title: `Finish ${lane.name}: merge ${lane.branch} into ${into}`,
    body: await finishBody(lane, into, carried),
  });
  if (opened.isErr()) {
    return {
      error: `The pull request could not be opened: ${opened.error.detail ?? opened.error.message}`,
    };
  }
  await deps.lanes.moveFinish(lane.id, LANE_FINISH_TRANSITIONS.opened, {
    finishPrNumber: opened.value,
    finishThreadId: null,
    finishTurnAt: null,
    finishAttempts: 0,
    finishError: null,
  });
  await recordFinish(deps, target, lane, 'opened', { base: into, prNumber: opened.value, origin });
  return { prNumber: opened.value };
}

/**
 * A pick conflicts: hand the finish to the agent (`conflict`), which the
 * watcher starts on its next tick. Resolves whether this call made the move.
 */
export async function handFinishToAgent(
  deps: Pick<LaneFinishDeps, 'lanes' | 'activities'>,
  target: LaneFinishTarget,
  lane: FactoryLaneView,
  from: string,
  into: string,
  now: number,
): Promise<boolean> {
  const moved = await deps.lanes.moveFinish(lane.id, LANE_FINISH_TRANSITIONS.conflict, {
    finishInto: into,
    finishFrom: from,
    finishThreadId: null,
    finishTurnAt: null,
    finishAttempts: 0,
    finishStartedAt: new Date(now).toISOString(),
    finishError: null,
  });
  const won = moved.isOk() && moved.value;
  if (won) await recordFinish(deps, target, lane, 'resolving', { base: into, origin: 'user' });
  return won;
}

/** What the finish's agent is asked. */
function finishPrompt(
  lane: FactoryLaneView,
  from: string,
  into: string,
  remaining: LaneOwnCommit[],
) {
  const scratch = laneFinishBranch(lane);
  return [
    `This branch, \`${scratch}\`, was cut from \`origin/${into}\` to carry the lane \`${lane.branch}\` into \`${into}\`. \`${into}\` does not contain \`${from}\`, the branch the lane started from, so only the lane's own commits are carried, not \`${from}\`.`,
    '',
    `It may already hold some of the lane's commits. Before anything else run \`git fetch origin ${scratch} ${lane.branch}\` and, if \`origin/${scratch}\` has commits this checkout lacks, bring them in with \`git merge --ff-only origin/${scratch}\` (or rebase onto it): never force-push over them. Then pick each of these commits, in this order, with \`git cherry-pick -x <sha>\` (keep the "(cherry picked from commit …)" line: the factory reads it to know the branch carries the commit):`,
    ...remaining.map((commit) => `- ${commit.sha} ${commit.title}`),
    '',
    `A pick may conflict where the commit relies on code of \`${from}\` that \`${into}\` lacks. Settle each conflict so the commit does on \`${into}\` what it was meant to do, and nothing more: do not bring in other commits of \`${from}\`.`,
    '',
    'Rules:',
    "- Run the project's checks for what you changed before you push, and fix what the picks broke.",
    `- Push this branch to origin when you are done. Do not open a pull request, and do not push to any other branch.`,
  ].join('\n');
}

/** Move the lane's finish with `event` (compare-and-set). */
async function move(
  deps: Pick<LaneFinishDeps, 'lanes'>,
  lane: FactoryLaneView,
  event: LaneFinishEvent,
  changes: Parameters<FactoryLanesRepository['moveFinish']>[2] = {},
): Promise<boolean> {
  const moved = await deps.lanes.moveFinish(lane.id, LANE_FINISH_TRANSITIONS[event], changes);
  return moved.isOk() && moved.value;
}

/** The watcher's half: advance each lane whose finish is with the agent by one step. */
export function createLaneFinishing(deps: LaneFinishDeps, target: LaneFinishTarget) {
  const now = deps.now ?? Date.now;

  async function failed(lane: FactoryLaneView, why: string): Promise<void> {
    if (await move(deps, lane, 'fail', { finishError: why })) {
      log.info('Issue factory lane finish needs a person', {
        namespace: 'factory',
        lane: lane.name,
        error: why,
      });
      await recordFinish(deps, target, lane, 'needs_human', { error: why });
    }
  }

  /** The lane's commits the finish branch does not carry yet; null when unreadable now. */
  async function remainingOf(lane: FactoryLaneView, from: string, into: string) {
    const own = await deps.branches.ownCommits(from, lane.branch);
    const picked = await deps.branches.pickedCommits(into, laneFinishBranch(lane));
    if (own.isErr() || picked.isErr()) return null;
    return { own: own.value, remaining: own.value.filter((c) => !picked.value.has(c.sha)) };
  }

  async function ask(
    lane: FactoryLaneView,
    from: string,
    into: string,
    remaining: LaneOwnCommit[],
  ) {
    const agent = deps.agent;
    if (!agent) {
      await failed(lane, `A pick conflicts with ${into} and no agent can settle it here.`);
      return;
    }
    const attempts = lane.finishAttempts + 1;
    if (attempts > LANE_FINISH_MAX_ATTEMPTS) {
      await failed(
        lane,
        `The agent did not carry every commit onto ${laneFinishBranch(lane)} in ${LANE_FINISH_MAX_ATTEMPTS} attempts.`,
      );
      return;
    }
    const prompt = finishPrompt(lane, from, into, remaining);
    const scratch = laneFinishBranch(lane);
    if (lane.finishThreadId) {
      const turn = await agent.turn(lane.finishThreadId);
      if (!(await agent.followUp(lane.finishThreadId, prompt, scratch))) {
        await failed(lane, "The agent's thread could not be continued.");
        return;
      }
      await move(deps, lane, 'again', {
        finishAttempts: attempts,
        finishTurnAt: turn?.completedAt ?? null,
      });
      return;
    }
    const started = await agent.start({
      title: `[Factory finish] ${lane.branch} -> ${into}`.slice(0, 200),
      prompt,
      branch: scratch,
      // The worktree starts from the remote finish branch, which already holds
      // the commits the factory picked: from `into` the agent's copy would
      // lack them, and its push would be refused or would drop them.
      baseBranch: scratch,
    });
    if ('error' in started) {
      await failed(lane, `The agent could not start: ${started.error}`);
      return;
    }
    await move(deps, lane, 'again', {
      finishThreadId: started.threadId,
      finishAttempts: attempts,
      finishTurnAt: null,
    });
  }

  /**
   * Whether the agent's turn is over and can be judged: `wait` while it runs
   * (or the same ended turn was judged already), `gone` without its thread.
   */
  async function turnOver(lane: FactoryLaneView): Promise<'over' | 'wait' | 'gone'> {
    const agent = deps.agent;
    if (!lane.finishThreadId || !agent) return 'over';
    const turn = await agent.turn(lane.finishThreadId);
    if (!turn) return 'gone';
    const judged = turn.completedAt !== null && turn.completedAt === lane.finishTurnAt;
    return ENDED_THREAD.has(turn.status) && !judged ? 'over' : 'wait';
  }

  /** While the agent works: a person is asked once it took longer than the limit. */
  async function checkTimeout(lane: FactoryLaneView): Promise<void> {
    const started = lane.finishStartedAt ? Date.parse(lane.finishStartedAt) : now();
    if (now() - started > LANE_FINISH_AGENT_LIMIT_MS) {
      await failed(lane, 'The finish agent did not finish in time.');
    }
  }

  /** Every commit is on the finish branch: open the pull request from it. */
  async function openFromBranch(lane: FactoryLaneView, from: string, into: string, count: number) {
    const scratch = laneFinishBranch(lane);
    const opened = await openFinishPullRequest(
      deps,
      target,
      lane,
      scratch,
      into,
      { from, branch: scratch, count, byAgent: true },
      'system',
    );
    if ('error' in opened) await failed(lane, opened.error);
  }

  async function step(lane: FactoryLaneView): Promise<void> {
    const from = lane.finishFrom;
    const into = lane.finishInto;
    if (!from || !into) {
      await failed(
        lane,
        'The finish lost the branches it was building. Ask for "Finish lane" again.',
      );
      return;
    }
    const turn = await turnOver(lane);
    if (turn === 'gone') {
      await failed(lane, 'The finish agent\'s thread is gone. Ask for "Finish lane" again.');
      return;
    }
    if (turn === 'wait') {
      await checkTimeout(lane);
      return;
    }
    const state = await remainingOf(lane, from, into);
    if (!state) return;
    if (state.remaining.length > 0) await ask(lane, from, into, state.remaining);
    else await openFromBranch(lane, from, into, state.own.length);
  }

  return {
    /** Advance the finish of each active lane that is with the agent by one step. */
    async tick(factoryId: string): Promise<void> {
      const lanes = await deps.lanes.list(factoryId);
      if (lanes.isErr()) return;
      for (const lane of lanes.value) {
        if (lane.state !== 'active' || lane.finishState !== 'resolving') continue;
        await step(lane).catch((cause: unknown) => {
          log.warn('Issue factory lane finish step failed', {
            namespace: 'factory',
            factoryId,
            lane: lane.name,
            error: cause instanceof Error ? cause.message : String(cause),
          });
        });
      }
    },
  };
}
