/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * `factory_merge_checks` (openspec factory-outcomes-over-time, D5): the only
 * writer of a merged run's durability result. A watch is inserted once per run
 * (insert-if-absent), leaves `watching` once by compare-and-set
 * (`MERGE_CHECK_TRANSITIONS`, row count checked), and a final result is never
 * rewritten. Nothing here touches the run.
 */

import type {
  FactoryMergeCheck,
  FactoryMergeState,
} from '@funny/shared/contracts/factory-outcomes';
import { errorMessage } from '@funny/shared/errors';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import { okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryMergeChecks, factoryRuns } from '../../../db/schema.js';
import { prNumberOf } from '../host/index.js';
import {
  CHECK_INTERVAL_MS,
  MERGE_CHECK_TRANSITIONS,
  WATCH_MS,
  type FoundSignal,
} from './merge-durability.js';

export interface MergeChecksError {
  kind: 'storage';
  message: string;
}

const storage = (cause: unknown): MergeChecksError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

type Row = typeof factoryMergeChecks.$inferSelect;

/** A watched merge as the sweep reads it. */
export interface MergeCheckRow {
  runId: string;
  factoryId: string;
  state: FactoryMergeState;
  mergedAt: string;
  watchUntil: string;
  mergeSha: string | null;
  baseBranch: string | null;
  issueNumber: number | null;
  prNumber: number | null;
  signal: FoundSignal['signal'] | null;
  signalRef: string | null;
  signalAt: string | null;
  nextCheckAt: string;
}

const STATES: readonly FactoryMergeState[] = ['watching', 'held', 'regressed'];
const SIGNALS: ReadonlyArray<FoundSignal['signal']> = ['reverted', 'reopened', 'follow_up'];

function toCheck(row: Row): MergeCheckRow {
  return {
    runId: row.runId,
    factoryId: row.factoryId,
    state: STATES.find((state) => state === row.state) ?? 'watching',
    mergedAt: row.mergedAt,
    watchUntil: row.watchUntil,
    mergeSha: row.mergeSha ?? null,
    baseBranch: row.baseBranch ?? null,
    issueNumber: row.issueNumber ?? null,
    prNumber: row.prNumber ?? null,
    signal: SIGNALS.find((signal) => signal === row.signal) ?? null,
    signalRef: row.signalRef ?? null,
    signalAt: row.signalAt ?? null,
    nextCheckAt: row.nextCheckAt,
  };
}

/** A row as a reader sees it (the run view, the breakdown). */
export function mergeCheckView(row: MergeCheckRow): FactoryMergeCheck {
  return {
    state: row.state,
    mergedAt: row.mergedAt,
    watchUntil: row.watchUntil,
    signal: row.signal,
    signalRef: row.signalRef,
    signalAt: row.signalAt,
  };
}

const iso = (ms: number) => new Date(ms).toISOString();

