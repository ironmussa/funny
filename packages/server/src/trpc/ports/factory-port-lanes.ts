/**
 * The parallel-lane methods of the `factory` tRPC port (`factory.ts`), each
 * audited when it changes something (openspec factory-lanes).
 */

import { failure, type ApiFailure, type FactoryPort } from '@funny/api';
import type {
  FactoryLane,
  FactoryLaneConflict,
  FactoryLaneFinishState,
  FactoryLaneSyncResult,
  FactoryLaneSyncState,
  FactoryQueueLane,
  FactoryQueueRun,
} from '@funny/shared/contracts/factory';
import { laneDeliveryStage } from '@funny/shared/contracts/factory';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { audit } from '../../lib/audit.js';
import { log } from '../../lib/logger.js';
import { serverActivities } from '../../services/activities/server-activities.js';
import { processFactoryEngine } from '../../services/factory/engine/index.js';
import type { FactoryGithubPort } from '../../services/factory/github/index.js';
import {
  checkLaneNow,
  createFactoryLanesRepository,
  type FactoryLanesRepository,
  type FactoryLaneView,
} from '../../services/factory/lanes/index.js';
import { createPrCommentsRepository } from '../../services/factory/runs/index.js';
import {
  createLaneBranches,
  createLaneFinish,
  laneRunCounts,
  openRunsOfLane,
  requestLaneSync,
  type LaneRunCounts,
} from '../../services/factory/settings/index.js';
import { settingsFailure, type FactoryPortDeps } from './factory-port-shared.js';

const SYNC_STATES: readonly FactoryLaneSyncState[] = [
  'idle',
  'merging',
  'resolving',
  'checking',
  'needs_human',
];

/** The outcomes of a sync request after which the watcher has a step to take. */
const WAKES: ReadonlySet<FactoryLaneSyncResult['outcome']> = new Set([
  'retried',
  'started',
  'requested',
]);

const FINISH_STATES: readonly FactoryLaneFinishState[] = ['idle', 'resolving', 'needs_human'];

/** Where building the lane's finish pull request stands, as the contract says it. */
const finishContract = (
  lane: FactoryLaneView,
): Pick<
  FactoryLane,
  'finishState' | 'finishThreadId' | 'finishError' | 'finishAnalysisThreadId'
> => ({
  finishState: FINISH_STATES.find((state) => state === lane.finishState) ?? 'idle',
  finishThreadId: lane.finishThreadId,
  finishError: lane.finishError,
  finishAnalysisThreadId: lane.finishAnalysisThreadId,
});

const toSyncState = (value: string): FactoryLaneSyncState =>
  SYNC_STATES.find((state) => state === value) ?? 'idle';

const prUrl = (repo: string | null, number: number | null): string | null =>
  repo && number !== null ? `https://github.com/${repo}/pull/${number}` : null;

/** The branch's page on GitHub; each path segment is encoded, the slashes kept. */
const branchUrl = (repo: string | null, branch: string): string | null =>
  repo
    ? `https://github.com/${repo}/tree/${branch.split('/').map(encodeURIComponent).join('/')}`
    : null;

function toLaneContract(
  lane: FactoryLaneView,
  labelPrefix: string,
  openRuns: string[],
  repo: string | null,
): FactoryLane {
  return {
    id: lane.id,
    name: lane.name,
    label: `${labelPrefix}${lane.name}`,
    branch: lane.branch,
    baseBranch: lane.baseBranch,
    finishBranch: lane.finishBranch,
    state: lane.state,
    openRuns,
    ciWarning: lane.ciWarning,
    createdAt: lane.createdAt,
    syncState: toSyncState(lane.syncState),
    syncPrNumber: lane.syncPrNumber,
    syncPrUrl: prUrl(repo, lane.syncPrNumber),
    syncThreadId: lane.syncThreadId,
    syncAttempts: lane.syncAttempts,
    syncStartedAt: lane.syncStartedAt,
    syncError: lane.syncError,
    lastSyncedBaseSha: lane.lastSyncedBaseSha,
    lastSyncedAt: lane.lastSyncedAt,
    finishPrNumber: lane.finishPrNumber,
    finishPrUrl: prUrl(repo, lane.finishPrNumber),
    ...finishContract(lane),
    conflicts: lane.conflicts,
    conflictsCheckedAt: lane.conflictsCheckedAt,
    conflictsNote: lane.conflictsNote,
  };
}

