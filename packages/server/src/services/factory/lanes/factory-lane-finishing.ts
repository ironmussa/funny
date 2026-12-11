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
 * The picks are made on `factory/finish-build/<lane>`, never on the published
 * branch: cutting the published branch again at the finish branch's head
 * would leave its open pull request without commits, and GitHub closes such
 * a pull request (#2183 was closed by a rebuild, and #2410 opened in its
 * place). Once the build branch carries every commit, the published branch
 * is moved to it in one push, so its open pull request stays open and shows
 * the new commits.
 *
 * Mechanical first: each commit is picked on GitHub (`cherryPick`), with the
 * `(cherry picked from commit …)` line `git cherry-pick -x` writes. A pick
 * that conflicts goes to an agent (`resolving`): a thread on the enabler's
 * runtime, on the build branch, picks the remaining commits with
 * `git cherry-pick -x` and settles the conflicts. Once the build branch
 * carries every commit of the lane (read from those lines), it is published
 * and the pull request opens (or the open one is updated). Three turns, or
 * three hours, then a person (`needs_human`), who settles it on the build
 * branch (with `-x`) and asks for "Finish lane" again: a branch that carries
 * every commit is used as it is.
 *
 * The state lives on the lane row and moves only along
 * `LANE_FINISH_TRANSITIONS`, with a compare-and-set.
 */
import { log } from '../../../lib/logger.js';
import type { ServerActivities } from '../../activities/server-activities.js';
import type {
  FactoryLaneBranches,
  FactoryLaneReportReads,
  FactoryRepoReader,
  LaneOwnCommit,
} from '../github/index.js';
import { stepEachActiveLane } from './factory-lane-each.js';
import { gatherFinishReport, renderFinishBody } from './factory-lane-finish-report.js';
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

/** A thread's end. A runner interruption is not one: the runner resumes it, within the agent's time limit. */
const ENDED_THREAD: ReadonlySet<string> = new Set(['completed', 'failed', 'stopped']);

/** The factory's branch the lane's finish pull request comes from. */
export const laneFinishBranch = (lane: Pick<FactoryLaneView, 'name'>): string =>
  `factory/finish/${lane.name}`;

/**
 * The factory's branch the lane's commits are picked onto (by the factory,
 * its agent or a person) before `laneFinishBranch` is moved to it.
 */
export const laneFinishBuildBranch = (lane: Pick<FactoryLaneView, 'name'>): string =>
  `factory/finish-build/${lane.name}`;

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
  /** What the finish's description is written from; absent: it names the issues only. */
  reports?: FactoryLaneReportReads;
  /** The agent that settles picks that conflict; absent: a person does. */
  agent?: LaneSyncDeps['agent'];
  activities?: Pick<ServerActivities, 'recordServerActivity'>;
  now?: () => number;
}

