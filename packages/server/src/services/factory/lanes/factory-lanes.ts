/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * A factory's lanes (openspec factory-lanes, D1): an issue labelled
 * `<lane label prefix><name>` runs on the branch `<lane branch prefix><name>`,
 * so several features go through one factory without sharing a branch. Nobody
 * registers a lane: the factory makes its row, and its branch, when it first
 * admits an issue that names it.
 *
 * `resolveLane` is the one place that reads a lane out of an issue's labels.
 * The repository below only stores what it decided.
 */
import {
  DEFAULT_LANE_LABEL_PREFIX,
  factoryBaseBranchSchema,
  type FactoryLaneConflict,
  type FactoryPrReviewState,
} from '@funny/shared/contracts/factory';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, asc, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../../db/index.js';
import { factoryLanes, factorySettings } from '../../../db/schema.js';

export interface LanePrefixes {
  /** What a lane label starts with (`lane:`). */
  laneLabelPrefix: string;
  /** What a lane's branch starts with (`lane/`). */
  laneBranchPrefix: string;
}

/** Which lane an issue's labels name. */
export type LaneChoice =
  /** No lane label: the factory's own branch. */
  | { kind: 'none' }
  | { kind: 'lane'; name: string; branch: string }
  /** Two or more lane labels: the factory does not pick one. */
  | { kind: 'ambiguous'; names: string[] }
  /** A lane label whose name does not make a branch the factory may use. */
  | { kind: 'invalid'; label: string; message: string };

/**
 * The lane the labels name. Labels are matched without regard to case, as
 * GitHub treats them, and a lane's name is kept lower-cased. `reserved` are
 * the branches a lane may not be: the one the factory merges into, and the
 * repository's default branch.
 */
export function resolveLane(
  labels: readonly string[],
  prefixes: LanePrefixes,
  reserved: readonly string[] = [],
): LaneChoice {
  const prefix = prefixes.laneLabelPrefix.toLowerCase();
  if (!prefix) return { kind: 'none' };
  const named = labels.flatMap((label) => {
    const lowered = label.trim().toLowerCase();
    return lowered.startsWith(prefix) ? [lowered.slice(prefix.length).trim()] : [];
  });
  const names = [...new Set(named)];
  if (names.length === 0) return { kind: 'none' };
  if (names.length > 1) return { kind: 'ambiguous', names: [...names].sort() };

  const name = names[0]!;
  const label = `${prefixes.laneLabelPrefix}${name}`;
  const branch = `${prefixes.laneBranchPrefix}${name}`;
  if (name === '' || !factoryBaseBranchSchema.safeParse(branch).success) {
    return { kind: 'invalid', label, message: `"${branch}" is not a valid branch name` };
  }
  if (reserved.some((taken) => taken.toLowerCase() === branch.toLowerCase())) {
    return { kind: 'invalid', label, message: `"${branch}" is a branch the factory merges into` };
  }
  return { kind: 'lane', name, branch };
}

export type FactoryLaneState = 'active' | 'finished';

export interface FactoryLaneView {
  id: string;
  factoryId: string;
  name: string;
  branch: string;
  /** The branch it starts from and syncs with; null: the factory's "merge into" branch. */
  baseBranch: string | null;
  /** The branch its finish pull request merges into; null: the factory's "Finish into". */
  finishBranch: string | null;
  state: FactoryLaneState;
  /** Why the repository's workflows may not run for the lane's branch, or null. */
  ciWarning: string | null;
  createdAt: string;
  syncState: string;
  syncBaseSha: string | null;
  syncPrNumber: number | null;
  syncThreadId: string | null;
  /** When the agent turn the sync last judged ended. */
  syncTurnAt: string | null;
  syncAttempts: number;
  syncStartedAt: string | null;
  syncError: string | null;
  lastSyncedBaseSha: string | null;
  /** When the lane was last found to contain its base's head (ISO), or null: never yet. */
  lastSyncedAt: string | null;
  finishPrNumber: number | null;
  /** Building the finish pull request (D8): `idle` | `resolving` | `needs_human`. */
  finishState: string;
  /** The branch the finish pull request being built merges into. */
  finishInto: string | null;
  /** The lane's base, which `finishInto` does not contain. */
  finishFrom: string | null;
  finishThreadId: string | null;
  /** When the agent turn the finish last judged ended. */
  finishTurnAt: string | null;
  finishAttempts: number;
  finishStartedAt: string | null;
  finishError: string | null;
  /**
   * The review decision on its open finish pull request, as the watcher last
   * read it (openspec factory-delivery, D4); null before it was read.
   */
  finishReview: FactoryPrReviewState | null;
  /** The thread of the agent analysing the open finish pull request, while it runs. */
  finishAnalysisThreadId: string | null;
  /** When the finish pull request was last built (opened, or rebuilt), ISO; null before. */
  finishBuiltAt: string | null;
  /** The other lanes this one conflicts with (D7); null until the daily check has run. */
  conflicts: FactoryLaneConflict[] | null;
  conflictsCheckedAt: string | null;
  /** Why the last cross-lane check could not run, or null. */
  conflictsNote: string | null;
}

