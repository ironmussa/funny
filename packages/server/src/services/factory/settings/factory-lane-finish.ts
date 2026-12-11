/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * Finishing a lane (openspec factory-lanes, D8): the factory opens the pull
 * request that merges the lane's branch into the factory's "Finish into"
 * branch (the branch the factory merges into when that is empty), and stops
 * there. A lane still starts from and syncs with "merge into": with "merge
 * into" `master` and "Finish into" `qa`, fixes cut from production land on QA
 * together. A person reviews and merges it: it carries a whole
 * feature, including what an agent wrote to settle a sync. It is not a factory
 * run, so nothing classes its risk, approves it or merges it.
 *
 * When "Finish into" does not contain the branch the lane started from, the
 * pull request carries only the lane's own commits, picked onto
 * `factory/finish/<lane>`; a pick that conflicts goes to the factory's agent
 * (`factory-lane-finishing.ts` in the lanes module).
 *
 * `watchFinishedLanes` is the other half, on the watcher's tick: once that
 * pull request merged, the lane is marked finished, so its label sends later
 * issues to the factory's own branch and it is not synced any more.
 */
import { errAsync, ok, okAsync, ResultAsync } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import type { ServerActivities } from '../../activities/server-activities.js';
import type { FactoryGithubPort, FactoryLaneBranches, FactoryRepoReader } from '../github/index.js';
import {
  buildFinishBranch,
  handFinishToAgent,
  type CarriedCommits,
  laneFinishBranch,
  laneFinishBuildBranch,
  openFinishPullRequest,
  type FactoryLanesRepository,
  type FactoryLaneView,
} from '../lanes/index.js';
import {
  factoryLaneFinishBranchOf,
  openRunsOfLane,
  ownLane,
  requestLaneSync,
  type FactorySettingsError,
} from './factory-settings.js';

export interface FinishLaneDeps {
  github: Pick<
    FactoryGithubPort,
    'resolveRepo' | 'defaultBranch' | 'laneBranches' | 'laneReports' | 'pullRequests'
  >;
  lanes: Pick<
    FactoryLanesRepository,
    'list' | 'setFinishPullRequest' | 'markFinished' | 'moveFinish'
  >;
  /** Records opening the finish pull request and marking the lane finished. */
  activities?: Pick<ServerActivities, 'recordServerActivity'>;
  now?: () => number;
}

export interface FinishedLane {
  lane: string;
  branch: string;
  /** The branch the pull request merges into. */
  base: string;
  prNumber: number | null;
  prUrl: string | null;
  /** A pick conflicted: the factory's agent settles it, then the pull request opens. */
  resolving: boolean;
  /** The commit whose pick conflicted (`<sha> <title>`), when `resolving`. */
  conflict?: string;
}

const invalid = (message: string): FactorySettingsError => ({ kind: 'invalid', message });

/** Why a lane cannot be finished now, or null. */
function refusal(lane: FactoryLaneView): string | null {
  if (lane.state !== 'active') return `The lane ${lane.name} is finished already`;
  if (lane.finishState === 'resolving') {
    return `The factory's agent is building the final pull request of lane ${lane.name}: wait for it, or stop its thread`;
  }
  return null;
}

