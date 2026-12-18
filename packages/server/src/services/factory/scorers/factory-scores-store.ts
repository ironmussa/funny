/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Persistent store for `factory_scores` with an atomic claim per (run,
 * scorer, graded outcome), so concurrent server instances start at most one
 * scoring thread for it (openspec factory-definition-and-measurement, D5;
 * factory-outcomes-over-time, D7/D8). The scoring thread's id is stored on its
 * claim as soon as it starts, so a restarted server adopts it.
 */

import { randomUUID } from 'node:crypto';

import {
  FACTORY_SCORED_OUTCOMES,
  type FactoryScoredOutcome,
  type FactoryScoreRecord,
  type FactoryScoreState,
} from '@funny/shared/contracts/factory-scorers';
import { errorMessage } from '@funny/shared/errors';
import { and, asc, eq, gte, inArray, ne } from 'drizzle-orm';
import { okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryScores } from '../../../db/schema.js';

export interface FactoryScoreStoreError {
  kind: 'storage';
  message: string;
}

type Row = typeof factoryScores.$inferSelect;

const storage = (cause: unknown): FactoryScoreStoreError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

function stateOf(raw: string): FactoryScoreState {
  if (raw === 'scored' || raw === 'failed' || raw === 'not_sampled') return raw;
  return 'claimed';
}

function gradedStateOf(raw: string | null | undefined): FactoryScoredOutcome {
  return FACTORY_SCORED_OUTCOMES.find((outcome) => outcome === raw) ?? 'merged';
}

function toView(row: Row): FactoryScoreRecord {
  return {
    id: row.id,
    runId: row.runId,
    factoryId: row.factoryId,
    scorerName: row.scorerName,
    scorerCommit: row.scorerCommit ?? null,
    state: stateOf(row.state),
    label: row.label ?? null,
    score: row.score ?? null,
    passed: row.passed === null ? null : row.passed === 1,
    rationale: row.rationale ?? null,
    threadId: row.threadId ?? null,
    gradedState: gradedStateOf(row.gradedState),
    createdAt: row.createdAt,
    scoredAt: row.scoredAt ?? null,
  };
}

/** What a claim names: one scorer's grade of one outcome of one run. */
interface ScoreKey {
  runId: string;
  scorerName: string;
  /** The outcome graded; `merged` when not given (benchmark trials). */
  gradedState?: FactoryScoredOutcome;
}

const keyOf = (key: ScoreKey) =>
  and(
    eq(factoryScores.runId, key.runId),
    eq(factoryScores.scorerName, key.scorerName),
    eq(factoryScores.gradedState, key.gradedState ?? 'merged'),
  );

export function createFactoryScoresRepository(
  deps: { newId?: () => string; now?: () => Date } = {},
) {
  const newId = deps.newId ?? randomUUID;
  const now = deps.now ?? (() => new Date());

  /** Settle a claimed score: written only while it is still `claimed` (a compare-and-set). */
  const settle = (
    key: ScoreKey,
    patch: Partial<typeof factoryScores.$inferInsert>,
  ): ResultAsync<boolean, FactoryScoreStoreError> =>
    ResultAsync.fromPromise(
      db
        .update(factoryScores)
        .set({ ...patch, scoredAt: now().toISOString() })
        .where(and(keyOf(key), eq(factoryScores.state, 'claimed')))
        .returning({ id: factoryScores.id }),
      storage,
    ).map((rows) => rows.length > 0);

  const insert = (
    input: ScoreKey & { factoryId: string; scorerCommit: string | null },
    state: FactoryScoreState,
  ) =>
    ResultAsync.fromPromise(
      db
        .insert(factoryScores)
        .values({
          id: newId(),
          runId: input.runId,
          factoryId: input.factoryId,
          scorerName: input.scorerName,
          scorerCommit: input.scorerCommit,
          gradedState: input.gradedState ?? 'merged',
          state,
          createdAt: now().toISOString(),
        })
        .onConflictDoNothing()
        .returning({ id: factoryScores.id }),
      storage,
    ).map((rows) => rows.length > 0);

  return {
    /**
     * Atomically claim `(runId, scorerName, gradedState)` via `ON CONFLICT DO
     * NOTHING`. Returns `true` only to the single winner that inserted the row.
     */
    claim(
      input: ScoreKey & { factoryId: string; scorerCommit: string | null },
    ): ResultAsync<boolean, FactoryScoreStoreError> {
      return insert(input, 'claimed');
    },

    /** The scoring thread a claim started, stored at once so a restart adopts it. */
    attachThread(key: ScoreKey, threadId: string): ResultAsync<boolean, FactoryScoreStoreError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryScores)
          .set({ threadId })
          .where(and(keyOf(key), eq(factoryScores.state, 'claimed')))
          .returning({ id: factoryScores.id }),
        storage,
      ).map((rows) => rows.length > 0);
    },

    recordScore(
      input: ScoreKey & {
        label: string;
        score: number;
        passed: boolean;
        rationale: string;
        threadId: string | null;
      },
    ): ResultAsync<boolean, FactoryScoreStoreError> {
      return settle(input, {
        state: 'scored',
        label: input.label,
        score: Math.round(input.score),
        passed: input.passed ? 1 : 0,
        rationale: input.rationale,
        threadId: input.threadId,
      });
    },

    /** A scoring thread that could not start or did not answer: never retried for that key. */
    recordFailed(
      input: ScoreKey & { rationale: string; threadId: string | null },
    ): ResultAsync<boolean, FactoryScoreStoreError> {
      return settle(input, {
        state: 'failed',
        rationale: input.rationale,
        threadId: input.threadId,
      });
    },

    recordNotSampled(
      input: ScoreKey & { factoryId: string; scorerCommit: string | null },
    ): ResultAsync<boolean, FactoryScoreStoreError> {
      return insert(input, 'not_sampled');
    },

    /** The factory's claims still waiting for their thread's answer, oldest first. */
    claimedOf(factoryId: string): ResultAsync<FactoryScoreRecord[], FactoryScoreStoreError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryScores)
          .where(and(eq(factoryScores.factoryId, factoryId), eq(factoryScores.state, 'claimed')))
          .orderBy(asc(factoryScores.createdAt)),
        storage,
      ).map((rows) => rows.map(toView));
    },

    countClaimedSince(
      factoryId: string,
      sinceIso: string,
    ): ResultAsync<number, FactoryScoreStoreError> {
      return ResultAsync.fromPromise(
        db
          .select({ id: factoryScores.id })
          .from(factoryScores)
          .where(
            and(
              eq(factoryScores.factoryId, factoryId),
              gte(factoryScores.createdAt, sinceIso),
              ne(factoryScores.state, 'not_sampled'),
            ),
          ),
        storage,
      ).map((rows) => rows.length);
    },

    listForRuns(
      runIds: readonly string[],
    ): ResultAsync<Map<string, FactoryScoreRecord[]>, FactoryScoreStoreError> {
      if (runIds.length === 0) return okAsync(new Map());
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryScores)
          .where(inArray(factoryScores.runId, [...runIds])),
        storage,
      ).map((rows) => {
        const byRun = new Map<string, FactoryScoreRecord[]>();
        for (const row of rows) {
          const list = byRun.get(row.runId) ?? [];
          list.push(toView(row));
          byRun.set(row.runId, list);
        }
        return byRun;
      });
    },
  };
}
