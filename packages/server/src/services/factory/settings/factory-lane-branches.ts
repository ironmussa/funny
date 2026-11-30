/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * Changing the branches of a lane that exists (openspec factory-lanes, D13
 * follow-up): the one it starts from and syncs with ("base"), and the one
 * "Finish lane" merges it into ("finish"). A send fixes them when it makes the
 * lane; this is how a member corrects them afterwards, e.g. a lane that should
 * land on `qa` and not on `master`.
 *
 * - The finish branch is read only when the lane is finished, so it may change
 *   whenever no finish pull request is open.
 * - A new base changes what the lane syncs with. It is refused while a sync is
 *   running (the sync would end on the old base) and forgets the base the lane
 *   last synced with, so the watcher's next tick merges the new base into the
 *   lane (or finds it there already). Everything the new base has that the old
 *   one had not comes into the lane with it.
 * - Empty goes back to the factory's setting ("Merge into" / "Finish into").
 *
 * The write is one compare-and-set on the lane row (`setBranches`), so a sync
 * or a finish that starts between the read and the write wins and the change
 * is refused.
 */
import { DEFAULT_LANE_BRANCH_PREFIX } from '@funny/shared/contracts/factory';
import type { FactoryLaneBranchesResult } from '@funny/shared/contracts/factory-lane-branches';
import { eq } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factorySettings } from '../../../db/schema.js';
import type { FactoryLanesRepository, FactoryLaneView } from '../lanes/index.js';
import { ownLane, type FactorySettingsError } from './factory-settings.js';

/** Sync states in which a lane's base may change: no sync is writing to the lane. */
const BASE_EDITABLE_SYNC: readonly string[] = ['idle'];

/** Every sync state: the finish branch does not touch the sync. */
const ANY_SYNC: readonly string[] = ['idle', 'merging', 'resolving', 'checking', 'needs_human'];

/** The scratch branches a lane's sync works on (`factory-lane-sync.ts`). */
const SYNC_SCRATCH_PREFIX = 'factory/sync/';

export interface LaneBranchesChange {
  /** Absent: unchanged; empty: the factory's "Merge into". */
  baseBranch?: string;
  /** Absent: unchanged; empty: the factory's "Finish into". */
  finishBranch?: string;
}

export interface LaneBranchesDeps {
  lanes: Pick<FactoryLanesRepository, 'setBranches'>;
  /**
   * Whether `branch` exists in the project's repository; null when GitHub
   * could not be read (the change goes through, and a sync on a missing base
   * waits for a person).
   */
  branchExists?: (branch: string) => Promise<boolean | null>;
}

/** What `setBranches` writes: each field only when it changes; null follows the factory. */
type LaneBranchesWrite = Parameters<FactoryLanesRepository['setBranches']>[1];

const invalid = (message: string): FactorySettingsError => ({ kind: 'invalid', message });

/** `''` → null (the factory's setting); absent stays absent. */
const normalize = (value: string | undefined): string | null | undefined =>
  value === undefined ? undefined : value.trim() || null;

