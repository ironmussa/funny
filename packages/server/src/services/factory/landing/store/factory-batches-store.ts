/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The server's store of merge-queue batches (`FactoryBatchesRepository`,
 * `../factory-batches.ts`): the `factory_batches` and `factory_batch_attempts`
 * tables, written with compare-and-set. The only file of the `landing` module
 * that reads the database.
 */
import type { FailingCheck } from '@funny/core/github-app';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../../../db/index.js';
import { factoryBatchAttempts, factoryBatches } from '../../../../db/schema.js';
import {
  BATCH_STATES,
  BATCH_TRANSITIONS,
  ENDED,
  batchMemberSchema,
  batchResultSchema,
  type BatchChanges,
  type FactoryBatch,
  type FactoryBatchAttempt,
  type FactoryBatchAttemptState,
  type FactoryBatchMember,
  type FactoryBatchState,
  type FactoryBatchTransition,
  type FactoryBatchesError,
  type FactoryBatchesRepository,
  type StartBatchInput,
} from '../factory-batches.js';

type BatchRow = typeof factoryBatches.$inferSelect;
type AttemptRow = typeof factoryBatchAttempts.$inferSelect;

const storage = (cause: unknown): FactoryBatchesError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

const MEMBERS = z.array(batchMemberSchema);
const RUN_IDS = z.array(z.string());

function stored<Schema extends z.ZodType>(
  schema: Schema,
  raw: string | null,
  label: string,
): z.output<Schema> | null {
  if (!raw) return null;
  const result = parseStoredJson(schema, raw, label);
  return result.ok ? result.value : null;
}

const toBatch = (row: BatchRow): FactoryBatch => ({
  id: row.id,
  repo: row.repo,
  baseBranch: row.baseBranch,
  state: BATCH_STATES.find((state) => state === row.state) ?? 'failed',
  attempt: row.attempt,
  leaderRunId: row.leaderRunId,
  members: stored(MEMBERS, row.members, 'factory_batches.members') ?? [],
  baseSha: row.baseSha ?? null,
  stagingBranch: row.stagingBranch,
  queueBranch: row.queueBranch,
  queueSha: row.queueSha ?? null,
  result: stored(batchResultSchema, row.result ?? null, 'factory_batches.result'),
  createdAt: row.createdAt,
  endedAt: row.endedAt ?? null,
});

const ATTEMPT_STATES: readonly FactoryBatchAttemptState[] = [
  'testing',
  'green',
  'red',
  'abandoned',
];

const toAttempt = (row: AttemptRow): FactoryBatchAttempt => ({
  id: row.id,
  batchId: row.batchId,
  members: stored(RUN_IDS, row.members, 'factory_batch_attempts.members') ?? [],
  branch: row.branch,
  sha: row.sha ?? null,
  state: ATTEMPT_STATES.find((state) => state === row.state) ?? 'abandoned',
  createdAt: row.createdAt,
});

