/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: application
 *
 * Stored messages between two threads of one owner (openspec
 * thread-to-thread-messages). A state machine with compare-and-set writers:
 *
 *   (new) ──▶ held ──send──▶ delivering ──accepted──▶ delivered
 *   (new) ──────────────────▶ delivering ──failed────▶ held (failure kept)
 *             held ──discard──▶ discarded   delivering ──gone──▶ failed
 *
 * Every move is computed from the stored state by `nextThreadMessageState` and
 * written with `UPDATE … WHERE state = <from>`, so two tabs sending the same
 * held message deliver it once.
 */

import {
  THREAD_MESSAGE_STATES,
  type ThreadMessageState,
} from '@funny/shared/contracts/thread-messages';
import { errorMessage } from '@funny/shared/errors';
import { and, asc, count, eq, gte } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import type { AppDatabase } from '../../db/index.js';
import { threadMessages } from '../../db/schema.js';

/** What moves a stored message, and from which state to which. */
export const THREAD_MESSAGE_TRANSITIONS = {
  send: { from: 'held', to: 'delivering' },
  discard: { from: 'held', to: 'discarded' },
  accepted: { from: 'delivering', to: 'delivered' },
  deliveryFailed: { from: 'delivering', to: 'held' },
  receiverGone: { from: 'delivering', to: 'failed' },
} as const satisfies Record<string, { from: ThreadMessageState; to: ThreadMessageState }>;

export type ThreadMessageEvent = keyof typeof THREAD_MESSAGE_TRANSITIONS;

/** Where `event` takes a message stored in `from`, or null when it may not. */
export function nextThreadMessageState(
  from: ThreadMessageState,
  event: ThreadMessageEvent,
): ThreadMessageState | null {
  const transition = THREAD_MESSAGE_TRANSITIONS[event];
  return transition.from === from ? transition.to : null;
}

export type ThreadMessageStoreError = { kind: 'storage'; message: string };

export interface ThreadMessageRecord {
  id: string;
  ownerId: string;
  fromThreadId: string;
  toThreadId: string;
  content: string;
  chainDepth: number;
  state: ThreadMessageState;
  failure: string | null;
  createdAt: string;
  decidedAt: string | null;
  deliveredAt: string | null;
  activityId: string | null;
}

type Row = typeof threadMessages.$inferSelect;

const storage = (cause: unknown): ThreadMessageStoreError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

const toRecord = (row: Row): ThreadMessageRecord => ({
  ...row,
  // An unknown stored state is treated as ended: nothing moves it.
  state: THREAD_MESSAGE_STATES.find((state) => state === row.state) ?? 'failed',
});