export function createMergeChecksStore() {
  return {
    /**
     * Start a watch for every run of the factory that merged in the last 14
     * days and has none (`INSERT … ON CONFLICT DO NOTHING`): the merge code
     * stays untouched, a restart loses nothing, and the first sweep after
     * the deploy picks up the merges of the 14 days before. Resolves how
     * many watches it started.
     */
    startWatches(factoryId: string, now: number): ResultAsync<number, MergeChecksError> {
      return ResultAsync.fromPromise(
        (async () => {
          const merged = await db
            .select()
            .from(factoryRuns)
            .where(
              and(
                eq(factoryRuns.factoryId, factoryId),
                eq(factoryRuns.state, 'merged'),
                isNotNull(factoryRuns.completedAt),
                gte(factoryRuns.completedAt, iso(now - WATCH_MS)),
              ),
            );
          if (merged.length === 0) return 0;
          const watched = await db
            .select({ runId: factoryMergeChecks.runId })
            .from(factoryMergeChecks)
            .where(
              inArray(
                factoryMergeChecks.runId,
                merged.map((run) => run.id),
              ),
            );
          const known = new Set(watched.map((row) => row.runId));
          let started = 0;
          for (const run of merged) {
            if (known.has(run.id) || !run.completedAt) continue;
            const mergedAt = run.completedAt;
            const inserted = await db
              .insert(factoryMergeChecks)
              .values({
                runId: run.id,
                factoryId,
                state: 'watching',
                mergedAt,
                watchUntil: iso(Date.parse(mergedAt) + WATCH_MS),
                mergeSha: run.mergeSha ?? null,
                baseBranch: run.prBase ?? run.baseBranch ?? null,
                issueNumber: run.issueNumber > 0 ? run.issueNumber : null,
                prNumber: prNumberOf(run.prUrl),
                nextCheckAt: iso(now),
                createdAt: iso(now),
              })
              .onConflictDoNothing()
              .returning({ runId: factoryMergeChecks.runId });
            started += inserted.length;
          }
          return started;
        })(),
        storage,
      );
    },

    /** The factory's watches due for a check at `now`, oldest merge first. */
    due(factoryId: string, now: number): ResultAsync<MergeCheckRow[], MergeChecksError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryMergeChecks)
          .where(
            and(
              eq(factoryMergeChecks.factoryId, factoryId),
              eq(factoryMergeChecks.state, 'watching'),
              lte(factoryMergeChecks.nextCheckAt, iso(now)),
            ),
          )
          .orderBy(asc(factoryMergeChecks.mergedAt)),
        storage,
      ).map((rows) => rows.map(toCheck));
    },

    /**
     * Record a final result: `regressed` with its signal, or `held`. A
     * compare-and-set from `watching`: resolves false when another writer
     * recorded one first, and a final result is never rewritten.
     */
    finish(
      runId: string,
      result: { state: 'regressed'; signal: FoundSignal } | { state: 'held' },
      now: number,
    ): ResultAsync<boolean, MergeChecksError> {
      const signal = result.state === 'regressed' ? result.signal : null;
      return ResultAsync.fromPromise(
        db
          .update(factoryMergeChecks)
          .set({
            state: result.state,
            signal: signal?.signal ?? null,
            signalRef: signal?.ref ?? null,
            signalAt: signal?.at ?? null,
            checkedAt: iso(now),
          })
          .where(
            and(
              eq(factoryMergeChecks.runId, runId),
              inArray(factoryMergeChecks.state, [...MERGE_CHECK_TRANSITIONS[result.state]]),
            ),
          )
          .returning({ runId: factoryMergeChecks.runId }),
        storage,
      ).map((rows) => rows.length > 0);
    },

    /**
     * Keep the merge commit the host gave for a watch started without one
     * (the merge step stores none on the run). Written once, while watching.
     */
    noteMergeSha(runId: string, sha: string): ResultAsync<boolean, MergeChecksError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryMergeChecks)
          .set({ mergeSha: sha })
          .where(
            and(
              eq(factoryMergeChecks.runId, runId),
              eq(factoryMergeChecks.state, 'watching'),
              isNull(factoryMergeChecks.mergeSha),
            ),
          )
          .returning({ runId: factoryMergeChecks.runId }),
        storage,
      ).map((rows) => rows.length > 0);
    },

    /** No result yet (or the host did not answer): the next check is an hour on. */
    checkLater(runId: string, now: number): ResultAsync<boolean, MergeChecksError> {
      return ResultAsync.fromPromise(
        db
          .update(factoryMergeChecks)
          .set({ nextCheckAt: iso(now + CHECK_INTERVAL_MS), checkedAt: iso(now) })
          .where(and(eq(factoryMergeChecks.runId, runId), eq(factoryMergeChecks.state, 'watching')))
          .returning({ runId: factoryMergeChecks.runId }),
        storage,
      ).map((rows) => rows.length > 0);
    },

    /** The watches of `runIds`, by run id (a run never watched has none). */
    forRuns(runIds: readonly string[]): ResultAsync<Map<string, MergeCheckRow>, MergeChecksError> {
      if (runIds.length === 0) return okAsync(new Map());
      return ResultAsync.fromPromise(
        db
          .select()
          .from(factoryMergeChecks)
          .where(inArray(factoryMergeChecks.runId, [...runIds])),
        storage,
      ).map((rows) => new Map(rows.map((row) => [row.runId, toCheck(row)])));
    },
  };
}

export type MergeChecksStore = ReturnType<typeof createMergeChecksStore>;