export function createFactoryBatchesRepository(
  deps: { newId: () => string; now: () => Date } = {
    newId: () => crypto.randomUUID(),
    now: () => new Date(),
  },
): FactoryBatchesRepository {
  const stamp = () => deps.now().toISOString();

  /** The columns a transition writes: the state, its time, and the changes given. */
  const columns = (to: FactoryBatchState, changes: BatchChanges): Partial<BatchRow> => {
    const now = stamp();
    const set: Partial<BatchRow> = { state: to, updatedAt: now };
    if (ENDED.has(to)) set.endedAt = now;
    if (changes.members) set.members = JSON.stringify(changes.members);
    if (changes.baseSha) set.baseSha = changes.baseSha;
    if (changes.queueSha) set.queueSha = changes.queueSha;
    if (changes.result) set.result = JSON.stringify(changes.result);
    return set;
  };

  /** Write an attempt only while it is testing; whether it was. */
  const writeTesting = (
    id: string,
    set: Partial<AttemptRow>,
  ): ResultAsync<boolean, FactoryBatchesError> =>
    ResultAsync.fromPromise(
      db
        .update(factoryBatchAttempts)
        .set(set)
        .where(and(eq(factoryBatchAttempts.id, id), eq(factoryBatchAttempts.state, 'testing')))
        .returning({ id: factoryBatchAttempts.id }),
      storage,
    ).map((moved) => moved.length > 0);

  return {
    /**
     * Start a batch for the repository's base branch; null when another one
     * is active there (the unique index refused it).
     */
    start(input: StartBatchInput): ResultAsync<FactoryBatch | null, FactoryBatchesError> {
      const id = deps.newId();
      const now = stamp();
      const row: BatchRow = {
        id,
        repo: input.repo,
        baseBranch: input.baseBranch,
        state: 'building',
        attempt: 1,
        leaderRunId: input.leaderRunId,
        members: JSON.stringify(input.members),
        baseSha: null,
        stagingBranch: `factory/staging/${id}`,
        queueBranch: `factory/queue/${id}`,
        queueSha: null,
        result: null,
        createdAt: now,
        updatedAt: now,
        endedAt: null,
      };
      return ResultAsync.fromPromise(
        db
          .insert(factoryBatches)
          .values(row)
          .onConflictDoNothing()
          .returning({ id: factoryBatches.id }),
        storage,
      ).map((inserted) => (inserted.length > 0 ? toBatch(row) : null));
    },

    /** Move a batch along `transition`, only from its legal states; whether it moved. */
    move(
      id: string,
      transition: FactoryBatchTransition,
      changes: BatchChanges = {},
    ): ResultAsync<boolean, FactoryBatchesError> {
      const { from, to } = BATCH_TRANSITIONS[transition];
      return ResultAsync.fromPromise(
        db
          .update(factoryBatches)
          .set(columns(to, changes))
          .where(and(eq(factoryBatches.id, id), inArray(factoryBatches.state, [...from])))
          .returning({ id: factoryBatches.id }),
        storage,
      ).map((moved) => moved.length > 0);
    },

    /**
     * Build the batch again (the base moved, a member left or changed): back
     * to `building` with the next attempt number, from a state CI was testing.
     */
    rebuild(id: string, members: FactoryBatchMember[]): ResultAsync<boolean, FactoryBatchesError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryBatches)
          .set({
            state: 'building',
            attempt: sql`${factoryBatches.attempt} + 1`,
            members: JSON.stringify(members),
            queueSha: null,
            updatedAt: stamp(),
          })
          .where(
            and(
              eq(factoryBatches.id, id),
              inArray(factoryBatches.state, ['building', 'testing', 'retesting']),
            ),
          )
          .returning({ id: factoryBatches.id }),
        storage,
      ).map((moved) => moved.length > 0);
    },

    get(id: string): ResultAsync<FactoryBatch | null, FactoryBatchesError> {
      return ResultAsync.fromPromise(
        db.select().from(factoryBatches).where(eq(factoryBatches.id, id)).limit(1),
        storage,
      ).map((rows) => (rows[0] ? toBatch(rows[0]) : null));
    },

    /** The batch that has not ended on the repository's base branch, if any. */
    active(
      repo: string,
      baseBranch: string,
    ): ResultAsync<FactoryBatch | null, FactoryBatchesError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryBatches)
          .where(
            and(
              eq(factoryBatches.repo, repo),
              eq(factoryBatches.baseBranch, baseBranch),
              isNull(factoryBatches.endedAt),
            ),
          )
          .limit(1),
        storage,
      ).map((rows) => (rows[0] ? toBatch(rows[0]) : null));
    },

    /** Test `members` (run ids) of a red batch apart, on `branch`. */
    addAttempt(
      batchId: string,
      members: string[],
      branch: string,
    ): ResultAsync<FactoryBatchAttempt, FactoryBatchesError> {
      const row: AttemptRow = {
        id: deps.newId(),
        batchId,
        members: JSON.stringify(members),
        branch,
        sha: null,
        state: 'testing',
        result: null,
        createdAt: stamp(),
        endedAt: null,
      };
      return ResultAsync.fromPromise(db.insert(factoryBatchAttempts).values(row), storage).map(() =>
        toAttempt(row),
      );
    },

    /** Record the commit an attempt tests, while it is testing. */
    attemptSha(id: string, sha: string): ResultAsync<boolean, FactoryBatchesError> {
      return writeTesting(id, { sha });
    },

    /** End an attempt that is testing, with the checks a red one broke; whether it was. */
    endAttempt(
      id: string,
      state: Exclude<FactoryBatchAttemptState, 'testing'>,
      result?: FailingCheck[],
    ): ResultAsync<boolean, FactoryBatchesError> {
      const set: Partial<AttemptRow> = { state, endedAt: stamp() };
      if (result !== undefined) set.result = JSON.stringify(result);
      return writeTesting(id, set);
    },

    attemptsOf(batchId: string): ResultAsync<FactoryBatchAttempt[], FactoryBatchesError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryBatchAttempts)
          .where(eq(factoryBatchAttempts.batchId, batchId))
          .orderBy(asc(factoryBatchAttempts.createdAt)),
        storage,
      ).map((rows) => rows.map(toAttempt));
    },

    /**
     * Whether run `runId` was isolated as the cause of a red batch at commit
     * `sha` (a batch it was tested in at that head named it a culprit).
     */
    culpritAt(repo: string, runId: string, sha: string): ResultAsync<boolean, FactoryBatchesError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryBatches)
          .where(
            and(
              eq(factoryBatches.repo, repo),
              isNotNull(factoryBatches.result),
              sql`${factoryBatches.result} like ${`%${runId}%`}`,
            ),
          ),
        storage,
      ).map((rows) =>
        rows
          .map(toBatch)
          .some(
            (batch) =>
              (batch.result?.culprits.includes(runId) ?? false) &&
              batch.members.some((member) => member.runId === runId && member.headSha === sha),
          ),
      );
    },

    /**
     * How long CI took on the repository's queue branches: the last `limit`
     * attempts that reached a verdict (green or red), newest first, in ms.
     */
    ciDurations(repo: string, limit = 20): ResultAsync<number[], FactoryBatchesError> {
      return ResultAsync.fromPromise(
        db
          .select({
            createdAt: factoryBatchAttempts.createdAt,
            endedAt: factoryBatchAttempts.endedAt,
          })
          .from(factoryBatchAttempts)
          .innerJoin(factoryBatches, eq(factoryBatches.id, factoryBatchAttempts.batchId))
          .where(
            and(
              eq(factoryBatches.repo, repo),
              inArray(factoryBatchAttempts.state, ['green', 'red']),
              isNotNull(factoryBatchAttempts.endedAt),
            ),
          )
          .orderBy(desc(factoryBatchAttempts.endedAt))
          .limit(limit),
        storage,
      ).map((rows) =>
        rows
          .map((row) => Date.parse(row.endedAt ?? '') - Date.parse(row.createdAt))
          .filter((ms) => Number.isFinite(ms) && ms >= 0),
      );
    },
  };
}
