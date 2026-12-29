/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The `thread_spawn_requests` rows and their state machine (openspec
 * spawn-thread-on-another-runner). This file is their only writer, and every
 * move is a compare-and-set on the event's from-states:
 *
 *   pending  ──approve──▶ starting ──start──▶ started
 *   starting ──reopen───▶ pending     (nothing started: the owner may try again)
 *   starting ──interrupt▶ failed      (the server stopped before it knew)
 *   failed   ──start────▶ started     (a slow start that ended after all)
 *   pending  ──decline──▶ declined
 *   pending  ──expire───▶ expired
 *   pending  ──cancel───▶ cancelled   (the asking thread was archived or deleted)
 */

import {
  SPAWN_REQUEST_STATES,
  type SpawnRequestState,
} from '@funny/shared/contracts/spawn-requests';
import { and, count, eq, gte, inArray, lte, type SQL } from 'drizzle-orm';

import type { AppDatabase } from '../../db/index.js';
import { threadSpawnRequests as table } from '../../db/schema.js';

export type SpawnRequestRow = typeof table.$inferSelect;

const SPAWN_REQUEST_TRANSITIONS = {
  approve: { from: ['pending'], to: 'starting' },
  start: { from: ['starting', 'failed'], to: 'started' },
  reopen: { from: ['starting'], to: 'pending' },
  interrupt: { from: ['starting'], to: 'failed' },
  decline: { from: ['pending'], to: 'declined' },
  expire: { from: ['pending'], to: 'expired' },
  cancel: { from: ['pending'], to: 'cancelled' },
} as const satisfies Record<string, { from: readonly SpawnRequestState[]; to: SpawnRequestState }>;

type SpawnRequestEvent = keyof typeof SPAWN_REQUEST_TRANSITIONS;

/** A stored state as the machine knows it; an unknown one reads as cancelled. */
export function storedSpawnRequestState(value: string): SpawnRequestState {
  return SPAWN_REQUEST_STATES.find((state) => state === value) ?? 'cancelled';
}

export function createSpawnRequestStore(db: AppDatabase) {
  /** Move every row `where` matches that is in one of `event`'s from-states; the rows moved. */
  const move = (
    event: SpawnRequestEvent,
    where: SQL | undefined,
    patch: Partial<SpawnRequestRow> = {},
  ): Promise<SpawnRequestRow[]> => {
    const { from, to } = SPAWN_REQUEST_TRANSITIONS[event];
    return db
      .update(table)
      .set({ ...patch, state: to })
      .where(and(inArray(table.state, [...from]), where))
      .returning();
  };

  const total = async (where: SQL | undefined): Promise<number> => {
    const [row] = await db.select({ n: count() }).from(table).where(where);
    return Number(row?.n ?? 0);
  };

  return {
    async insert(row: SpawnRequestRow): Promise<void> {
      await db.insert(table).values(row);
    },
    async find(threadId: string, id: string): Promise<SpawnRequestRow | null> {
      const [row] = await db
        .select()
        .from(table)
        .where(and(eq(table.id, id), eq(table.threadId, threadId)));
      return row ?? null;
    },
    pendingOf(threadId: string): Promise<SpawnRequestRow[]> {
      return db
        .select()
        .from(table)
        .where(and(eq(table.threadId, threadId), eq(table.state, 'pending')));
    },
    createdSince(userId: string, sinceIso: string): Promise<number> {
      return total(and(eq(table.userId, userId), gte(table.createdAt, sinceIso)));
    },
    /** Move one request; the row after, or null when it was no longer in a from-state. */
    async moveOne(
      id: string,
      event: SpawnRequestEvent,
      patch: Partial<SpawnRequestRow> = {},
    ): Promise<SpawnRequestRow | null> {
      const [row] = await move(event, eq(table.id, id), patch);
      return row ?? null;
    },
    expireDue(nowIso: string): Promise<SpawnRequestRow[]> {
      return move('expire', lte(table.expiresAt, nowIso));
    },
    /** Requests approved before `beforeIso` whose start nobody finished. */
    interruptStale(beforeIso: string): Promise<SpawnRequestRow[]> {
      return move('interrupt', lte(table.answeredAt, beforeIso));
    },
    async cancelForThread(threadId: string): Promise<void> {
      await move('cancel', eq(table.threadId, threadId));
    },
  };
}
