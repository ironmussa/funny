/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * What happens to a thread-to-thread message after it is accepted (openspec
 * thread-to-thread-messages): the owner sends or discards a held one, and a
 * `delivering` one goes to the receiving thread as a follow-up signed as the
 * owner, on the receiver's own runner. A delivery that does not reach the
 * runner puts the message back on hold with the reason; it never goes to
 * another runner. Each message has one `thread.message` activity of the owner,
 * and the owner's browsers (never a sharee's) hear about held and decided
 * messages.
 */

import type { ThreadMessage, ThreadMessageDelivery } from '@funny/shared/contracts/thread-messages';
import { eq, inArray } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync, type Result } from 'neverthrow';

import type { AppDatabase } from '../../db/index.js';
import { threads } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import type { BrowserEvent } from '../runner-ports.js';
import type { FollowUpError } from '../thread-follow-ups.js';
import type { ThreadMessageError } from './thread-message-service.js';
import type {
  ThreadMessageRecord,
  ThreadMessageStore,
  ThreadMessageStoreError,
} from './thread-message-store.js';

/** The activity writes a message needs (`server-activities.ts`). */
export interface ThreadMessageActivities {
  /** Start the owner's activity for a message; resolves its id, or null when it was not recorded. */
  begin(spec: {
    userId: string;
    projectId: string | null;
    threadId: string;
    title: string;
    fromThreadId: string;
    toThreadId: string;
  }): Promise<string | null>;
  step(id: string, label: string): Promise<void>;
  succeed(id: string, step: string): Promise<void>;
  fail(id: string, error: string): Promise<void>;
}

export interface ThreadMessageDeliveryDeps {
  db: AppDatabase;
  store: ThreadMessageStore;
  activities: ThreadMessageActivities;
  /** Send a follow-up to `threadId` as `ownerId` on the thread's runner. */
  postFollowUp: (
    ownerId: string,
    threadId: string,
    body: { content: string; threadMessage: ThreadMessageDelivery },
  ) => Promise<Result<void, FollowUpError>>;
  /** Tell one user's browsers. */
  toUser: (userId: string, event: BrowserEvent) => void;
}

interface ThreadFacts {
  id: string;
  userId: string;
  title: string;
  projectId: string | null;
  archived: number;
}

const fromStore = (error: ThreadMessageStoreError): ThreadMessageError => error;