/** What the cross-lane conflict check stores on one lane. */
export interface LaneConflictRecord {
  conflicts: FactoryLaneConflict[] | null;
  checkedAt: string;
  note: string | null;
}

const storedConflicts = z.array(z.object({ lane: z.string(), paths: z.array(z.string()) }));

/** The stored conflict list; null when absent or unreadable (the next check rewrites it). */
function readConflicts(raw: string | null): FactoryLaneConflict[] | null {
  if (!raw) return null;
  const parsed = parseStoredJson(storedConflicts, raw, 'factory lane conflicts');
  return parsed.ok ? parsed.value : null;
}

export type FactoryLanesError = { kind: 'storage'; message: string };

type Row = typeof factoryLanes.$inferSelect;

const storage = (cause: unknown): FactoryLanesError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

/** Where the lane's sync stands, and the base it was last seen to contain. */
const syncView = (
  row: Row,
): Pick<
  FactoryLaneView,
  | 'syncState'
  | 'syncBaseSha'
  | 'syncPrNumber'
  | 'syncThreadId'
  | 'syncTurnAt'
  | 'syncAttempts'
  | 'syncStartedAt'
  | 'syncError'
  | 'lastSyncedBaseSha'
  | 'lastSyncedAt'
> => ({
  syncState: row.syncState,
  syncBaseSha: row.syncBaseSha ?? null,
  syncPrNumber: row.syncPrNumber ?? null,
  syncThreadId: row.syncThreadId ?? null,
  syncTurnAt: row.syncTurnAt ?? null,
  syncAttempts: row.syncAttempts,
  syncStartedAt: row.syncStartedAt ?? null,
  syncError: row.syncError ?? null,
  lastSyncedBaseSha: row.lastSyncedBaseSha ?? null,
  lastSyncedAt: row.lastSyncedAt ?? null,
});

/** Where building the lane's finish pull request stands (D8). */
const finishView = (
  row: Row,
): Pick<
  FactoryLaneView,
  | 'finishState'
  | 'finishInto'
  | 'finishFrom'
  | 'finishThreadId'
  | 'finishTurnAt'
  | 'finishAttempts'
  | 'finishStartedAt'
  | 'finishError'
  | 'finishReview'
  | 'finishAnalysisThreadId'
  | 'finishBuiltAt'
> => ({
  finishState: row.finishState,
  finishInto: row.finishInto ?? null,
  finishFrom: row.finishFrom ?? null,
  finishThreadId: row.finishThreadId ?? null,
  finishTurnAt: row.finishTurnAt ?? null,
  finishAttempts: row.finishAttempts,
  finishStartedAt: row.finishStartedAt ?? null,
  finishError: row.finishError ?? null,
  finishReview: REVIEW_STATES.find((state) => state === row.finishReview) ?? null,
  finishAnalysisThreadId: row.finishAnalysisThreadId ?? null,
  finishBuiltAt: row.finishBuiltAt ?? null,
});

const REVIEW_STATES: readonly FactoryPrReviewState[] = ['none', 'approved', 'changes_requested'];

/**
 * Record the review decision on a lane's finish pull request, only when it
 * changed (openspec factory-delivery, D4). Resolves whether it was written.
 */
function setLaneFinishReview(
  laneId: string,
  review: FactoryPrReviewState | null,
): ResultAsync<boolean, FactoryLanesError> {
  return ResultAsync.fromPromise(
    db
      .update(factoryLanes)
      .set({ finishReview: review })
      .where(
        and(
          eq(factoryLanes.id, laneId),
          review === null
            ? isNotNull(factoryLanes.finishReview)
            : or(isNull(factoryLanes.finishReview), ne(factoryLanes.finishReview, review)),
        ),
      )
      .returning({ id: factoryLanes.id }),
    storage,
  ).map((rows) => rows.length > 0);
}