const NO_COMMENTS: FactoryQueueLane['finishComments'] = { waiting: 0, followUps: [] };

/** Where the lane stands in delivering its runs, and its finish pull request's review and comments. */
function deliveryOf(
  lane: FactoryLaneView,
  runs: LaneRunCounts,
  commentsOf: ReadonlyMap<string, FactoryQueueLane['finishComments']>,
): Pick<FactoryQueueLane, 'delivery' | 'finishReview' | 'finishComments'> {
  return {
    delivery: laneDeliveryStage({
      state: lane.state,
      finishPrNumber: lane.finishPrNumber,
      finishState: finishContract(lane).finishState,
      finishReview: lane.finishReview,
      mergedRunCount: runs.merged,
    }),
    finishReview: lane.finishReview,
    finishComments: commentsOf.get(lane.id) ?? NO_COMMENTS,
  };
}

/**
 * What each active lane's finish pull request comments stand at (openspec
 * factory-delivery): comments not acted on yet, and the follow-up issues
 * opened for changes not in the pull request yet. A lane whose comments
 * cannot be read shows none.
 */
async function finishCommentsOf(
  lanes: ReadonlyArray<{ id: string; state: string; finishPrNumber: number | null }>,
): Promise<Map<string, FactoryQueueLane['finishComments']>> {
  const repo = createPrCommentsRepository();
  const entries = await Promise.all(
    lanes
      .flatMap((lane) => (lane.state === 'active' && lane.finishPrNumber !== null ? [lane] : []))
      .map(async (lane) => {
        const all = await repo.of({ laneId: lane.id });
        if (all.isErr()) return [lane.id, NO_COMMENTS] as const;
        const waiting = all.value.filter(
          (one) => one.state === 'pending' || one.state === 'triaging',
        ).length;
        const followUps = all.value.flatMap((one) =>
          one.state !== 'addressing'
            ? []
            : one.followUpIssues.length > 0
              ? one.followUpIssues
              : one.issueNumber !== null
                ? [one.issueNumber]
                : [],
        );
        return [lane.id, { waiting, followUps }] as const;
      }),
  );
  return new Map(entries);
}

/**
 * Whether the lane's work is done and waits for "Finish lane": active, its
 * sync at rest, no final pull request yet, no run still open and one merged.
 */
function readyToFinish(lane: FactoryLaneView, runs: LaneRunCounts): boolean {
  return (
    lane.state === 'active' &&
    lane.syncState === 'idle' &&
    lane.finishState !== 'resolving' &&
    lane.finishPrNumber === null &&
    runs.open === 0 &&
    runs.merged > 0
  );
}

/**
 * Whether the open finish pull request was built after the last run merged
 * into the lane (a finish built before this was recorded counts as stale).
 */
function finishUpToDate(lane: FactoryLaneView, runs: LaneRunCounts): boolean {
  if (lane.finishPrNumber === null || lane.finishBuiltAt === null) return false;
  return runs.lastMergedAt === null || runs.lastMergedAt <= lane.finishBuiltAt;
}

/**
 * Look at an idle lane's base now (`checkLaneNow`), as the factory's owner.
 * Anything that cannot be read leaves it to the watcher's next pass.
 */