export function createThreadMessageDelivery(deps: ThreadMessageDeliveryDeps) {
  const threadsById = (ids: string[]): ResultAsync<Map<string, ThreadFacts>, ThreadMessageError> =>
    ResultAsync.fromPromise(
      deps.db
        .select({
          id: threads.id,
          userId: threads.userId,
          title: threads.title,
          projectId: threads.projectId,
          archived: threads.archived,
        })
        .from(threads)
        .where(inArray(threads.id, ids.length > 0 ? ids : [''])),
      (cause): ThreadMessageError => ({ kind: 'storage', message: String(cause) }),
    ).map((rows) => new Map(rows.map((row) => [row.id, row])));

  const view = (record: ThreadMessageRecord, fromTitle: string | null): ThreadMessage => ({
    id: record.id,
    fromThreadId: record.fromThreadId,
    fromTitle,
    toThreadId: record.toThreadId,
    content: record.content,
    state: record.state,
    failure: record.failure,
    createdAt: record.createdAt,
  });

  const announceHeld = (record: ThreadMessageRecord, fromTitle: string | null) =>
    deps.toUser(record.ownerId, {
      type: 'thread:message_held',
      threadId: record.toThreadId,
      data: { message: { ...view(record, fromTitle) } },
    });

  const announceDecided = (record: ThreadMessageRecord) =>
    deps.toUser(record.ownerId, {
      type: 'thread:message_decided',
      threadId: record.toThreadId,
      data: { messageId: record.id, state: record.state },
    });

  const activity = (record: ThreadMessageRecord, write: (id: string) => Promise<void>) =>
    record.activityId ? write(record.activityId) : Promise.resolve();

  /** Move a `delivering` message, or log that another request moved it first. */
  const settle = (
    record: ThreadMessageRecord,
    event: 'accepted' | 'deliveryFailed' | 'receiverGone',
    failure: string | null,
  ): ResultAsync<ThreadMessageRecord | null, ThreadMessageError> =>
    deps.store
      .transition(record.id, event, failure)
      .mapErr(fromStore)
      .map((moved) => {
        if (!moved) {
          log.warn('A thread message was moved while it was delivered', {
            namespace: 'thread-messages',
            messageId: record.id,
            event,
          });
        }
        return moved;
      });

  /**
   * Deliver a `delivering` message: delivered when the receiver's runner took
   * it, held again with the reason when it was not reached or refused it,
   * failed when the receiver is gone.
   */
  const deliver = (
    record: ThreadMessageRecord,
  ): ResultAsync<ThreadMessageRecord | null, ThreadMessageError> =>
    threadsById([record.fromThreadId, record.toThreadId]).andThen((found) => {
      const receiver = found.get(record.toThreadId);
      const fromTitle = found.get(record.fromThreadId)?.title ?? null;
      if (!receiver || receiver.archived || receiver.userId !== record.ownerId) {
        return settle(record, 'receiverGone', 'The thread was deleted or archived.').andThen(
          (moved) => {
            if (!moved) return okAsync(moved);
            announceDecided(moved);
            return ResultAsync.fromSafePromise(
              activity(moved, (id) =>
                deps.activities.fail(id, 'The receiving thread was deleted or archived.'),
              ),
            ).map(() => moved);
          },
        );
      }
      const sent = deps.postFollowUp(record.ownerId, record.toThreadId, {
        content: record.content,
        threadMessage: {
          id: record.id,
          fromThreadId: record.fromThreadId,
          fromTitle: fromTitle ?? record.fromThreadId,
          chainDepth: record.chainDepth,
        },
      });
      return ResultAsync.fromSafePromise(sent).andThen((result) => {
        if (result.isOk()) {
          return settle(record, 'accepted', null).andThen((moved) => {
            if (!moved) return okAsync(moved);
            announceDecided(moved);
            return ResultAsync.fromSafePromise(
              activity(moved, (id) => deps.activities.succeed(id, 'Delivered')),
            ).map(() => moved);
          });
        }
        const failure = `Not delivered: ${result.error.message}`;
        return settle(record, 'deliveryFailed', failure).andThen((moved) => {
          if (!moved) return okAsync(moved);
          announceHeld(moved, fromTitle);
          return ResultAsync.fromSafePromise(
            activity(moved, (id) => deps.activities.step(id, `Held: ${failure}`)),
          ).map(() => moved);
        });
      });
    });

  /** The message when it belongs to `toThreadId` of `ownerId`, else not found. */
  const ownMessage = (
    ownerId: string,
    toThreadId: string,
    messageId: string,
  ): ResultAsync<ThreadMessageRecord, ThreadMessageError> =>
    deps.store
      .get(messageId)
      .mapErr(fromStore)
      .andThen((record) =>
        record && record.ownerId === ownerId && record.toThreadId === toThreadId
          ? okAsync(record)
          : errAsync<ThreadMessageRecord, ThreadMessageError>({
              kind: 'not-found',
              message: 'Message not found',
            }),
      );

  const alreadyDecided = (record: ThreadMessageRecord): ThreadMessageError => ({
    kind: 'refused',
    message:
      record.state === 'discarded'
        ? 'The message was already discarded.'
        : 'The message was already sent.',
  });

  /**
   * The owner's decision on one of their held messages: `event` moves it from
   * `held` (a compare-and-set), then `after` runs on the moved message. One
   * already decided elsewhere is refused.
   */
  const decide = (
    ownerId: string,
    toThreadId: string,
    messageId: string,
    event: 'send' | 'discard',
    after: (moved: ThreadMessageRecord) => ResultAsync<ThreadMessage, ThreadMessageError>,
  ): ResultAsync<ThreadMessage, ThreadMessageError> =>
    ownMessage(ownerId, toThreadId, messageId).andThen((record) =>
      deps.store
        .transition(record.id, event)
        .mapErr(fromStore)
        .andThen((moved) => (moved ? after(moved) : errAsync(alreadyDecided(record)))),
    );

  return {
    deliver,

    /**
     * After a message is stored: its activity starts, and a held message is
     * shown to the owner while a direct one is delivered.
     */
    accepted(record: ThreadMessageRecord): ResultAsync<ThreadMessageRecord, ThreadMessageError> {
      return threadsById([record.fromThreadId, record.toThreadId]).andThen((found) => {
        const sender = found.get(record.fromThreadId);
        const receiver = found.get(record.toThreadId);
        const fromTitle = sender?.title ?? null;
        return ResultAsync.fromSafePromise(
          deps.activities.begin({
            userId: record.ownerId,
            projectId: receiver?.projectId ?? null,
            threadId: record.toThreadId,
            title: `Message from “${fromTitle ?? record.fromThreadId}” to “${receiver?.title ?? record.toThreadId}”`,
            fromThreadId: record.fromThreadId,
            toThreadId: record.toThreadId,
          }),
        ).andThen((activityId) => {
          const withActivity = { ...record, activityId };
          const remembered = activityId
            ? deps.store.setActivityId(record.id, activityId).mapErr(fromStore)
            : okAsync<void, ThreadMessageError>(undefined);
          return remembered.andThen(() => {
            if (record.state === 'held') {
              announceHeld(withActivity, fromTitle);
              return ResultAsync.fromSafePromise(
                activity(withActivity, (id) => deps.activities.step(id, 'Held for the owner')),
              ).map(() => withActivity);
            }
            // Delivered in the background: the agent is told it was sent.
            void deliver(withActivity).match(
              () => undefined,
              (error) =>
                log.warn('A thread message could not be delivered', {
                  namespace: 'thread-messages',
                  messageId: record.id,
                  error: error.message,
                }),
            );
            return okAsync(withActivity);
          });
        });
      });
    },

    /** The owner sends a held message. Two tabs: one delivers, the other is told it was sent. */
    release(
      ownerId: string,
      toThreadId: string,
      messageId: string,
    ): ResultAsync<ThreadMessage, ThreadMessageError> {
      return decide(ownerId, toThreadId, messageId, 'send', (moved) =>
        deliver(moved).andThen((settled) =>
          settled
            ? okAsync(view(settled, null))
            : deps.store
                .get(moved.id)
                .mapErr(fromStore)
                .map((now) => view(now ?? moved, null)),
        ),
      );
    },

    /** The owner discards a held message: it is never delivered. */
    discard(
      ownerId: string,
      toThreadId: string,
      messageId: string,
    ): ResultAsync<ThreadMessage, ThreadMessageError> {
      return decide(ownerId, toThreadId, messageId, 'discard', (moved) => {
        announceDecided(moved);
        return ResultAsync.fromSafePromise(
          activity(moved, (id) => deps.activities.succeed(id, 'Discarded by the owner')),
        ).map(() => view(moved, null));
      });
    },

    /** The owner's threads with a message waiting for them to send or discard. */
    heldThreadIds(ownerId: string): ResultAsync<string[], ThreadMessageError> {
      return deps.store.heldReceiverIds(ownerId).mapErr(fromStore);
    },

    /** The messages held for the owner's thread, with their senders' titles. */
    listHeld(
      ownerId: string,
      toThreadId: string,
    ): ResultAsync<ThreadMessage[], ThreadMessageError> {
      return deps.store
        .listHeld(ownerId, toThreadId)
        .mapErr(fromStore)
        .andThen((held) =>
          threadsById([...new Set(held.map((m) => m.fromThreadId))]).map((found) =>
            held.map((m) => view(m, found.get(m.fromThreadId)?.title ?? null)),
          ),
        );
    },

    /** Let the thread receive messages without holding them, or hold them again. */
    setDirect(threadId: string, direct: boolean): ResultAsync<void, ThreadMessageError> {
      return ResultAsync.fromPromise(
        deps.db
          .update(threads)
          .set({ acceptsThreadMessages: direct ? 1 : 0 })
          .where(eq(threads.id, threadId)),
        (cause): ThreadMessageError => ({ kind: 'storage', message: String(cause) }),
      ).map(() => undefined);
    },
  };
}

export type ThreadMessageDeliveryService = ReturnType<typeof createThreadMessageDelivery>;
