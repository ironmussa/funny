/**
 * Persistence of each thread's sandbox (change thread-sandboxes).
 *
 * State changes go through `transition`, which applies an event of the shared
 * sandbox machine (`@funny/shared/sandbox-machine`) as one conditional UPDATE:
 * the row only moves if its current state accepts the event. Concurrent
 * operations (a stop racing a delete, two wakes…) therefore cannot clobber
 * each other or make an illegal move. `update` never touches the state.
 *
 * A thread has one row, and each request for a sandbox is a new generation of
 * it. `put` records a request as one conditional write, so of several requests
 * (on any server) that read the same row only one is recorded; a write that
 * names its generation leaves the row of a newer request alone.
 */

import { errorMessage } from '@funny/shared/errors';
import {
  ACTIVE_SANDBOX_STATES,
  sandboxTransitionsFor,
  type SandboxEventType,
  type SandboxState,
} from '@funny/shared/sandbox-machine';
import { and, eq, gt, inArray, lte, notExists, notInArray, or } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { threadSandboxes, threads } from '../../db/schema.js';

export type ThreadSandboxRow = typeof threadSandboxes.$inferSelect;
export type ThreadSandboxState = SandboxState;

/** Columns besides the state and the key, which only `transition` / `put` set. */
export type ThreadSandboxPatch = Partial<Omit<ThreadSandboxRow, 'threadId' | 'state'>>;

export type TransitionOutcome =
  | { applied: true; state: ThreadSandboxState }
  /** The row was missing, in a state that does not accept the event, or did not meet the guard. */
  | { applied: false; current: ThreadSandboxState | null };

/**
 * Extra conditions the transition's UPDATE checks with the state. With
 * `generation`, the row moves only if it is still of that generation. With
 * `idleSince`, the row moves only if neither the sandbox nor its thread
 * changed after that time and the thread's agent is not active: an idle
 * stop judged earlier never stops a sandbox that came back into use.
 */
export interface TransitionGuard {
  idleSince?: string;
  generation?: number;
}

const ACTIVE_THREAD_STATUSES = ['pending', 'running', 'waiting'];

const ofGeneration = (threadId: string, generation: number | undefined) =>
  and(
    eq(threadSandboxes.threadId, threadId),
    generation === undefined ? undefined : eq(threadSandboxes.generation, generation),
  );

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
  /**
   * Record a request for a sandbox. `replaces` is the generation of the row the
   * caller read, or null when it read none: a stored row is replaced only if it
   * is still of that generation and not active. Yields whether it was recorded.
   */
  put(row: ThreadSandboxRow, replaces?: number | null): ResultAsync<boolean, string>;
  /** Apply a machine event, with the patch, only if the current state accepts it. */
  transition(
    threadId: string,
    event: SandboxEventType,
    patch?: ThreadSandboxPatch,
    guard?: TransitionGuard,
  ): ResultAsync<TransitionOutcome, string>;
  /** Note that a `running` sandbox is in use, so nothing takes it for idle. */
  noteUse(threadId: string): ResultAsync<void, string>;
  /**
   * Non-state columns (error, runner id, …), of the row of `generation` only
   * when one is given. Yields whether a row matched.
   */
  update(
    threadId: string,
    patch: ThreadSandboxPatch,
    generation?: number,
  ): ResultAsync<boolean, string>;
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

  put: (row, replaces = null) => {
    const { threadId: _key, ...columns } = row;
    const insert = db.insert(threadSandboxes).values(row);
    const write =
      replaces === null
        ? insert.onConflictDoNothing({ target: threadSandboxes.threadId })
        : insert.onConflictDoUpdate({
            target: threadSandboxes.threadId,
            set: columns,
            setWhere: and(
              eq(threadSandboxes.generation, replaces),
              notInArray(threadSandboxes.state, [...ACTIVE_SANDBOX_STATES]),
            ),
          });
    return ResultAsync.fromPromise(
      write.returning({ threadId: threadSandboxes.threadId }),
      message,
    ).map((rows) => rows.length > 0);
  },

  transition: (threadId, event, patch = {}, guard) => {
    const rule = sandboxTransitionsFor(event);
    if (!rule) return errAsync(`unknown sandbox event ${event}`);
    return ResultAsync.fromPromise(
      db
        .update(threadSandboxes)
        .set({ ...patch, state: rule.to, updatedAt: new Date().toISOString() })
        .where(
          and(
            ofGeneration(threadId, guard?.generation),
            inArray(threadSandboxes.state, rule.from),
            guard?.idleSince ? stillIdle(threadId, guard.idleSince) : undefined,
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

  update: (threadId, patch, generation) =>
    ResultAsync.fromPromise(
      db
        .update(threadSandboxes)
        .set({ ...patch, updatedAt: new Date().toISOString() })
        .where(ofGeneration(threadId, generation))
        .returning({ threadId: threadSandboxes.threadId }),
      message,
    ).map((rows) => rows.length > 0),

  remove: (threadId) =>
    ResultAsync.fromPromise(
      db.delete(threadSandboxes).where(eq(threadSandboxes.threadId, threadId)),
      message,
    ).map(() => undefined),
};