/**
 * Record (or clear) the pull request that merges the lane into the factory's
 * branch; clearing it clears its analysis thread too.
 */
function setLaneFinishPullRequest(
  laneId: string,
  number: number | null,
): ResultAsync<void, FactoryLanesError> {
  const changes =
    number === null
      ? { finishPrNumber: null, finishAnalysisThreadId: null }
      : { finishPrNumber: number };
  return ResultAsync.fromPromise(
    db.update(factoryLanes).set(changes).where(eq(factoryLanes.id, laneId)),
    storage,
  ).map(() => undefined);
}

/** Record (or clear) the thread of the agent analysing the lane's finish pull request. */
function setLaneFinishAnalysisThread(
  laneId: string,
  threadId: string | null,
): ResultAsync<void, FactoryLanesError> {
  return ResultAsync.fromPromise(
    db
      .update(factoryLanes)
      .set({ finishAnalysisThreadId: threadId })
      .where(eq(factoryLanes.id, laneId)),
    storage,
  ).map(() => undefined);
}

/** What the cross-lane conflict check last stored on the lane. */
const conflictsView = (
  row: Row,
): Pick<FactoryLaneView, 'conflicts' | 'conflictsCheckedAt' | 'conflictsNote'> => ({
  conflicts: readConflicts(row.conflicts ?? null),
  conflictsCheckedAt: row.conflictsCheckedAt ?? null,
  conflictsNote: row.conflictsNote ?? null,
});

const toView = (row: Row): FactoryLaneView => ({
  id: row.id,
  factoryId: row.factoryId,
  name: row.name,
  branch: row.branch,
  baseBranch: row.baseBranch ?? null,
  finishBranch: row.finishBranch ?? null,
  state: row.state === 'finished' ? 'finished' : 'active',
  ciWarning: row.ciWarning ?? null,
  createdAt: row.createdAt,
  ...syncView(row),
  finishPrNumber: row.finishPrNumber ?? null,
  ...finishView(row),
  ...conflictsView(row),
});

const byName = (factoryId: string, name: string) =>
  and(eq(factoryLanes.factoryId, factoryId), eq(factoryLanes.name, name));

