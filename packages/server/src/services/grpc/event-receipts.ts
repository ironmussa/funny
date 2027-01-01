import { and, eq, inArray, sql } from 'drizzle-orm';

import { db, dbAll, dbGet, dbRun, withDatabaseTransaction } from '../../db/index.js';
import { runnerEventReceipts } from '../../db/schema.js';
import { type EventReceipt, PendingReceipts } from './pending-receipts.js';

export interface EventScopeIdentity {
  threadId: string;
  executionId: string;
}

/**
 * `stored` is there while the receipt is not in the database yet, and settles with
 * the stored sequence. The runner deletes what is acknowledged, so an
 * acknowledgement waits for it. The events of one write share the same promise.
 */
export type EventAcceptance =
  | { kind: 'accepted'; highestContiguousSequence: bigint; stored?: Promise<bigint> }
  | { kind: 'duplicate'; highestContiguousSequence: bigint; stored?: Promise<bigint> }
  | { kind: 'out_of_order'; highestContiguousSequence: bigint };

export interface AcceptInput {
  runnerId: string;
  scope: EventScopeIdentity;
  sequence: bigint;
  /**
   * Whether `apply` writes to the database. Defaults to true. A non-durable
   * event (a transient chunk) whose `apply` writes nothing advances its receipt
   * in memory, and the receipt is stored a moment later with the others.
   */
  durable?: boolean;
}

export interface EventReceiptStore {
  highestAccepted(runnerId: string, executionId: string): Promise<bigint>;
  /** The receipt of each execution that has one; an execution with none is absent. */
  highestAcceptedMany(runnerId: string, executionIds: string[]): Promise<Map<string, bigint>>;
  accept(input: AcceptInput, apply: () => Promise<void>): Promise<EventAcceptance>;
  resynchronize(
    input: {
      runnerId: string;
      scope: EventScopeIdentity;
      missingThroughSequence: bigint;
    },
    apply: () => Promise<void>,
  ): Promise<bigint>;
  /** Store the receipts that only advanced in memory. */
  flush(): Promise<void>;
}

interface ReceiptRow {
  threadId: string;
  highestContiguousSequence: string;
}

/**
 * Resume cursors the server answers in one runner hello. The runner sends a
 * cursor only for an execution with events it has not seen acknowledged, so a
 * longer list is a runner from before that rule or a hostile one.
 */
const MAX_RESUME_EVENT_CURSORS = 10_000;

/** Executions per lookup query or receipts per write, under SQLite's bound-parameter limit. */
const RECEIPT_LOOKUP_BATCH = 500;

export interface EventResumeCursor {
  executionId: string;
  lastAcceptedSequence: bigint;
}

/**
 * The server's receipt for each execution the runner asks about in its hello.
 * A fixed number of queries whatever the count: one lookup per cursor kept the
 * server's event loop busy for minutes on a hello with 600,000 cursors, longer
 * than the runner waits, so the runner never connected.
 */
export async function resolveEventResumeCursors(
  receipts: Pick<EventReceiptStore, 'highestAcceptedMany'>,
  runnerId: string,
  requested: ReadonlyArray<{ executionId: string }>,
  limit = MAX_RESUME_EVENT_CURSORS,
): Promise<{ cursors: EventResumeCursor[]; dropped: number }> {
  const executionIds = [...new Set(requested.map((cursor) => cursor.executionId))];
  const answered = executionIds.slice(0, limit);
  const highest = await receipts.highestAcceptedMany(runnerId, answered);
  return {
    cursors: answered.map((executionId) => ({
      executionId,
      lastAcceptedSequence: highest.get(executionId) ?? 0n,
    })),
    dropped: executionIds.length - answered.length,
  };
}

/** The stored receipt, or the one still waiting to be stored when that is higher. */
function highestOf(
  record: Pick<ReceiptRow, 'highestContiguousSequence'> | null | undefined,
  pending: bigint,
): bigint {
  const stored = record ? BigInt(record.highestContiguousSequence) : 0n;
  return stored > pending ? stored : pending;
}

/** Upper bound on executions whose last receipt is kept in memory. */
const RECEIPT_CACHE_LIMIT = 10_000;

/**
 * Durable cumulative receipts for each runner event execution.
 *
 * A receipt is persisted before it is acknowledged, never after: the runner
 * trusts its own acknowledged cursor on reconnect and does not rewind to the
 * server's, so an acknowledged receipt lost in a crash would stall the execution
 * (every later event out of order). A receipt lost BEFORE its acknowledgement
 * only makes the runner send those events again.
 *
 * The last receipt of each execution is kept in memory. A transient event
 * advances that one and returns at once, so it is shown without waiting for the
 * disk; `PendingReceipts` stores the receipts in groups, and `stored` tells when.
 * An event that writes to the database keeps its transaction, with its receipt in
 * it. The memory is only correct with a single store instance per server, which
 * `createRunnerGrpcServer` provides, and the single-server deployment the server
 * assumes.
 */
