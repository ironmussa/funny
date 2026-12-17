/**
 * @domain subdomain: Projects
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The `secret_requests` rows (openspec agent-secret-requests). Every state
 * change is a compare-and-set on the row's from-states, declared once in
 * `machine.ts`, so two writers change a request once.
 */
import {
  SECRET_FILE_TTL_MS,
  SECRET_REQUEST_STATES,
  type SecretRequestState,
} from '@funny/shared/contracts/secret-requests';
import { errorMessage } from '@funny/shared/errors';
import { and, count, desc, eq, gte, inArray, lte, ne, or } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import type { AppDatabase } from '../../db/index.js';
import { projectSecrets, secretRequests, threads } from '../../db/schema.js';
import { SECRET_REQUEST_TRANSITIONS, type SecretRequestEvent } from './machine.js';

export type SecretRequestRow = typeof secretRequests.$inferSelect;

type SecretRequestStoreError = { kind: 'storage'; message: string };

/** What a request's thread contributes to the decisions. */
export interface SecretRequestThread {
  id: string;
  userId: string;
  projectId: string | null;
  archived: number;
  readOnly: number;
  runtime: string;
}

const storage = (cause: unknown): SecretRequestStoreError => ({
  kind: 'storage',
  message: errorMessage(cause),
});

/** A stored state as the machine knows it; an unknown one reads as cancelled. */
export function storedState(value: string): SecretRequestState {
  return SECRET_REQUEST_STATES.find((state) => state === value) ?? 'cancelled';
}

