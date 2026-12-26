/**
 * Persistence of each thread's sandbox (change thread-sandboxes).
 *
 * State changes go through `transition`, which applies an event of the shared
 * sandbox machine (`@funny/shared/sandbox-machine`) as one conditional UPDATE:
 * the row only moves if its current state accepts the event. Concurrent
 * operations (a stop racing a delete, two wakes…) therefore cannot clobber
 * each other or make an illegal move. `update` never touches the state.
 */

import { errorMessage } from '@funny/shared/errors';
import {
  sandboxTransitionsFor,
  type SandboxEventType,
  type SandboxState,
} from '@funny/shared/sandbox-machine';
import { and, eq, gt, inArray, lte, notExists, or } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { threadSandboxes, threads } from '../../db/schema.js';

export type ThreadSandboxRow = typeof threadSandboxes.$inferSelect;
export type ThreadSandboxState = SandboxState;

/** Columns besides the state and the key, which only `transition` / `put` set. */
export type ThreadSandboxPatch = Partial<Omit<ThreadSandboxRow, 'threadId' | 'state'>>;

export type TransitionOutcome =
  | { applied: true; state: ThreadSandboxState }
  /** The row was missing or in a state that does not accept the event. */
  | { applied: false; current: ThreadSandboxState | null };

/**
 * An extra condition the transition's UPDATE checks with the state. With
 * `idleSince`, the row moves only if neither the sandbox nor its thread
 * changed after that time and the thread's agent is not active: an idle
 * stop judged earlier never stops a sandbox that came back into use.
 */
export interface TransitionGuard {
  idleSince: string;
}

const ACTIVE_THREAD_STATUSES = ['pending', 'running', 'waiting'];

const stillIdle = (threadId: string, idleSince: string) =>
  and(
    lte(threadSandboxes.updatedAt, idleSince),
    notExists(
      db
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(
            eq(threads.id, threadId),
            or(inArray(threads.status, ACTIVE_THREAD_STATUSES), gt(threads.updatedAt, idleSince)),
          ),
        ),
    ),
  );

export interface ThreadSandboxStore {
  get(threadId: string): ResultAsync<ThreadSandboxRow | null, string>;
  /** Insert or replace the thread's row (a re-provision starts a new generation). */
  put(row: ThreadSandboxRow): ResultAsync<void, string>;
  /** Apply a machine event, with the patch, only if the current state accepts it. */
  transition(
    threadId: string,
    event: SandboxEventType,
    patch?: ThreadSandboxPatch,
    guard?: TransitionGuard,
  ): ResultAsync<TransitionOutcome, string>;
  /** Note that a `running` sandbox is in use, so nothing takes it for idle. */
  noteUse(threadId: string): ResultAsync<void, string>;
  /** Non-state columns (error, runner id, …). */
  update(threadId: string, patch: ThreadSandboxPatch): ResultAsync<void, string>;
  remove(threadId: string): ResultAsync<void, string>;
}

const message = errorMessage;

const get = (threadId: string) =>
  ResultAsync.fromPromise(
    db.select().from(threadSandboxes).where(eq(threadSandboxes.threadId, threadId)),
    message,
  ).map(([row]) => row ?? null);

/** The variant of a thread's sandbox as stored, or null when it has none. */
export const sandboxVariantOfThread = (threadId: string): ResultAsync<string | null, string> =>
  get(threadId).map((row) => row?.variant ?? null);

export const sqlThreadSandboxStore: ThreadSandboxStore = {
  get,

  put: (row) =>
    ResultAsync.fromPromise(
      (async () => {
        await db.delete(threadSandboxes).where(eq(threadSandboxes.threadId, row.threadId));
        await db.insert(threadSandboxes).values(row);
      })(),
      message,
    ),

  transition: (threadId, event, patch = {}, guard) => {
    const rule = sandboxTransitionsFor(event);
    if (!rule) return errAsync(`unknown sandbox event ${event}`);
    return ResultAsync.fromPromise(
      db
        .update(threadSandboxes)
        .set({ ...patch, state: rule.to, updatedAt: new Date().toISOString() })
        .where(
          and(
            eq(threadSandboxes.threadId, threadId),
            inArray(threadSandboxes.state, rule.from),
            guard ? stillIdle(threadId, guard.idleSince) : undefined,
          ),
        )
        .returning({ threadId: threadSandboxes.threadId }),
      message,
    ).andThen((rows) =>
      rows.length > 0
        ? okAsync<TransitionOutcome, string>({ applied: true, state: rule.to })
        : get(threadId).map((row): TransitionOutcome => ({
            applied: false,
            // SAFETY: thread_sandboxes.state is written only by the store's put ('queued') and transition (a machine rule's target).
            current: (row?.state as ThreadSandboxState | undefined) ?? null,
          })),
    );
  },

  noteUse: (threadId) =>
    ResultAsync.fromPromise(
      db
        .update(threadSandboxes)
        .set({ updatedAt: new Date().toISOString() })
        .where(and(eq(threadSandboxes.threadId, threadId), eq(threadSandboxes.state, 'running'))),
      message,
    ).map(() => undefined),

  update: (threadId, patch) =>
    ResultAsync.fromPromise(
      db
        .update(threadSandboxes)
        .set({ ...patch, updatedAt: new Date().toISOString() })
        .where(eq(threadSandboxes.threadId, threadId)),
      message,
    ).map(() => undefined),

  remove: (threadId) =>
    ResultAsync.fromPromise(
      db.delete(threadSandboxes).where(eq(threadSandboxes.threadId, threadId)),
      message,
    ).map(() => undefined),
};