async function checkLaneSyncNow(
  github: FactoryGithubPort | null,
  lanesRepo: FactoryLanesRepository,
  ask: { userId: string; projectId: string; factoryId: string; name: string; enabled: boolean },
): Promise<FactoryLaneSyncResult> {
  const { userId, projectId, factoryId, name, enabled } = ask;
  const requested: FactoryLaneSyncResult = { outcome: 'requested' };
  if (!github?.laneBranches) return requested;
  const repo = await github.resolveRepo(userId, projectId).catch(() => null);
  if (!repo) return requested;
  const lane = await lanesRepo.find(factoryId, name.trim().toLowerCase());
  if (lane.isErr() || !lane.value) return requested;
  const reader = { repo, ownerId: userId, projectId };
  const check = await checkLaneNow(
    {
      lanes: lanesRepo,
      branches: github.laneBranches(reader),
      baseBranch: async (l) => l.baseBranch ?? (await github.defaultBranch(reader)).unwrapOr(null),
      activities: serverActivities,
    },
    { factoryId, reader },
    lane.value,
    { mayStart: enabled },
  ).catch((cause: unknown) => {
    log.warn('Issue factory lane sync check failed', {
      namespace: 'factory',
      factoryId,
      lane: name,
      error: cause instanceof Error ? cause.message : String(cause),
    });
    return { outcome: 'unreadable' } as const;
  });
  return check.outcome === 'unreadable' ? requested : check;
}

export interface LanePortOverrides {
  github?: () => FactoryGithubPort | null;
  lanes?: ReturnType<typeof createFactoryLanesRepository>;
  wake?: (factoryId: string) => void;
}

/** The lane methods of the factory port. */
export function lanePortMethods(
  { settings }: FactoryPortDeps,
  overrides: LanePortOverrides = {},
): Pick<
  FactoryPort,
  'lanes' | 'queueLanes' | 'removeLane' | 'syncLane' | 'finishLane' | 'setLaneBranches'
