/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Persistent store for `factory_scores` with atomic claim per (run, scorer)
 * so concurrent server instances start at most one scoring thread (openspec
 * factory-definition-and-measurement, D5).
 */

import { randomUUID } from 'node:crypto';

import type {
  FactoryScoreRecord,
  FactoryScoreState,
} from '@funny/shared/contracts/factory-scorers';
import { errorMessage } from '@funny/shared/errors';
import { and, eq, gte, inArray, ne } from 'drizzle-orm';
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
    createdAt: row.createdAt,
    scoredAt: row.scoredAt ?? null,
  };
}

export function createFactoryScoresRepository(
  deps: { newId?: () => string; now?: () => Date } = {},
) {
  const newId = deps.newId ?? randomUUID;
  const now = deps.now ?? (() => new Date());

  const updateByRunAndScorer = (
    runId: string,
    scorerName: string,
    patch: Partial<typeof factoryScores.$inferInsert>,
  ): ResultAsync<void, FactoryScoreStoreError> =>
    ResultAsync.fromPromise(
      db
        .update(factoryScores)
        .set({ ...patch, scoredAt: now().toISOString() })
        .where(and(eq(factoryScores.runId, runId), eq(factoryScores.scorerName, scorerName))),
      storage,
    ).map(() => undefined);

  return {
    /**
     * Atomically claim `(runId, scorerName)` via `ON CONFLICT DO NOTHING`.
     * Returns `true` only to the single winner that inserted the row.
     */
    claim(input: {
      runId: string;
      factoryId: string;
      scorerName: string;
      scorerCommit: string | null;
    }): ResultAsync<boolean, FactoryScoreStoreError> {
      return ResultAsync.fromPromise(
        db
          .insert(factoryScores)
          .values({
            id: newId(),
            runId: input.runId,
            factoryId: input.factoryId,
            scorerName: input.scorerName,
            scorerCommit: input.scorerCommit,
            state: 'claimed',
            createdAt: now().toISOString(),
          })
          .onConflictDoNothing()
          .returning({ id: factoryScores.id }),
        storage,
      ).map((rows) => rows.length > 0);
    },

    recordScore(input: {
      runId: string;
      scorerName: string;
      label: string;
      score: number;
      passed: boolean;
      rationale: string;
      threadId: string | null;
    }): ResultAsync<void, FactoryScoreStoreError> {
      return updateByRunAndScorer(input.runId, input.scorerName, {
        state: 'scored',
        label: input.label,
        score: Math.round(input.score),
        passed: input.passed ? 1 : 0,
        rationale: input.rationale,
        threadId: input.threadId,
      });
    },

    recordFailed(input: {
      runId: string;
      scorerName: string;
      rationale: string;
      threadId: string | null;
    }): ResultAsync<void, FactoryScoreStoreError> {
      return updateByRunAndScorer(input.runId, input.scorerName, {
        state: 'failed',
        rationale: input.rationale,
        threadId: input.threadId,
      });
    },

    recordNotSampled(input: {
      runId: string;
      factoryId: string;
      scorerName: string;
      scorerCommit: string | null;
    }): ResultAsync<void, FactoryScoreStoreError> {
      return ResultAsync.fromPromise(
        db
          .insert(factoryScores)
          .values({
            id: newId(),
            runId: input.runId,
            factoryId: input.factoryId,
            scorerName: input.scorerName,
            scorerCommit: input.scorerCommit,
            state: 'not_sampled',
            createdAt: now().toISOString(),
          })
          .onConflictDoNothing(),
        storage,
      ).map(() => undefined);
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