export function createThreadMessageStore(
  db: AppDatabase,
  deps: { newId: () => string; now: () => Date } = {
    newId: () => crypto.randomUUID(),
    now: () => new Date(),
  },
) {
  const get = (id: string): ResultAsync<ThreadMessageRecord | null, ThreadMessageStoreError> =>
    ResultAsync.fromPromise(
      db.select().from(threadMessages).where(eq(threadMessages.id, id)),
      storage,
    ).map((rows) => (rows[0] ? toRecord(rows[0]) : null));

  return {
    get,

    /** Store a new message, `held` or `delivering`. */
    insert(input: {
      ownerId: string;
      fromThreadId: string;
      toThreadId: string;
      content: string;
      chainDepth: number;
      state: 'held' | 'delivering';
    }): ResultAsync<ThreadMessageRecord, ThreadMessageStoreError> {
      const row: Row = {
        ...input,
        id: deps.newId(),
        failure: null,
        createdAt: deps.now().toISOString(),
        decidedAt: null,
        deliveredAt: null,
        activityId: null,
      };
      return ResultAsync.fromPromise(db.insert(threadMessages).values(row), storage).map(() =>
        toRecord(row),
      );
    },

    /**
     * Apply `event` to the message if it is still in the event's from-state.
     * Resolves the message in its new state, or null when it was not there
     * (another request moved it first, or it does not exist).
     */
    transition(
      id: string,
      event: ThreadMessageEvent,
      failure: string | null = null,
    ): ResultAsync<ThreadMessageRecord | null, ThreadMessageStoreError> {
      const { from, to } = THREAD_MESSAGE_TRANSITIONS[event];
      const now = deps.now().toISOString();
      const patch: Partial<Row> = { state: to, failure };
      if (event === 'send' || event === 'discard') patch.decidedAt = now;
      if (event === 'accepted') patch.deliveredAt = now;
      return ResultAsync.fromPromise(
        db
          .update(threadMessages)
          .set(patch)
          .where(and(eq(threadMessages.id, id), eq(threadMessages.state, from)))
          .returning(),
        storage,
      ).map((rows) => (rows[0] ? toRecord(rows[0]) : null));
    },

    /** Remember the activity that follows the message. */
    setActivityId(id: string, activityId: string): ResultAsync<void, ThreadMessageStoreError> {
      return ResultAsync.fromPromise(
        db.update(threadMessages).set({ activityId }).where(eq(threadMessages.id, id)),
        storage,
      ).map(() => undefined);
    },

    /** Forget the messages of a deleted thread: a later thread may get its id. */
    deleteForReceiver(toThreadId: string): ResultAsync<void, ThreadMessageStoreError> {
      return ResultAsync.fromPromise(
        db.delete(threadMessages).where(eq(threadMessages.toThreadId, toThreadId)),
        storage,
      ).map(() => undefined);
    },

    /** The messages held for the owner's thread, oldest first. */
    listHeld(
      ownerId: string,
      toThreadId: string,
    ): ResultAsync<ThreadMessageRecord[], ThreadMessageStoreError> {
      return ResultAsync.fromPromise(
        db
          .select()
          .from(threadMessages)
          .where(
            and(
              eq(threadMessages.ownerId, ownerId),
              eq(threadMessages.toThreadId, toThreadId),
              eq(threadMessages.state, 'held'),
            ),
          )
          .orderBy(asc(threadMessages.createdAt)),
        storage,
      ).map((rows) => rows.map(toRecord));
    },

    /** The owner's threads that have a held message (each once). */
    heldReceiverIds(ownerId: string): ResultAsync<string[], ThreadMessageStoreError> {
      return ResultAsync.fromPromise(
        db
          .selectDistinct({ toThreadId: threadMessages.toThreadId })
          .from(threadMessages)
          .where(and(eq(threadMessages.ownerId, ownerId), eq(threadMessages.state, 'held'))),
        storage,
      ).map((rows) => rows.map((row) => row.toThreadId));
    },

    /** How many messages the sender stored since `since` (ISO). */
    countSentSince(
      fromThreadId: string,
      since: string,
    ): ResultAsync<number, ThreadMessageStoreError> {
      return ResultAsync.fromPromise(
        db
          .select({ n: count() })
          .from(threadMessages)
          .where(
            and(
              eq(threadMessages.fromThreadId, fromThreadId),
              gte(threadMessages.createdAt, since),
            ),
          ),
        storage,
      ).map((rows) => Number(rows[0]?.n ?? 0));
    },

    /** The oldest message the sender stored since `since`, to say when it may send again. */
    oldestSentSince(
      fromThreadId: string,
      since: string,
    ): ResultAsync<string | null, ThreadMessageStoreError> {
      return ResultAsync.fromPromise(
        db
          .select({ createdAt: threadMessages.createdAt })
          .from(threadMessages)
          .where(
            and(
              eq(threadMessages.fromThreadId, fromThreadId),
              gte(threadMessages.createdAt, since),
            ),
          )
          .orderBy(asc(threadMessages.createdAt))
          .limit(1),
        storage,
      ).map((rows) => rows[0]?.createdAt ?? null);
    },
  };
}

export type ThreadMessageStore = ReturnType<typeof createThreadMessageStore>;