export interface LaneFinishTarget {
  reader: FactoryRepoReader;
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

/** The finish pull request's body (`factory-lane-finish-report.ts`). */
async function finishBody(
  reports: FactoryLaneReportReads | undefined,
  lane: FactoryLaneView,
  into: string,
  head: string,
  carried: CarriedCommits | null,
): Promise<string> {
  const note = carried ? carriedNote(lane, into, carried) : [];
  return renderFinishBody(
    await gatherFinishReport(reports, lane, into, head, note, carried !== null),
  );
}

/** What building the finish branch came to. */
export type FinishBuild =
  /** `rebuilt`: the published branch was moved to new picks (its pull request's description is stale). */
  | { kind: 'ready'; branch: string; carried: CarriedCommits; rebuilt: boolean }
  /** A pick conflicts: `remaining` are that commit and the ones after it. */
  | { kind: 'conflict'; commit: LaneOwnCommit; remaining: LaneOwnCommit[] }
  | { kind: 'error'; message: string };

/** Whether `branch` exists and carries the pick of every commit in `own`. */
async function carriesAll(
  branches: FactoryLaneBranches,
  into: string,
  branch: string,
  own: readonly LaneOwnCommit[],
): Promise<boolean> {
  const head = await branches.branchHead(branch);
  if (head.isErr() || !head.value) return false;
  const picked = await branches.pickedCommits(into, branch);
  return picked.isOk() && own.every((commit) => picked.value.has(commit.sha));
}

/**
 * Move the published finish branch to the build branch's head, in one push
 * (an open pull request from it stays open), then drop the build branch.
 * Resolves the published branch, or why it could not be moved.
 */
async function publishFinishBranch(
  branches: FactoryLaneBranches,
  lane: Pick<FactoryLaneView, 'name'>,
): Promise<{ branch: string } | { error: string }> {
  const build = laneFinishBuildBranch(lane);
  const published = laneFinishBranch(lane);
  const head = await branches.branchHead(build);
  if (head.isErr() || !head.value) {
    return { error: `The branch ${build} could not be read on GitHub.` };
  }
  const moved = await branches.resetBranch(published, head.value);
  if (moved.isErr()) {
    return { error: `The branch ${published} could not be updated: ${moved.error.message}` };
  }
  await branches.deleteBranch(build);
  return { branch: published };
}

/**
 * Put the lane's own commits on `factory/finish/<lane>`, cut from `into`. A
 * published branch that already carries every one of them is used as it is;
 * so is a build branch that does (an agent's or a person's work), once
 * published. Otherwise the build branch is cut again and picked commit by
 * commit, up to the first that conflicts, and published when every pick
 * applied.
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
  const build = laneFinishBuildBranch(lane);
  const published = laneFinishBranch(lane);
  const carried = (byAgent: boolean, rebuilt: boolean): FinishBuild => ({
    kind: 'ready',
    branch: published,
    carried: { from, branch: published, count: own.value.length, byAgent },
    rebuilt,
  });
  const publish = async (byAgent: boolean): Promise<FinishBuild> => {
    const done = await publishFinishBranch(branches, lane);
    return 'error' in done ? { kind: 'error', message: done.error } : carried(byAgent, true);
  };
  if (await carriesAll(branches, into, published, own.value)) return carried(true, false);
  if (await carriesAll(branches, into, build, own.value)) return publish(true);
  const onto = await branches.branchHead(into);
  if (onto.isErr() || !onto.value) {
    return { kind: 'error', message: `The branch ${into} could not be read on GitHub.` };
  }
  const reset = await branches.resetBranch(build, onto.value);
  if (reset.isErr()) {
    return {
      kind: 'error',
      message: `The branch ${build} could not be prepared: ${reset.error.message}`,
    };
  }
  for (const [index, commit] of own.value.entries()) {
    const pick = await branches.cherryPick(build, commit.sha);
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
  return publish(false);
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
 * lane (`opened`). When `rebuilt` moved the branch of the lane's open pull
 * request, GitHub answers that one: its description is written again for
 * the new commits. Resolves its number, or why it could not.
 */
export async function openFinishPullRequest(
  deps: Pick<LaneFinishDeps, 'lanes' | 'branches' | 'activities' | 'reports'>,
  target: LaneFinishTarget,
  lane: FactoryLaneView,
  head: string,
  into: string,
  carried: CarriedCommits | null,
  origin: 'user' | 'system',
  rebuilt = false,
): Promise<{ prNumber: number } | { error: string }> {
  const body = await finishBody(deps.reports, lane, into, head, carried);
  const opened = await deps.branches.openPullRequest({
    head,
    base: into,
    title: `Finish ${lane.name}: merge ${lane.branch} into ${into}`,
    body,
  });
  if (opened.isErr()) {
    return {
      error: `The pull request could not be opened: ${opened.error.detail ?? opened.error.message}`,
    };
  }
  if (rebuilt && opened.value === lane.finishPrNumber && deps.reports) {
    const rewritten = await deps.reports.setPullRequestBody(opened.value, body);
    if (rewritten.isErr()) {
      log.warn('Issue factory could not rewrite a rebuilt finish pull request description', {
        namespace: 'factory',
        lane: lane.name,
        prNumber: opened.value,
        error: rewritten.error.message,
      });
    }
  }
  await deps.lanes.moveFinish(lane.id, LANE_FINISH_TRANSITIONS.opened, {
    finishPrNumber: opened.value,
    finishBuiltAt: new Date().toISOString(),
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
  const scratch = laneFinishBuildBranch(lane);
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
    const picked = await deps.branches.pickedCommits(into, laneFinishBuildBranch(lane));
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
        `The agent did not carry every commit onto ${laneFinishBuildBranch(lane)} in ${LANE_FINISH_MAX_ATTEMPTS} attempts.`,
      );
      return;
    }
    const prompt = finishPrompt(lane, from, into, remaining);
    const scratch = laneFinishBuildBranch(lane);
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
      // The worktree starts from the remote build branch, which already holds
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

  /**
   * Every commit is on the build branch: publish it, then open the pull
   * request from the published branch (or update the open one).
   */
  async function openFromBranch(lane: FactoryLaneView, from: string, into: string, count: number) {
    const published = await publishFinishBranch(deps.branches, lane);
    if ('error' in published) {
      await failed(lane, published.error);
      return;
    }
    const scratch = published.branch;
    const opened = await openFinishPullRequest(
      deps,
      target,
      lane,
      scratch,
      into,
      { from, branch: scratch, count, byAgent: true },
      'system',
      true,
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
    tick: (factoryId: string): Promise<void> =>
      stepEachActiveLane(
        deps.lanes,
        factoryId,
        (lane) => lane.finishState === 'resolving',
        step,
        'Issue factory lane finish step failed',
      ),
  };
}
