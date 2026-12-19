/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * A thread's subscription to its owner's factory runs (openspec
 * project-orchestrator-tools, D7): one row per thread in `factory_run_wakes`,
 * the only writer. A wake is claimed before it is delivered, with a
 * compare-and-set on the stored cursor and wakes left, so two server processes
 * never deliver one twice; a delivery that failed puts the claim back.
 *
 * | From                | Event                    | To                               |
 * |---------------------|--------------------------|----------------------------------|
 * | (any, or none)      | subscribe                | a new row (replaces the old)     |
 * | cursor c, wakes n   | a wake is claimed        | cursor c', seen', wakes n - 1    |
 * | cursor c', n - 1    | its delivery failed      | cursor c, seen, wakes n          |
 * | cursor c, wakes n   | no event, states changed | cursor c, seen', wakes n         |
 * | cursor c, wakes n   | ended or unsubscribed    | deleted                          |
 */

import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, eq } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../../db/index.js';
import { factoryRunWakes } from '../../../db/schema.js';

export type RunWakesError = { kind: 'storage'; message: string };

/** A subscription as the wake phase reads it. */
export interface RunWakeSubscription {
  threadId: string;
  userId: string;
  projectId: string;
  factoryId: string;
  /** The runs it covers, or null for every run of the factory. */
  runIds: string[] | null;
  cursor: string;
  /** Each covered run's last state key seen. */
  seen: Record<string, string>;
  wakesLeft: number;
  expiresAt: string;
  createdAt: string;
}

/** Where a subscription stands: what a claim compares. */
export interface RunWakeVersion {
  cursor: string;
  wakesLeft: number;
}

type Row = typeof factoryRunWakes.$inferSelect;

const storage = (cause: unknown): RunWakesError => ({
  kind: 'storage',
  message: errorMessage(cause),
});
const seenSchema = z.record(z.string(), z.string());
const runIdsSchema = z.array(z.string());

function toSubscription(row: Row): RunWakeSubscription {
  const seen = parseStoredJson(seenSchema, row.seen, 'run wake seen');
  const runIds = row.runIds ? parseStoredJson(runIdsSchema, row.runIds, 'run wake runs') : null;
  return {
    threadId: row.threadId,
    userId: row.userId,
    projectId: row.projectId,
    factoryId: row.factoryId,
    runIds: runIds ? (runIds.ok ? runIds.value : []) : null,
    cursor: row.cursor,
    seen: seen.ok ? seen.value : {},
    wakesLeft: row.wakesLeft,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

const atVersion = (threadId: string, version: RunWakeVersion) =>
  and(
    eq(factoryRunWakes.threadId, threadId),
    eq(factoryRunWakes.cursor, version.cursor),
    eq(factoryRunWakes.wakesLeft, version.wakesLeft),
  );

export function createRunWakesRepository() {
  const write = (
    threadId: string,
    from: RunWakeVersion,
    to: RunWakeVersion & { seen: Record<string, string> },
  ): ResultAsync<boolean, RunWakesError> =>
    ResultAsync.fromPromise(
      db
        .update(factoryRunWakes)
        .set({ cursor: to.cursor, wakesLeft: to.wakesLeft, seen: JSON.stringify(to.seen) })
        .where(atVersion(threadId, from))
        .returning({ threadId: factoryRunWakes.threadId }),
      storage,
    ).map((rows) => rows.length > 0);

  return {
    /** Subscribes the thread, replacing any subscription it had. */
    subscribe(
      subscription: Omit<RunWakeSubscription, 'createdAt'>,
    ): ResultAsync<RunWakeSubscription, RunWakesError> {
      const row: Row = {
        threadId: subscription.threadId,
        userId: subscription.userId,
        projectId: subscription.projectId,
        factoryId: subscription.factoryId,
        runIds: subscription.runIds ? JSON.stringify(subscription.runIds) : null,
        cursor: subscription.cursor,
        seen: JSON.stringify(subscription.seen),
        wakesLeft: subscription.wakesLeft,
        expiresAt: subscription.expiresAt,
        createdAt: new Date().toISOString(),
      };
      return ResultAsync.fromPromise(
        db.transaction(async (tx) => {
          await tx.delete(factoryRunWakes).where(eq(factoryRunWakes.threadId, row.threadId));
          await tx.insert(factoryRunWakes).values(row);
        }),
        storage,
      ).map(() => toSubscription(row));
    },

    get(threadId: string): ResultAsync<RunWakeSubscription | null, RunWakesError> {
      return ResultAsync.fromPromise(
        db.select().from(factoryRunWakes).where(eq(factoryRunWakes.threadId, threadId)),
        storage,
      ).map(([row]) => (row ? toSubscription(row) : null));
    },

    /** A factory's subscriptions. */
    forFactory(factoryId: string): ResultAsync<RunWakeSubscription[], RunWakesError> {
      return ResultAsync.fromPromise(
        db.select().from(factoryRunWakes).where(eq(factoryRunWakes.factoryId, factoryId)),
        storage,
      ).map((rows) => rows.map(toSubscription));
    },

    /** Claims a wake: true when this process won and must deliver it. */
    claim: write,

    /** Puts a claim back after a failed delivery (from the claimed version to the old one). */
    unclaim: write,

    /** Ends the subscription, at the version it was read at (unsubscribe passes none). */
    end(threadId: string, version?: RunWakeVersion): ResultAsync<boolean, RunWakesError> {
      return ResultAsync.fromPromise(
        db
          .delete(factoryRunWakes)
          .where(version ? atVersion(threadId, version) : eq(factoryRunWakes.threadId, threadId))
          .returning({ threadId: factoryRunWakes.threadId }),
        storage,
      ).map((rows) => rows.length > 0);
    },
  };
}

export type RunWakesRepository = ReturnType<typeof createRunWakesRepository>;