> {
  const getGithub = overrides.github ?? (() => processFactoryEngine.github());
  const lanesRepo = overrides.lanes ?? createFactoryLanesRepository();
  const wake = overrides.wake ?? ((factoryId: string) => processFactoryEngine.poke(factoryId));

  return {
    async lanes(userId, projectId) {
      return settings
        .get(userId, projectId)
        .mapErr(settingsFailure)
        .andThen((view) => {
          if (!view) return okAsync<FactoryLane[], ApiFailure>([]);
          return settings
            .lanes(userId, projectId)
            .mapErr(settingsFailure)
            .andThen((rows) => {
              if (rows.length === 0) return okAsync<FactoryLane[], ApiFailure>([]);
              const github = getGithub();
              return ResultAsync.fromSafePromise(
                github ? github.resolveRepo(userId, projectId) : Promise.resolve(null),
              ).andThen((repo) =>
                ResultAsync.combine(
                  rows.map((lane) =>
                    openRunsOfLane(lane)
                      .mapErr(settingsFailure)
                      .map((open) => toLaneContract(lane, view.laneLabelPrefix, open, repo)),
                  ),
                ),
              );
            });
        });
    },

    async queueLanes(userId) {
      const github = getGithub();
      const repoOfProject = async (
        projectId: string,
        withDefault: boolean,
      ): Promise<{ projectId: string; repo: string | null; defaultBranch: string | null }> => {
        const repo = github ? await github.resolveRepo(userId, projectId).catch(() => null) : null;
        if (!github || !repo || !withDefault) return { projectId, repo, defaultBranch: null };
        const branch = await github.defaultBranch({ repo, ownerId: userId, projectId });
        return { projectId, repo, defaultBranch: branch.isOk() ? branch.value : null };
      };
      return lanesRepo
        .forOwner(userId)
        .mapErr((error) => failure(500, error.message))
        .andThen((rows) => {
          // The repository's name, once per project, for the branch and pull request
          // links, and its default branch when a lane of the project falls back to it.
          const projectIds = [...new Set(rows.map((lane) => lane.projectId))];
          const needsDefault = new Set(
            rows
              .filter((lane) => !lane.baseBranch && !lane.factoryBaseBranch)
              .map((lane) => lane.projectId),
          );
          return ResultAsync.fromSafePromise(
            Promise.all([
              Promise.all(
                projectIds.map((projectId) =>
                  repoOfProject(projectId, needsDefault.has(projectId)),
                ),
              ),
              finishCommentsOf(rows),
            ]),
          ).andThen(([resolved, commentsOf]) => {
            const repoOf = new Map(resolved.map((entry) => [entry.projectId, entry.repo]));
            const defaultOf = new Map(
              resolved.map((entry) => [entry.projectId, entry.defaultBranch]),
            );
            return ResultAsync.combine(
              rows.map((lane) =>
                laneRunCounts(lane)
                  .mapErr(settingsFailure)
                  .map((runs): FactoryQueueLane => {
                    const repo = repoOf.get(lane.projectId) ?? null;
                    const resolvedBase =
                      lane.baseBranch ??
                      lane.factoryBaseBranch ??
                      defaultOf.get(lane.projectId) ??
                      null;
                    return {
                      projectId: lane.projectId,
                      name: lane.name,
                      label: `${lane.laneLabelPrefix}${lane.name}`,
                      branch: lane.branch,
                      branchUrl: branchUrl(repo, lane.branch),
                      repoUrl: repo ? `https://github.com/${repo}` : null,
                      baseBranch: lane.baseBranch,
                      finishBranch: lane.finishBranch,
                      resolvedBaseBranch: resolvedBase,
                      resolvedFinishBranch:
                        lane.finishBranch ?? lane.factoryFinishBranch ?? resolvedBase,
                      state: lane.state,
                      ciWarning: lane.ciWarning,
                      syncState: toSyncState(lane.syncState),
                      syncPrNumber: lane.syncPrNumber,
                      syncPrUrl: prUrl(repo, lane.syncPrNumber),
                      syncThreadId: lane.syncThreadId,
                      syncAttempts: lane.syncAttempts,
                      syncError: lane.syncError,
                      lastSyncedAt: lane.lastSyncedAt,
                      finishPrNumber: lane.finishPrNumber,
                      finishPrUrl: prUrl(repo, lane.finishPrNumber),
                      ...finishContract(lane),
                      conflicts: lane.conflicts,
                      conflictsNote: lane.conflictsNote,
                      openRunCount: runs.open,
                      mergedRunCount: runs.merged,
                      readyToFinish: readyToFinish(lane, runs),
                      finishUpToDate: finishUpToDate(lane, runs),
                      ...deliveryOf(lane, runs, commentsOf),
                    };
                  }),
              ),
            );
          });
        });
    },

    async removeLane(userId, projectId, name) {
      return settings
        .removeLane(userId, projectId, name)
        .mapErr(settingsFailure)
        .map(() => {
          audit({
            action: 'factory.lane_removed',
            actorId: userId,
            detail: `Removed lane ${name} from the factory of project ${projectId}`,
            meta: { projectId, lane: name },
          });
          return { ok: true as const };
        });
    },

    async syncLane(userId, projectId, name) {
      return requestLaneSync(userId, projectId, name)
        .mapErr(settingsFailure)
        .andThen((outcome) =>
          ResultAsync.combine([
            settings.factoryId(userId, projectId),
            settings.get(userId, projectId),
          ] as const)
            .mapErr(settingsFailure)
            .andThen(([factoryId, view]) =>
              ResultAsync.fromSafePromise(
                outcome === 'requested' && factoryId
                  ? checkLaneSyncNow(getGithub(), lanesRepo, {
                      userId,
                      projectId,
                      factoryId,
                      name,
                      enabled: view?.enabled ?? false,
                    })
                  : Promise.resolve<FactoryLaneSyncResult>({ outcome }),
              ).map((result) => {
                // The watcher takes the next step: the merge, or the retried sync.
                if (factoryId && WAKES.has(result.outcome)) wake(factoryId);
                audit({
                  action: 'factory.lane_sync_requested',
                  actorId: userId,
                  detail: `Requested sync for lane ${name} of project ${projectId} (${result.outcome})`,
                  meta: { projectId, lane: name, outcome: result.outcome, base: result.base },
                });
                return result;
              }),
            ),
        );
    },

    async setLaneBranches(userId, input) {
      const { projectId, name } = input;
      const github = getGithub();
      const repo = github ? await github.resolveRepo(userId, projectId).catch(() => null) : null;
      const branches =
        github?.laneBranches && repo
          ? github.laneBranches({ repo, ownerId: userId, projectId })
          : null;
      return createLaneBranches({
        lanes: lanesRepo,
        branchExists: branches
          ? async (branch) => {
              const head = await branches.branchHead(branch);
              return head.isOk() ? head.value !== null : null;
            }
          : undefined,
      })
        .set(userId, projectId, name, {
          baseBranch: input.baseBranch,
          finishBranch: input.finishBranch,
        })
        .mapErr(settingsFailure)
        .andThen((result) =>
          settings
            .factoryId(userId, projectId)
            .mapErr(settingsFailure)
            .map((factoryId) => {
              // A new base: the next tick syncs the lane with it.
              if (factoryId && result.baseChanged) wake(factoryId);
              audit({
                action: 'factory.lane_branches_changed',
                actorId: userId,
                detail: `Changed the branches of lane ${name} of project ${projectId} (base: ${result.baseBranch ?? 'Merge into'}, finish: ${result.finishBranch ?? 'Finish into'})`,
                meta: {
                  projectId,
                  lane: name,
                  baseBranch: result.baseBranch,
                  finishBranch: result.finishBranch,
                  baseChanged: result.baseChanged,
                },
              });
              return result;
            }),
        );
    },

    async finishLane(userId, projectId, name) {
      const github = getGithub();
      if (!github) {
        return errAsync(
          failure(503, "The project's repository could not be reached now. Try again."),
        );
      }
      return createLaneFinish({ github, lanes: lanesRepo, activities: serverActivities })
        .finish(userId, projectId, name)
        .mapErr(settingsFailure)
        .andThen((result) =>
          settings
            .factoryId(userId, projectId)
            .mapErr(settingsFailure)
            .map((factoryId) => {
              if (factoryId) wake(factoryId);
              audit({
                action: 'factory.lane_finished',
                actorId: userId,
                detail: `Opened finish PR #${result.prNumber} for lane ${result.lane} of project ${projectId}`,
                meta: {
                  projectId,
                  lane: result.lane,
                  branch: result.branch,
                  base: result.base,
                  prNumber: result.prNumber,
                },
              });
              return result;
            }),
        );
    },
  };
}

/**
 * The queue's runs, each run in a lane with the lanes its lane conflicts with
 * (D7). One read of the lanes per factory; a failed read leaves those runs as
 * they are.
 */
export async function withLaneConflicts<R extends FactoryQueueRun & { factoryId: string }>(
  runs: R[],
  lanes: Pick<FactoryLanesRepository, 'list'> = createFactoryLanesRepository(),
): Promise<R[]> {
  const factoryIds = [...new Set(runs.flatMap((run) => (run.lane ? [run.factoryId] : [])))];
  const conflicts = new Map<string, FactoryLaneConflict[]>();
  for (const factoryId of factoryIds) {
    const listed = await lanes.list(factoryId);
    if (listed.isErr()) continue;
    for (const lane of listed.value) {
      if (lane.conflicts?.length) conflicts.set(`${factoryId}\u0000${lane.name}`, lane.conflicts);
    }
  }
  if (conflicts.size === 0) return runs;
  return runs.map((run) => {
    const found = run.lane ? conflicts.get(`${run.factoryId}\u0000${run.lane}`) : undefined;
    return found ? { ...run, laneConflicts: found } : run;
  });
}