export function createLaneFinish(deps: FinishLaneDeps) {
  const now = deps.now ?? Date.now;
  return {
    /**
     * Open the lane's final pull request, as the member who asks (`steer`, the
     * member's own factory). Refused while a run of the lane has not ended, or
     * while the agent builds it. Asking again answers the pull request that is
     * open already; after a person settled a finish, it uses their branch.
     */
    finish(
      userId: string,
      projectId: string,
      name: string,
    ): ResultAsync<FinishedLane, FactorySettingsError> {
      return ownLane(userId, projectId, name).andThen((lane) => {
        const refused = refusal(lane);
        if (refused) return errAsync<FinishedLane, FactorySettingsError>(invalid(refused));
        return openRunsOfLane(lane).andThen((open) =>
          open.length > 0
            ? errAsync<FinishedLane, FactorySettingsError>(
                invalid(
                  `The lane ${lane.name} still has runs that have not ended (${open.join(', ')}): stop or finish them first`,
                ),
              )
            : ResultAsync.fromSafePromise(openFinal(userId, projectId, lane)).andThen((result) =>
                'error' in result
                  ? errAsync<FinishedLane, FactorySettingsError>(invalid(result.error))
                  : okAsync<FinishedLane, FactorySettingsError>(result),
              ),
        );
      });
    },
  };

  /**
   * The branch the lane started from when the finish branch does NOT contain
   * it (its own commits must be picked); null when the pull request can come
   * from the lane itself (the usual case, or the same branch).
   */
  async function missingBase(
    reader: FactoryRepoReader,
    branches: FactoryLaneBranches,
    lane: FactoryLaneView,
    into: string,
  ): Promise<{ from: string | null } | { error: string }> {
    const from = lane.baseBranch ?? (await deps.github.defaultBranch(reader)).unwrapOr(null);
    if (!from || from === into) return { from: null };
    const fromHead = await branches.branchHead(from);
    if (fromHead.isErr()) return { error: `GitHub could not be read: ${fromHead.error.message}` };
    if (!fromHead.value) return { from: null };
    const contained = await branches.branchContains(into, fromHead.value);
    if (contained.isErr()) {
      return { error: `GitHub could not be read: ${contained.error.message}` };
    }
    return { from: contained.value ? null : from };
  }

  /** The branch the finish pull request merges into: the lane's, the factory's, else its base. */
  async function finishIntoOf(
    userId: string,
    projectId: string,
    lane: FactoryLaneView,
    reader: FactoryRepoReader,
  ): Promise<{ into: string } | { error: string }> {
    // The lane's own branches first (D13), then the factory's settings: "Finish
    // into", else the branch the lane started from.
    const finishInto =
      lane.finishBranch ?? (await factoryLaneFinishBranchOf(userId, projectId)) ?? lane.baseBranch;
    const base = finishInto ? ok(finishInto) : await deps.github.defaultBranch(reader);
    return base.isErr()
      ? { error: `GitHub could not be read: ${base.error.message}` }
      : { into: base.value };
  }

  /**
   * Where the finish pull request comes from: the lane, or the factory's branch
   * of its picked commits; or, when a pick conflicts, the lane handed to the agent.
   */
  async function finishHeadOf(
    reader: FactoryRepoReader,
    branches: FactoryLaneBranches,
    lane: FactoryLaneView,
    into: string,
  ): Promise<
    | { head: string; carried: CarriedCommits | null; rebuilt: boolean }
    | { handed: FinishedLane }
    | { error: string }
  > {
    const missing = await missingBase(reader, branches, lane, into);
    if ('error' in missing) return missing;
    if (!missing.from) return { head: lane.branch, carried: null, rebuilt: false };
    const built = await buildFinishBranch(branches, lane, missing.from, into);
    if (built.kind === 'error') return { error: built.message };
    if (built.kind === 'ready') {
      return { head: built.branch, carried: built.carried, rebuilt: built.rebuilt };
    }
    // The caller wakes the watcher, which starts the agent.
    await handFinishToAgent(deps, { reader }, lane, missing.from, into, now());
    log.info('Issue factory lane finish handed to its agent', {
      namespace: 'factory',
      factoryId: lane.factoryId,
      lane: lane.name,
      conflict: built.commit.sha,
    });
    return {
      handed: {
        lane: lane.name,
        branch: laneFinishBuildBranch(lane),
        base: into,
        prNumber: null,
        prUrl: null,
        resolving: true,
        conflict: `${built.commit.sha.slice(0, 9)} ${built.commit.title}`,
      },
    };
  }

  async function openFinal(
    userId: string,
    projectId: string,
    lane: FactoryLaneView,
  ): Promise<FinishedLane | { error: string }> {
    const repo = await deps.github.resolveRepo(userId, projectId);
    if (!repo || !deps.github.laneBranches) {
      return { error: "The project's repository could not be reached now. Try again." };
    }
    const reader: FactoryRepoReader = { repo, ownerId: userId, projectId };
    const branches = deps.github.laneBranches(reader);
    const target = await finishIntoOf(userId, projectId, lane, reader);
    if ('error' in target) return target;
    const head = await finishHeadOf(reader, branches, lane, target.into);
    if ('error' in head) return head;
    if ('handed' in head) return head.handed;
    const opened = await openFinishPullRequest(
      {
        lanes: deps.lanes,
        branches,
        reports: deps.github.laneReports?.(reader),
        activities: deps.activities,
      },
      { reader },
      lane,
      head.head,
      target.into,
      head.carried,
      'user',
      head.rebuilt,
    );
    if ('error' in opened) return opened;
    // Bring the base in now, so what a person reviews is the feature alone.
    await requestLaneSync(userId, projectId, lane.name);
    log.info('Issue factory lane finish asked', {
      namespace: 'factory',
      factoryId: lane.factoryId,
      lane: lane.name,
      prNumber: opened.prNumber,
      userId,
    });
    return {
      lane: lane.name,
      branch: head.head,
      base: target.into,
      prNumber: opened.prNumber,
      prUrl: `https://github.com/${repo}/pull/${opened.prNumber}`,
      resolving: false,
    };
  }
}

/**
 * Mark finished the factory's lanes whose final pull request merged; one
 * closed without merging is forgotten, so the member can ask again.
 */
export async function watchFinishedLanes(
  deps: FinishLaneDeps,
  target: { factoryId: string; reader: FactoryRepoReader },
): Promise<void> {
  const lanes = await deps.lanes.list(target.factoryId);
  if (lanes.isErr()) return;
  for (const lane of lanes.value) {
    if (lane.state !== 'active' || lane.finishPrNumber === null) continue;
    const state = await deps.github.pullRequests.prState({
      repo: target.reader.repo,
      number: lane.finishPrNumber,
      userId: target.reader.ownerId,
      projectId: target.reader.projectId,
    });
    if (state.isErr() || state.value === 'open') continue;
    if (state.value === 'closed') {
      await deps.lanes.setFinishPullRequest(lane.id, null);
      continue;
    }
    const finished = await deps.lanes.markFinished(lane.id);
    if (finished.isOk() && finished.value) {
      // The branches the lane's commits were picked onto, when it had them.
      const branches = deps.github.laneBranches?.(target.reader);
      await branches?.deleteBranch(laneFinishBranch(lane));
      await branches?.deleteBranch(laneFinishBuildBranch(lane));
      log.info('Issue factory lane finished', {
        namespace: 'factory',
        factoryId: target.factoryId,
        lane: lane.name,
        prNumber: lane.finishPrNumber,
      });
      await deps.activities?.recordServerActivity(
        {
          kind: 'factory.finish_lane',
          userId: target.reader.ownerId,
          projectId: target.reader.projectId,
          title: `Lane ${lane.name} finished (PR #${lane.finishPrNumber} merged)`,
          input: {
            lane: lane.name,
            branch: lane.branch,
            prNumber: lane.finishPrNumber,
            stage: 'finished',
          },
          origin: 'system',
        },
        { ok: true, effects: [] },
      );
    }
  }
}