export class SqlEventReceiptStore implements EventReceiptStore {
  private readonly database: any;
  private readonly transaction: <T>(work: () => Promise<T>) => Promise<T>;
  private readonly now: () => Date;
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly receipts = new Map<string, { threadId: string; highest: bigint }>();
  private readonly pending: PendingReceipts;

  constructor(
    options: {
      database?: any;
      transaction?: <T>(work: () => Promise<T>) => Promise<T>;
      now?: () => Date;
      /** How long a transient event's receipt waits to be written with others. */
      writeIntervalMs?: number;
    } = {},
  ) {
    this.database = options.database ?? db;
    this.transaction = options.transaction ?? withDatabaseTransaction;
    this.now = options.now ?? (() => new Date());
    this.pending = new PendingReceipts(
      (receipts) => this.persistAll(receipts),
      options.writeIntervalMs,
    );
  }

  flush(): Promise<void> {
    return this.pending.flush();
  }

  async highestAccepted(runnerId: string, executionId: string): Promise<bigint> {
    await this.flush();
    const record = await dbGet<Pick<ReceiptRow, 'highestContiguousSequence'>>(
      this.database
        .select({
          highestContiguousSequence: runnerEventReceipts.highestContiguousSequence,
        })
        .from(runnerEventReceipts)
        .where(
          and(
            eq(runnerEventReceipts.runnerId, runnerId),
            eq(runnerEventReceipts.executionId, executionId),
          ),
        ),
    );
    return record ? BigInt(record.highestContiguousSequence) : 0n;
  }

  async highestAcceptedMany(
    runnerId: string,
    executionIds: string[],
  ): Promise<Map<string, bigint>> {
    // A reconnecting runner resumes from these: the closer, the less it sends again.
    await this.flush();
    const highest = new Map<string, bigint>();
    for (let start = 0; start < executionIds.length; start += RECEIPT_LOOKUP_BATCH) {
      const rows = await dbAll<
        Pick<ReceiptRow, 'highestContiguousSequence'> & { executionId: string }
      >(
        this.database
          .select({
            executionId: runnerEventReceipts.executionId,
            highestContiguousSequence: runnerEventReceipts.highestContiguousSequence,
          })
          .from(runnerEventReceipts)
          .where(
            and(
              eq(runnerEventReceipts.runnerId, runnerId),
              inArray(
                runnerEventReceipts.executionId,
                executionIds.slice(start, start + RECEIPT_LOOKUP_BATCH),
              ),
            ),
          ),
      );
      for (const row of rows) highest.set(row.executionId, BigInt(row.highestContiguousSequence));
    }
    return highest;
  }

  async accept(input: AcceptInput, apply: () => Promise<void>): Promise<EventAcceptance> {
    const key = `${input.runnerId}\0${input.scope.executionId}`;
    return this.serialize(key, async () => {
      const cached = this.receipts.get(key);
      if (input.durable === false && cached && cached.threadId === input.scope.threadId) {
        return this.acceptTransient(key, input, cached.highest, apply);
      }
      const result = await this.pending.exclusively(
        key,
        (pending) => this.transaction(() => this.acceptOnce(input, pending, apply)),
        ({ highestContiguousSequence }) => highestContiguousSequence,
      );
      // `accepted` and `duplicate` mean the execution belongs to this thread
      // (another thread's execution is reported as out_of_order).
      if (result.kind !== 'out_of_order') {
        this.remember(key, input.scope.threadId, result.highestContiguousSequence);
      }
      return result.kind === 'duplicate' ? this.duplicate(key, result) : result;
    });
  }

  /** Another copy of an event is not acknowledged before the first one's receipt is stored. */
  private duplicate(
    key: string,
    { highestContiguousSequence }: { highestContiguousSequence: bigint },
  ): EventAcceptance {
    const stored = this.pending.stored(key);
    return { kind: 'duplicate', highestContiguousSequence, ...(stored && { stored }) };
  }

  /** Cache hit for an event whose `apply` writes nothing: its receipt is stored later. */
  private async acceptTransient(
    key: string,
    input: AcceptInput,
    highest: bigint,
    apply: () => Promise<void>,
  ): Promise<EventAcceptance> {
    if (input.sequence <= highest) {
      return this.duplicate(key, { highestContiguousSequence: highest });
    }
    if (input.sequence !== highest + 1n) {
      return { kind: 'out_of_order', highestContiguousSequence: highest };
    }
    await apply();
    this.remember(key, input.scope.threadId, input.sequence);
    const stored = this.pending.add(key, {
      runnerId: input.runnerId,
      threadId: input.scope.threadId,
      executionId: input.scope.executionId,
      highest: input.sequence,
    });
    return { kind: 'accepted', highestContiguousSequence: input.sequence, stored };
  }