export function createFactoryLanesRepository(
  deps: { newId: () => string; now?: () => Date } = { newId: () => crypto.randomUUID() },
) {
  const now = deps.now ?? (() => new Date());
  const find = (
    factoryId: string,
    name: string,
  ): ResultAsync<FactoryLaneView | null, FactoryLanesError> =>
    ResultAsync.fromPromise(
      db.select().from(factoryLanes).where(byName(factoryId, name)),
      storage,
    ).map(([row]) => (row ? toView(row) : null));

  return {
    find,

    /** The factory's lanes, oldest first. */
    list(factoryId: string): ResultAsync<FactoryLaneView[], FactoryLanesError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryLanes)
          .where(eq(factoryLanes.factoryId, factoryId))
          .orderBy(asc(factoryLanes.createdAt), asc(factoryLanes.name)),
        storage,
      ).map((rows) => rows.map(toView));
    },

    /**
     * The lanes of every factory `userId` owns, across projects, with the
     * project and the label prefix of their factory (the factory view's lane
     * filter, D10). Scoped by factory owner, like the view's run list.
     */
    forOwner(userId: string): ResultAsync<
      Array<
        FactoryLaneView & {
          projectId: string;
          laneLabelPrefix: string;
          /** The factory's "merge into" branch; null: the repository's default branch. */
          factoryBaseBranch: string | null;
          /** The factory's "Finish into" branch; null: the lane's base. */
          factoryFinishBranch: string | null;
        }
      >,
      FactoryLanesError
    > {
      return ResultAsync.fromPromise(
        db
          .select({
            lane: factoryLanes,
            projectId: factorySettings.projectId,
            laneLabelPrefix: factorySettings.laneLabelPrefix,
            factoryBaseBranch: factorySettings.baseBranch,
            factoryFinishBranch: factorySettings.laneFinishBranch,
          })
          .from(factoryLanes)
          .innerJoin(factorySettings, eq(factorySettings.id, factoryLanes.factoryId))
          .where(eq(factorySettings.userId, userId))
          .orderBy(asc(factoryLanes.name), asc(factorySettings.projectId)),
        storage,
      ).map((rows) =>
        rows.map(
          ({ lane, projectId, laneLabelPrefix, factoryBaseBranch, factoryFinishBranch }) => ({
            ...toView(lane),
            projectId,
            laneLabelPrefix: laneLabelPrefix ?? DEFAULT_LANE_LABEL_PREFIX,
            factoryBaseBranch: factoryBaseBranch || null,
            factoryFinishBranch: factoryFinishBranch || null,
          }),
        ),
      );
    },

    /**
     * Whether an active lane of ANOTHER factory of the same project uses
     * `branch` (D12): two members' factories must not sync, merge into and
     * finish one branch. A branch no factory uses as a lane may be adopted.
     */
    branchOfAnotherFactory(
      factoryId: string,
      projectId: string,
      branch: string,
    ): ResultAsync<boolean, FactoryLanesError> {
      return ResultAsync.fromPromise(
        db
          .select({ id: factoryLanes.id })
          .from(factoryLanes)
          .innerJoin(factorySettings, eq(factorySettings.id, factoryLanes.factoryId))
          .where(
            and(
              eq(factorySettings.projectId, projectId),
              ne(factoryLanes.factoryId, factoryId),
              eq(factoryLanes.branch, branch),
              eq(factoryLanes.state, 'active'),
            ),
          )
          .limit(1),
        storage,
      ).map((rows) => rows.length > 0);
    },

    /**
     * The lane `name` of the factory, made when it has none. Two admissions
     * racing make one lane: the unique index on `(factory_id, name)` refuses
     * the second insert, and both read the same row back.
     */
    ensure(
      factoryId: string,
      lane: {
        name: string;
        branch: string;
        /** The branches its first send chose (D13); absent: the factory's settings. */
        baseBranch?: string | null;
        finishBranch?: string | null;
      },
    ): ResultAsync<FactoryLaneView, FactoryLanesError> {
      const row = {
        id: deps.newId(),
        factoryId,
        name: lane.name,
        branch: lane.branch,
        baseBranch: lane.baseBranch ?? null,
        finishBranch: lane.finishBranch ?? null,
        createdAt: new Date().toISOString(),
      };
      return ResultAsync.fromPromise(
        db.insert(factoryLanes).values(row).onConflictDoNothing(),
        storage,
      )
        .andThen(() => find(factoryId, lane.name))
        .map((stored) => stored ?? toView({ ...EMPTY_LANE, ...row }));
    },

    /** Record (or clear) why the lane's branch may get no checks. */
    setCiWarning(laneId: string, warning: string | null): ResultAsync<void, FactoryLanesError> {
      return ResultAsync.fromPromise(
        db.update(factoryLanes).set({ ciWarning: warning }).where(eq(factoryLanes.id, laneId)),
        storage,
      ).map(() => undefined);
    },

    /**
     * Write `changes` and the new sync state only while the lane's stored sync
     * state is one of `from`: a compare-and-set (`factory-lane-sync.ts` names
     * the transitions). Resolves whether this call made the move.
     */
    moveSync(
      laneId: string,
      move: { from: readonly string[]; to: string },
      changes: Partial<
        Pick<
          Row,
          | 'syncBaseSha'
          | 'syncPrNumber'
          | 'syncThreadId'
          | 'syncTurnAt'
          | 'syncAttempts'
          | 'syncStartedAt'
          | 'syncError'
          | 'lastSyncedBaseSha'
        >
      > = {},
    ): ResultAsync<boolean, FactoryLanesError> {
      const set: Partial<Row> = { ...changes, syncState: move.to };
      // Recording the base the lane contains is recording when it was seen to.
      if (changes.lastSyncedBaseSha) set.lastSyncedAt = now().toISOString();
      return ResultAsync.fromPromise(
        db
          .update(factoryLanes)
          .set(set)
          .where(and(eq(factoryLanes.id, laneId), inArray(factoryLanes.syncState, [...move.from])))
          .returning({ id: factoryLanes.id }),
        storage,
      ).map((rows) => rows.length > 0);
    },

    /** Store what the cross-lane conflict check found for one lane (D7). */
    setConflicts(laneId: string, record: LaneConflictRecord): ResultAsync<void, FactoryLanesError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryLanes)
          .set({
            conflicts: record.conflicts ? JSON.stringify(record.conflicts) : null,
            conflictsCheckedAt: record.checkedAt,
            conflictsNote: record.note,
          })
          .where(eq(factoryLanes.id, laneId)),
        storage,
      ).map(() => undefined);
    },

    /**
     * Write the lane's own branches, as a compare-and-set: only while the lane
     * is active, has no finish pull request, and its sync is in one of
     * `syncFrom`. A new base forgets the base the lane last synced with and
     * when its last sync started, so the next tick syncs with the new one at
     * once. Resolves whether this call wrote.
     */
    setBranches(
      laneId: string,
      branches: { baseBranch?: string | null; finishBranch?: string | null },
      syncFrom: readonly string[],
    ): ResultAsync<boolean, FactoryLanesError> {
      const set: Partial<Row> = {};
      if (branches.finishBranch !== undefined) set.finishBranch = branches.finishBranch;
      if (branches.baseBranch !== undefined) {
        set.baseBranch = branches.baseBranch;
        set.lastSyncedBaseSha = null;
        set.lastSyncedAt = null;
        set.syncStartedAt = null;
      }
      return ResultAsync.fromPromise(
        db
          .update(factoryLanes)
          .set(set)
          .where(
            and(
              eq(factoryLanes.id, laneId),
              eq(factoryLanes.state, 'active'),
              isNull(factoryLanes.finishPrNumber),
              inArray(factoryLanes.syncState, [...syncFrom]),
            ),
          )
          .returning({ id: factoryLanes.id }),
        storage,
      ).map((rows) => rows.length > 0);
    },

    /**
     * Write `changes` and the new finish state only while the lane is active
     * and its stored finish state is one of `from`: a compare-and-set
     * (`factory-lane-finishing.ts` names the transitions). Resolves whether
     * this call made the move.
     */
    moveFinish(
      laneId: string,
      move: { from: readonly string[]; to: string },
      changes: Partial<
        Pick<
          Row,
          | 'finishInto'
          | 'finishFrom'
          | 'finishThreadId'
          | 'finishTurnAt'
          | 'finishAttempts'
          | 'finishStartedAt'
          | 'finishError'
          | 'finishPrNumber'
          | 'finishBuiltAt'
        >
      > = {},
    ): ResultAsync<boolean, FactoryLanesError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryLanes)
          .set({ ...changes, finishState: move.to })
          .where(
            and(
              eq(factoryLanes.id, laneId),
              eq(factoryLanes.state, 'active'),
              inArray(factoryLanes.finishState, [...move.from]),
            ),
          )
          .returning({ id: factoryLanes.id }),
        storage,
      ).map((rows) => rows.length > 0);
    },

    setFinishPullRequest: setLaneFinishPullRequest,
    setFinishAnalysisThread: setLaneFinishAnalysisThread,
    setFinishReview: setLaneFinishReview,

    /**
     * `active → finished`, as a compare-and-set: the lane's final pull request
     * merged. Resolves whether this call made the move.
     */
    markFinished(laneId: string): ResultAsync<boolean, FactoryLanesError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryLanes)
          .set({ state: 'finished' })
          .where(and(eq(factoryLanes.id, laneId), eq(factoryLanes.state, 'active')))
          .returning({ id: factoryLanes.id }),
        storage,
      ).map((rows) => rows.length > 0);
    },

    /** Delete the lane's row; its branch is left on GitHub. Resolves whether a row was deleted. */
    remove(laneId: string): ResultAsync<boolean, FactoryLanesError> {
      return ResultAsync.fromPromise(
        db
          .delete(factoryLanes)
          .where(eq(factoryLanes.id, laneId))
          .returning({ id: factoryLanes.id }),
        storage,
      ).map((rows) => rows.length > 0);
    },
  };
}

/** The columns of a lane that a new one leaves at their defaults. */
const EMPTY_LANE = {
  state: 'active',
  ciWarning: null,
  syncState: 'idle',
  syncBaseSha: null,
  syncPrNumber: null,
  syncThreadId: null,
  syncTurnAt: null,
  syncAttempts: 0,
  syncStartedAt: null,
  syncError: null,
  lastSyncedBaseSha: null,
  lastSyncedAt: null,
  finishPrNumber: null,
  finishState: 'idle',
  finishInto: null,
  finishFrom: null,
  finishThreadId: null,
  finishTurnAt: null,
  finishAttempts: 0,
  finishStartedAt: null,
  finishError: null,
  finishReview: null,
  finishAnalysisThreadId: null,
  finishBuiltAt: null,
  conflicts: null,
  conflictsCheckedAt: null,
  conflictsNote: null,
} satisfies Partial<Row>;

export type FactoryLanesRepository = ReturnType<typeof createFactoryLanesRepository>;
