/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The threads waiting for a machine of a sandbox connection, and how fast it
 * starts them (openspec factory-sandbox-capacity). The one writer of
 * `sandbox_queue` and `sandbox_capacity`, and the only code that gives a place.
 *
 * A place is not a row of its own: the machines in use are the connection's
 * `thread_sandboxes` in a state that has one, so nothing can keep a place its
 * sandbox no longer needs. Counting them and moving the next sandbox into such
 * a state is one step (`withKeyedLock`), so two servers never give the same one.
 */

import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { PLACE_SANDBOX_STATES } from '@funny/shared/sandbox-machine';
import { and, asc, count, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../db/index.js';
import { withKeyedLock } from '../../db/keyed-lock.js';
import {
  infraConnections,
  sandboxCapacity,
  sandboxQueue,
  threads,
  threadSandboxes,
} from '../../db/schema.js';
import {
  DEFAULT_STARTS_PER_MINUTE,
  hasRoom,
  holdAfterRefusal,
  paceAfterStart,
  rankOfCreate,
  rankOfServerWake,
  SANDBOX_RANKS,
  startSpacingMs,
  type StartRefusalFacts,
} from './sandbox-capacity.js';
import type { SandboxLaunchRequest } from './sandbox-launch.js';
import type { SandboxMessageBody } from './sandbox-thread.js';
import { sqlThreadSandboxStore } from './thread-sandbox-store.js';

/** What waits with a thread, kept until its machine is up. */
export interface SandboxQueuePayload {
  /** `create`: what to provision. */
  launch?: SandboxLaunchRequest;
  /** The agent cannot resume its session: it was on a machine that is gone. */
  newSession?: boolean;
  /** No message comes with it: the thread waits, ready, for its first one. */
  held?: boolean;
  /** The message the server already saved in the conversation (the last one, when several were joined). */
  message?: SandboxMessageBody;
  /** Messages the runner saves itself (the factory's, another thread's), in order. */
  others?: SandboxMessageBody[];
}

export interface SandboxQueueEntry {
  threadId: string;
  connectionId: string;
  userId: string;
  kind: 'create' | 'wake';
  rank: number;
  queuedAt: string;
  payload: SandboxQueuePayload;
}

/** Why nothing starts now. */
type SandboxHold =
  /** No machine is free, by the owner's maximum. */
  | { kind: 'full' }
  /** Nothing starts before `until`: the pace, or what the provider asked for. */
  | { kind: 'later'; until: number };

type SandboxClaim =
  | { kind: 'granted'; entry: SandboxQueueEntry }
  | SandboxHold
  /** Nothing waits that could start. */
  | { kind: 'idle' }
  /** The connection was removed. */
  | { kind: 'no-connection' };

type WakeClaim = { kind: 'granted' } | SandboxHold | { kind: 'not-stopped' };

type Row = typeof sandboxQueue.$inferSelect;
type CapacityRow = typeof sandboxCapacity.$inferSelect;

const payloadSchema = z.object({}).passthrough();

function toEntry(row: Row): SandboxQueueEntry {
  const parsed = parseStoredJson(payloadSchema, row.payload, 'sandbox queue payload');
  return {
    ...row,
    // SAFETY: written only by this module's `enqueue`, with one of the two kinds.
    kind: row.kind as SandboxQueueEntry['kind'],
    // SAFETY: written only by this module, from a SandboxQueuePayload; the runner validates each message.
    payload: (parsed.ok ? parsed.value : {}) as SandboxQueuePayload,
  };
}

const lockKey = (connectionId: string) => `sandbox-places:${connectionId}`;
const run = <T>(work: () => Promise<T>): ResultAsync<T, string> =>
  ResultAsync.fromPromise(work(), errorMessage);

const joinText = (a: string, b: string) => [a, b].filter(Boolean).join('\n\n');

/** Two saved messages as one: the agent reads both, and the conversation keeps each. */
function joinMessages(first: SandboxMessageBody, last: SandboxMessageBody): SandboxMessageBody {
  const joined: SandboxMessageBody = {
    ...first,
    ...last,
    content: joinText(first.content, last.content),
  };
  for (const key of ['images', 'fileReferences', 'symbolReferences'] as const) {
    const all = [first[key], last[key]].flatMap((list) => (Array.isArray(list) ? list : []));
    if (all.length > 0) joined[key] = all;
  }
  return joined;
}

function mergePayload(
  current: SandboxQueuePayload,
  added: SandboxQueuePayload,
): SandboxQueuePayload {
  const message =
    current.message && added.message
      ? joinMessages(current.message, added.message)
      : (added.message ?? current.message);
  const others = [...(current.others ?? []), ...(added.others ?? [])];
  return {
    ...current,
    ...(added.launch ? { launch: added.launch, newSession: added.newSession } : null),
    ...(message ? { message } : null),
    ...(others.length > 0 ? { others } : null),
  };
}

/** A waiting sandbox a place would start now: one not made yet, or one that sleeps. */
const startable = or(
  and(eq(sandboxQueue.kind, 'create'), eq(threadSandboxes.state, 'queued')),
  and(eq(sandboxQueue.kind, 'wake'), eq(threadSandboxes.state, 'stopped')),
);

/** Machines of the connection: in use, being made, or dead and not freed yet. */
async function machinesInUse(connectionId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(threadSandboxes)
    .where(
      and(
        eq(threadSandboxes.connectionId, connectionId),
        or(
          inArray(threadSandboxes.state, [...PLACE_SANDBOX_STATES]),
          and(eq(threadSandboxes.state, 'failed'), isNotNull(threadSandboxes.sandboxId)),
        ),
      ),
    );
  return Number(row?.n ?? 0);
}

async function capacityOf(connectionId: string, now: number): Promise<CapacityRow> {
  const [row] = await db
    .select()
    .from(sandboxCapacity)
    .where(eq(sandboxCapacity.connectionId, connectionId));
  const at = new Date(now).toISOString();
  return (
    row ?? {
      connectionId,
      startsPerMinute: DEFAULT_STARTS_PER_MINUTE,
      paceChangedAt: at,
      nextStartAt: at,
      blockedUntil: null,
      blockedBy: null,
      blockedReason: null,
    }
  );
}

async function saveCapacity(row: CapacityRow): Promise<void> {
  const { connectionId: _key, ...columns } = row;
  await db
    .insert(sandboxCapacity)
    .values(row)
    .onConflictDoUpdate({ target: sandboxCapacity.connectionId, set: columns });
}

/** Whether a start of `rank` is held now, and by what. Call with the lock held. */
async function holdOf(
  connection: { id: string; maxMachines: number | null },
  capacity: CapacityRow,
  rank: number,
  now: number,
): Promise<SandboxHold | null> {
  const blockedUntil = capacity.blockedUntil ? Date.parse(capacity.blockedUntil) : 0;
  const until = Math.max(blockedUntil, Date.parse(capacity.nextStartAt));
  const used = await machinesInUse(connection.id);
  if (!hasRoom({ used, max: connection.maxMachines, rank })) return { kind: 'full' };
  // The provider said it is full: a machine of ours that stops makes room there too.
  if (blockedUntil > now && capacity.blockedBy === 'full') return { kind: 'full' };
  return until > now ? { kind: 'later', until } : null;
}

/** Count a start against the pace. Call with the lock held. */
async function spendStart(capacity: CapacityRow, now: number): Promise<void> {
  const sinceChange = now - Date.parse(capacity.paceChangedAt);
  const startsPerMinute = paceAfterStart(capacity.startsPerMinute, sinceChange);
  await saveCapacity({
    ...capacity,
    startsPerMinute,
    paceChangedAt:
      startsPerMinute === capacity.startsPerMinute
        ? capacity.paceChangedAt
        : new Date(now).toISOString(),
    nextStartAt: new Date(now + startSpacingMs(startsPerMinute)).toISOString(),
    blockedUntil: null,
    blockedBy: null,
    blockedReason: null,
  });
}

const connectionRow = async (connectionId: string) => {
  const [row] = await db
    .select({ id: infraConnections.id, maxMachines: infraConnections.maxMachines })
    .from(infraConnections)
    .where(eq(infraConnections.id, connectionId));
  return row ?? null;
};

/** Move the sandbox into a state that holds a machine; false when it already left. */
async function occupy(threadId: string, event: 'START' | 'RESUME'): Promise<boolean> {
  const moved = await sqlThreadSandboxStore.transition(threadId, event, { error: null });
  if (moved.isErr()) throw new Error(moved.error);
  return moved.value.applied;
}

/** Give the next place of the connection, if there is one. */
function claimNext(connectionId: string, now: number): ResultAsync<SandboxClaim, string> {
  return run(() =>
    withKeyedLock(lockKey(connectionId), async (): Promise<SandboxClaim> => {
      const [head] = await db
        .select({ entry: sandboxQueue })
        .from(sandboxQueue)
        .innerJoin(threadSandboxes, eq(threadSandboxes.threadId, sandboxQueue.threadId))
        .where(and(eq(sandboxQueue.connectionId, connectionId), startable))
        .orderBy(asc(sandboxQueue.rank), asc(sandboxQueue.queuedAt), asc(sandboxQueue.threadId))
        .limit(1);
      const connection = await connectionRow(connectionId);
      if (!connection) return { kind: 'no-connection' };
      if (!head) return { kind: 'idle' };
      const entry = toEntry(head.entry);
      const capacity = await capacityOf(connectionId, now);
      const hold = await holdOf(connection, capacity, entry.rank, now);
      if (hold) return hold;
      const event = entry.kind === 'create' ? 'START' : 'RESUME';
      // It moved between the read and here (its thread was deleted): the next pass takes another.
      if (!(await occupy(entry.threadId, event))) return { kind: 'later', until: now + 1_000 };
      await spendStart(capacity, now);
      return { kind: 'granted', entry };
    }),
  );
}

/** Give a place to a stopped sandbox someone uses now, unless other work goes first. */
function claimWake(
  threadId: string,
  connectionId: string,
  rank: number,
  now: number,
): ResultAsync<WakeClaim, string> {
  return run(() =>
    withKeyedLock(lockKey(connectionId), async (): Promise<WakeClaim> => {
      const connection = await connectionRow(connectionId);
      // Without its connection the wake fails with that reason, not here.
      const capacity = await capacityOf(connectionId, now);
      const [ahead] = await db
        .select({ threadId: sandboxQueue.threadId })
        .from(sandboxQueue)
        .innerJoin(threadSandboxes, eq(threadSandboxes.threadId, sandboxQueue.threadId))
        .where(
          and(
            eq(sandboxQueue.connectionId, connectionId),
            lte(sandboxQueue.rank, rank),
            ne(sandboxQueue.threadId, threadId),
            startable,
          ),
        )
        .limit(1);
      if (ahead) return { kind: 'full' };
      const hold = connection ? await holdOf(connection, capacity, rank, now) : null;
      if (hold) return hold;
      if (!(await occupy(threadId, 'RESUME'))) return { kind: 'not-stopped' };
      await spendStart(capacity, now);
      return { kind: 'granted' };
    }),
  );
}

interface EnqueueInput {
  threadId: string;
  connectionId: string;
  userId: string;
  kind: SandboxQueueEntry['kind'];
  payload: SandboxQueuePayload;
  /** A person wrote it, so it goes first; otherwise the thread decides. */
  fromPerson?: boolean;
  now?: number;
}

/** The rank of a thread's start. */
async function rankFor(input: Pick<EnqueueInput, 'threadId' | 'kind' | 'fromPerson'>) {
  if (input.fromPerson) return SANDBOX_RANKS.person;
  const [thread] = await db
    .select({
      title: threads.title,
      source: threads.source,
      parentThreadId: threads.parentThreadId,
    })
    .from(threads)
    .where(eq(threads.id, input.threadId));
  if (!thread) return SANDBOX_RANKS.person;
  return input.kind === 'create' ? rankOfCreate(thread) : rankOfServerWake(thread);
}

/**
 * Put a thread in line, or add to what already waits with it: it keeps its
 * time, and the better of the two ranks.
 */
function enqueue(input: EnqueueInput): ResultAsync<void, string> {
  return run(() =>
    withKeyedLock(lockKey(input.connectionId), async () => {
      const rank = await rankFor(input);
      const [current] = await db
        .select()
        .from(sandboxQueue)
        .where(eq(sandboxQueue.threadId, input.threadId));
      if (current) {
        const payload = mergePayload(toEntry(current).payload, input.payload);
        await db
          .update(sandboxQueue)
          .set({
            payload: JSON.stringify(payload),
            rank: Math.min(rank, current.rank),
            // A create replaces a wake of a machine that is gone, never the other way round.
            ...(input.kind === 'create'
              ? { kind: 'create', connectionId: input.connectionId }
              : null),
          })
          .where(eq(sandboxQueue.threadId, input.threadId));
        return;
      }
      await db.insert(sandboxQueue).values({
        threadId: input.threadId,
        connectionId: input.connectionId,
        userId: input.userId,
        kind: input.kind,
        rank,
        payload: JSON.stringify(input.payload),
        queuedAt: new Date(input.now ?? Date.now()).toISOString(),
      });
    }),
  );
}

/** Take a thread out of the line: only one caller gets the entry, and with it the message. */
function take(threadId: string): ResultAsync<SandboxQueueEntry | null, string> {
  return run(async () => {
    const [row] = await db
      .delete(sandboxQueue)
      .where(eq(sandboxQueue.threadId, threadId))
      .returning();
    return row ? toEntry(row) : null;
  });
}

/** The provider refused a start: hold the connection. Yields until when, and why. */
function hold(
  connectionId: string,
  refusal: StartRefusalFacts & { message: string },
  now: number,
): ResultAsync<{ until: number }, string> {
  return run(() =>
    withKeyedLock(lockKey(connectionId), async () => {
      const capacity = await capacityOf(connectionId, now);
      const already = capacity.blockedUntil ? Date.parse(capacity.blockedUntil) : 0;
      const next = holdAfterRefusal(refusal, capacity.startsPerMinute);
      const until = now + next.waitMs;
      // Starts already on their way are refused together: the pace falls once.
      const startsPerMinute =
        already > now && capacity.blockedBy === 'pace'
          ? capacity.startsPerMinute
          : next.startsPerMinute;
      if (already >= until && capacity.blockedBy === 'pace') {
        await saveCapacity({ ...capacity, startsPerMinute });
        return { until: already };
      }
      await saveCapacity({
        ...capacity,
        startsPerMinute,
        paceChangedAt:
          startsPerMinute === capacity.startsPerMinute
            ? capacity.paceChangedAt
            : new Date(now).toISOString(),
        blockedUntil: new Date(until).toISOString(),
        blockedBy: next.blockedBy,
        blockedReason: refusal.message,
      });
      return { until };
    }),
  );
}

/** One of the connection's machines stopped: a plan that was full has room. */
const machineFreed = (connectionId: string): ResultAsync<void, string> =>
  run(async () => {
    await db
      .update(sandboxCapacity)
      .set({ blockedUntil: null, blockedBy: null, blockedReason: null })
      .where(
        and(eq(sandboxCapacity.connectionId, connectionId), eq(sandboxCapacity.blockedBy, 'full')),
      );
  });

export interface WaitingSandbox extends SandboxQueueEntry {
  /** Null: the thread has no sandbox row. */
  state: string | null;
  sandboxUpdatedAt: string | null;
  error: string | null;
  threadExists: boolean;
}

/** Everything in line, with where its sandbox stands. */
const list = (connectionId?: string): ResultAsync<WaitingSandbox[], string> =>
  run(async () => {
    const rows = await db
      .select({
        entry: sandboxQueue,
        state: threadSandboxes.state,
        sandboxUpdatedAt: threadSandboxes.updatedAt,
        error: threadSandboxes.error,
        threadRef: threads.id,
      })
      .from(sandboxQueue)
      .leftJoin(threadSandboxes, eq(threadSandboxes.threadId, sandboxQueue.threadId))
      .leftJoin(threads, eq(threads.id, sandboxQueue.threadId))
      .where(connectionId ? eq(sandboxQueue.connectionId, connectionId) : sql`1 = 1`)
      .orderBy(asc(sandboxQueue.rank), asc(sandboxQueue.queuedAt));
    return rows.map(({ entry, threadRef, ...rest }) => ({
      ...toEntry(entry),
      ...rest,
      threadExists: threadRef !== null,
    }));
  });

/** Sandboxes that say they wait and are in no line: a server died between the two writes. */
const strays = (olderThan: string): ResultAsync<string[], string> =>
  run(async () => {
    const rows = await db
      .select({ threadId: threadSandboxes.threadId })
      .from(threadSandboxes)
      .leftJoin(sandboxQueue, eq(sandboxQueue.threadId, threadSandboxes.threadId))
      .where(
        and(
          eq(threadSandboxes.state, 'queued'),
          isNull(sandboxQueue.threadId),
          lte(threadSandboxes.updatedAt, olderThan),
        ),
      );
    return rows.map((row) => row.threadId);
  });

/** Whether the thread waits for a machine, with any message it was sent. */
export async function sandboxInLine(threadId: string): Promise<boolean> {
  const [row] = await db
    .select({ threadId: sandboxQueue.threadId })
    .from(sandboxQueue)
    .where(eq(sandboxQueue.threadId, threadId));
  return Boolean(row);
}

export const sandboxQueueStore = {
  enqueue,
  take,
  claimNext,
  claimWake,
  hold,
  machineFreed,
  list,
  strays,
  /** The rank a wake would have: a person's, or the server's for this thread. */
  wakeRank: (threadId: string, fromPerson: boolean): ResultAsync<number, string> =>
    run(() => rankFor({ threadId, kind: 'wake', fromPerson })),
};

export type SandboxQueue = typeof sandboxQueueStore;