export function createSecretRequestStore(deps: { db: AppDatabase; now: () => Date }) {
  const { db } = deps;
  const run = <T>(query: Promise<T>) => ResultAsync.fromPromise(query, storage);

  return {
    thread(threadId: string) {
      return run(
        db
          .select({
            id: threads.id,
            userId: threads.userId,
            projectId: threads.projectId,
            archived: threads.archived,
            readOnly: threads.readOnly,
            runtime: threads.runtime,
          })
          .from(threads)
          .where(eq(threads.id, threadId)),
      ).map((rows): SecretRequestThread | undefined => rows[0]);
    },

    request(threadId: string, requestId: string) {
      return run(
        db
          .select()
          .from(secretRequests)
          .where(and(eq(secretRequests.id, requestId), eq(secretRequests.threadId, threadId))),
      ).map((rows): SecretRequestRow | undefined => rows[0]);
    },

    insert(row: SecretRequestRow) {
      return run(db.insert(secretRequests).values(row)).map(() => row);
    },

    /** Move `id` by `event` if it is still in a from-state; the row after, or null. */
    transition(id: string, event: SecretRequestEvent, patch: Partial<SecretRequestRow> = {}) {
      const { from, to } = SECRET_REQUEST_TRANSITIONS[event];
      return run(
        db
          .update(secretRequests)
          .set({ ...patch, state: to })
          .where(and(eq(secretRequests.id, id), inArray(secretRequests.state, [...from])))
          .returning(),
      ).map((rows): SecretRequestRow | null => rows[0] ?? null);
    },

    /** The thread's pending request for `name` with this delivery, if the agent asked already. */
    pendingNamed(threadId: string, name: string, delivery: string) {
      return run(
        db
          .select()
          .from(secretRequests)
          .where(
            and(
              eq(secretRequests.threadId, threadId),
              eq(secretRequests.name, name),
              eq(secretRequests.delivery, delivery),
              eq(secretRequests.state, 'pending'),
            ),
          ),
      ).map((rows): SecretRequestRow | undefined => rows[0]);
    },

    /**
     * The thread's newest `file` answer for `name` whose file is still live:
     * answered and waiting for the runner (`saved`), or handed to it within
     * the file's lifetime (`delivered`).
     */
    liveFileNamed(threadId: string, name: string) {
      const since = new Date(deps.now().getTime() - SECRET_FILE_TTL_MS).toISOString();
      return run(
        db
          .select()
          .from(secretRequests)
          .where(
            and(
              eq(secretRequests.threadId, threadId),
              eq(secretRequests.name, name),
              eq(secretRequests.delivery, 'file'),
              or(
                and(eq(secretRequests.state, 'saved'), gte(secretRequests.answeredAt, since)),
                and(eq(secretRequests.state, 'delivered'), gte(secretRequests.deliveredAt, since)),
              ),
            ),
          )
          .orderBy(desc(secretRequests.answeredAt))
          .limit(1),
      ).map((rows): SecretRequestRow | undefined => rows[0]);
    },

    /**
     * Cancel the thread's other pending requests for `name`, whatever their
     * delivery: `latestId` replaces them. The rows cancelled.
     */
    cancelSiblings(threadId: string, name: string, latestId: string) {
      return run(
        db
          .update(secretRequests)
          .set({ state: 'cancelled' })
          .where(
            and(
              eq(secretRequests.threadId, threadId),
              eq(secretRequests.name, name),
              ne(secretRequests.id, latestId),
              eq(secretRequests.state, 'pending'),
            ),
          )
          .returning(),
      );
    },

    /** Give a still-pending request a new reason and expiry; the row after, or null. */
    renew(id: string, patch: { reason: string; expiresAt: string }) {
      return run(
        db
          .update(secretRequests)
          .set(patch)
          .where(and(eq(secretRequests.id, id), eq(secretRequests.state, 'pending')))
          .returning(),
      ).map((rows): SecretRequestRow | null => rows[0] ?? null);
    },

    countPending(threadId: string) {
      return run(
        db
          .select({ n: count() })
          .from(secretRequests)
          .where(and(eq(secretRequests.threadId, threadId), eq(secretRequests.state, 'pending'))),
      ).map((rows) => Number(rows[0]?.n ?? 0));
    },

    countSince(userId: string, since: string) {
      return run(
        db
          .select({ n: count() })
          .from(secretRequests)
          .where(and(eq(secretRequests.userId, userId), gte(secretRequests.createdAt, since))),
      ).map((rows) => Number(rows[0]?.n ?? 0));
    },

    /** Expire the pending requests whose time is up (all, or one thread's); the rows expired. */
    expireDue(threadId?: string) {
      const now = deps.now().toISOString();
      return run(
        db
          .update(secretRequests)
          .set({ state: 'expired' })
          .where(
            and(
              eq(secretRequests.state, 'pending'),
              lte(secretRequests.expiresAt, now),
              ...(threadId ? [eq(secretRequests.threadId, threadId)] : []),
            ),
          )
          .returning(),
      );
    },

    /** Wipe `file` answers no runner took within the file's lifetime. */
    wipeUntaken() {
      const cutoff = new Date(deps.now().getTime() - SECRET_FILE_TTL_MS).toISOString();
      return run(
        db
          .update(secretRequests)
          .set({ state: 'cancelled', ciphertext: null })
          .where(and(eq(secretRequests.state, 'saved'), lte(secretRequests.answeredAt, cutoff)))
          .returning({ id: secretRequests.id }),
      ).map((rows) => rows.length);
    },

    /** Cancel what a thread's requests still hold (archived or deleted). */
    cancelForThread(threadId: string) {
      return run(
        db
          .update(secretRequests)
          .set({ state: 'cancelled', ciphertext: null })
          .where(
            and(
              eq(secretRequests.threadId, threadId),
              inArray(secretRequests.state, [...SECRET_REQUEST_TRANSITIONS.cancel.from]),
            ),
          )
          .returning({ id: secretRequests.id }),
      ).map((rows) => rows.length);
    },

    /** The thread's answered `file` requests the runner has not taken. */
    savedFiles(threadId: string) {
      return run(
        db
          .select()
          .from(secretRequests)
          .where(
            and(
              eq(secretRequests.threadId, threadId),
              eq(secretRequests.state, 'saved'),
              eq(secretRequests.delivery, 'file'),
            ),
          ),
      );
    },

    /** Hand one saved value out: delivered and wiped in one write. False when another took it. */
    takeSaved(id: string) {
      return run(
        db
          .update(secretRequests)
          .set({ state: 'delivered', ciphertext: null, deliveredAt: deps.now().toISOString() })
          .where(and(eq(secretRequests.id, id), eq(secretRequests.state, 'saved')))
          .returning({ id: secretRequests.id }),
      ).map((rows) => rows.length > 0);
    },

    /** Whether `userId` already has a personal secret named `name` in the project. */
    hasPersonalSecret(projectId: string, userId: string, name: string) {
      return run(
        db
          .select({ id: projectSecrets.id })
          .from(projectSecrets)
          .where(
            and(
              eq(projectSecrets.projectId, projectId),
              eq(projectSecrets.scope, 'user'),
              eq(projectSecrets.userId, userId),
              eq(projectSecrets.name, name),
            ),
          ),
      ).map((rows) => rows.length > 0);
    },
  };
}

export type SecretRequestStore = ReturnType<typeof createSecretRequestStore>;