  private remember(key: string, threadId: string, highest: bigint): void {
    this.receipts.delete(key);
    this.receipts.set(key, { threadId, highest });
    if (this.receipts.size > RECEIPT_CACHE_LIMIT) {
      const oldest = this.receipts.keys().next().value;
      if (oldest !== undefined) this.receipts.delete(oldest);
    }
  }

  private persist(runnerId: string, scope: EventScopeIdentity, sequence: bigint): Promise<void> {
    return this.persistAll([{ runnerId, ...scope, highest: sequence }]);
  }

  private async persistAll(receipts: EventReceipt[]): Promise<void> {
    const updatedAt = this.now().toISOString();
    for (let start = 0; start < receipts.length; start += RECEIPT_LOOKUP_BATCH) {
      const rows = receipts.slice(start, start + RECEIPT_LOOKUP_BATCH).map((receipt) => ({
        runnerId: receipt.runnerId,
        threadId: receipt.threadId,
        executionId: receipt.executionId,
        highestContiguousSequence: receipt.highest.toString(),
        updatedAt,
      }));
      await dbRun(
        this.database
          .insert(runnerEventReceipts)
          .values(rows)
          .onConflictDoUpdate({
            target: [runnerEventReceipts.runnerId, runnerEventReceipts.executionId],
            set: {
              highestContiguousSequence: sql`excluded.highest_contiguous_sequence`,
              updatedAt,
            },
          }),
      );
    }
  }

  async resynchronize(
    input: {
      runnerId: string;
      scope: EventScopeIdentity;
      missingThroughSequence: bigint;
    },
    apply: () => Promise<void>,
  ): Promise<bigint> {
    const key = `${input.runnerId}\0${input.scope.executionId}`;
    return this.serialize(key, async () => {
      const highest = await this.pending.exclusively(
        key,
        (pending) => this.transaction(() => this.resynchronizeOnce(input, pending, apply)),
        (stored) => stored,
      );
      this.remember(key, input.scope.threadId, highest);
      return highest;
    });
  }

  private async serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.inFlight.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(work);
    this.inFlight.set(key, current);
    try {
      return await current;
    } finally {
      if (this.inFlight.get(key) === current) this.inFlight.delete(key);
    }
  }

  private async resynchronizeOnce(
    input: {
      runnerId: string;
      scope: EventScopeIdentity;
      missingThroughSequence: bigint;
    },
    pending: bigint,
    apply: () => Promise<void>,
  ): Promise<bigint> {
    const where = and(
      eq(runnerEventReceipts.runnerId, input.runnerId),
      eq(runnerEventReceipts.executionId, input.scope.executionId),
    );
    const record = await dbGet<ReceiptRow>(
      this.database
        .select({
          threadId: runnerEventReceipts.threadId,
          highestContiguousSequence: runnerEventReceipts.highestContiguousSequence,
        })
        .from(runnerEventReceipts)
        .where(where),
    );
    if (record && record.threadId !== input.scope.threadId) {
      throw new Error('event execution is already assigned to another thread');
    }
    const highest = highestOf(record, pending);
    if (input.missingThroughSequence <= highest) return highest;

    await apply();
    await this.persist(input.runnerId, input.scope, input.missingThroughSequence);
    return input.missingThroughSequence;
  }

  private async acceptOnce(
    input: AcceptInput,
    pending: bigint,
    apply: () => Promise<void>,
  ): Promise<EventAcceptance> {
    const where = and(
      eq(runnerEventReceipts.runnerId, input.runnerId),
      eq(runnerEventReceipts.executionId, input.scope.executionId),
    );
    const record = await dbGet<ReceiptRow>(
      this.database
        .select({
          threadId: runnerEventReceipts.threadId,
          highestContiguousSequence: runnerEventReceipts.highestContiguousSequence,
        })
        .from(runnerEventReceipts)
        .where(where),
    );
    if (record && record.threadId !== input.scope.threadId) {
      return {
        kind: 'out_of_order',
        highestContiguousSequence: highestOf(record, pending),
      };
    }
    const highest = highestOf(record, pending);
    if (input.sequence <= highest) {
      return { kind: 'duplicate', highestContiguousSequence: highest };
    }
    if (input.sequence !== highest + 1n) {
      return { kind: 'out_of_order', highestContiguousSequence: highest };
    }

    await apply();
    await this.persist(input.runnerId, input.scope, input.sequence);
    return { kind: 'accepted', highestContiguousSequence: input.sequence };
  }
}