const sameBranch = (a: string | null, b: string | null): boolean =>
  (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/** Why `branch` cannot be a lane's base or finish branch, or null. */
function laneBranchProblem(
  branch: string,
  lane: Pick<FactoryLaneView, 'branch'>,
  laneBranchPrefix: string,
): string | null {
  const lowered = branch.toLowerCase();
  if (lowered === lane.branch.toLowerCase()) return `"${branch}" is the lane's own branch`;
  if (laneBranchPrefix && lowered.startsWith(laneBranchPrefix.toLowerCase())) {
    return `"${branch}" is a lane branch: a lane cannot start from or finish into another lane`;
  }
  if (lowered.startsWith(SYNC_SCRATCH_PREFIX)) return `"${branch}" is a lane sync's scratch branch`;
  return null;
}

/** The fields that really change: each present only when it differs from the lane's own. */
function changedBranches(lane: FactoryLaneView, change: LaneBranchesChange): LaneBranchesWrite {
  const write: LaneBranchesWrite = {};
  const base = normalize(change.baseBranch);
  const finish = normalize(change.finishBranch);
  if (base !== undefined && !sameBranch(base, lane.baseBranch)) write.baseBranch = base;
  if (finish !== undefined && !sameBranch(finish, lane.finishBranch)) write.finishBranch = finish;
  return write;
}

/** Why the lane's branches cannot take `write` now, or null. */
function laneRefusal(lane: FactoryLaneView, write: LaneBranchesWrite): string | null {
  if (lane.state !== 'active')
    return `The lane ${lane.name} is finished: its branches cannot change`;
  if (lane.finishPrNumber !== null) {
    return `The lane ${lane.name} has its finish pull request #${lane.finishPrNumber} open: close it on GitHub first`;
  }
  if (write.baseBranch === undefined || BASE_EDITABLE_SYNC.includes(lane.syncState)) return null;
  return lane.syncState === 'needs_human'
    ? `The lane ${lane.name}'s sync waits for a person: settle or retry it before changing its base`
    : `The lane ${lane.name} is being synced: change its base when the sync ends`;
}

/** The branches `write` names (a cleared one names none). */
const namedBranches = (write: LaneBranchesWrite): string[] =>
  [write.baseBranch, write.finishBranch].filter((branch): branch is string => !!branch);

const lanePrefixOf = (factoryId: string): ResultAsync<string, FactorySettingsError> =>
  ResultAsync.fromPromise(
    db
      .select({ laneBranchPrefix: factorySettings.laneBranchPrefix })
      .from(factorySettings)
      .where(eq(factorySettings.id, factoryId)),
    (cause): FactorySettingsError => ({ kind: 'storage', message: String(cause) }),
  ).map(([row]) => row?.laneBranchPrefix ?? DEFAULT_LANE_BRANCH_PREFIX);

export function createLaneBranches(deps: LaneBranchesDeps) {
  return {
    /** Change the lane's own branches, as the member who asks (`steer`, own factory). */
    set(
      userId: string,
      projectId: string,
      name: string,
      change: LaneBranchesChange,
    ): ResultAsync<FactoryLaneBranchesResult, FactorySettingsError> {
      return ownLane(userId, projectId, name).andThen((lane) =>
        lanePrefixOf(lane.factoryId).andThen((prefix) => apply(lane, prefix, change)),
      );
    },
  };

  function apply(
    lane: FactoryLaneView,
    prefix: string,
    change: LaneBranchesChange,
  ): ResultAsync<FactoryLaneBranchesResult, FactorySettingsError> {
    const write = changedBranches(lane, change);
    const named = namedBranches(write);
    if (write.baseBranch === undefined && write.finishBranch === undefined) {
      return okAsync({
        baseBranch: lane.baseBranch,
        finishBranch: lane.finishBranch,
        baseChanged: false,
      });
    }
    const refusal =
      laneRefusal(lane, write) ??
      named.map((branch) => laneBranchProblem(branch, lane, prefix)).find(Boolean);
    if (refusal) return errAsync(invalid(refusal));
    return ResultAsync.fromSafePromise(missingBranch(named)).andThen((missing) =>
      missing
        ? errAsync<FactoryLaneBranchesResult, FactorySettingsError>(
            invalid(`The branch "${missing}" does not exist in the repository`),
          )
        : store(lane, write),
    );
  }

  function store(
    lane: FactoryLaneView,
    write: LaneBranchesWrite,
  ): ResultAsync<FactoryLaneBranchesResult, FactorySettingsError> {
    const baseChanged = write.baseBranch !== undefined;
    return deps.lanes
      .setBranches(lane.id, write, baseChanged ? BASE_EDITABLE_SYNC : ANY_SYNC)
      .mapErr((error): FactorySettingsError => ({ kind: 'storage', message: error.message }))
      .andThen((written) =>
        written
          ? okAsync<FactoryLaneBranchesResult, FactorySettingsError>({
              baseBranch: write.baseBranch === undefined ? lane.baseBranch : write.baseBranch,
              finishBranch:
                write.finishBranch === undefined ? lane.finishBranch : write.finishBranch,
              baseChanged,
            })
          : errAsync<FactoryLaneBranchesResult, FactorySettingsError>(
              invalid(
                `The lane ${lane.name} changed meanwhile (a sync or a finish started): try again`,
              ),
            ),
      );
  }

  async function missingBranch(branches: string[]): Promise<string | null> {
    if (!deps.branchExists) return null;
    for (const branch of branches) {
      if ((await deps.branchExists(branch)) === false) return branch;
    }
    return null;
  }
}
