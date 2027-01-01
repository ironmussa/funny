import { errorMessage } from '@funny/shared/errors';

import { log } from '../../lib/logger.js';

/** How long a receipt waits to be written together with the others. */
const WRITE_INTERVAL_MS = 200;
/** How long a write that failed waits to be tried again. */
const RETRY_INTERVAL_MS = 1_000;

/** The receipt of one execution, as its row stores it. */
export interface EventReceipt {
  runnerId: string;
  threadId: string;
  executionId: string;
  highest: bigint;
}

interface PendingReceipt {
  receipt: EventReceipt;
  /** Settles with the highest stored sequence, once the receipt is in the database. */
  stored: Promise<bigint>;
  settle: (highest: bigint) => void;
}

/**
 * Receipts that advanced in memory and are not in the database yet. They are
 * written together a few times per second: each write waits for the disk, and an
 * agent sends many events per second.
 *
 * A receipt is cumulative, so only the last one of an execution is kept. Nobody
 * may acknowledge one before `stored` settles.
 */
export class PendingReceipts {
  private waiting = new Map<string, PendingReceipt>();
  private writing: Map<string, PendingReceipt> | null = null;
  private written: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly write: (receipts: EventReceipt[]) => Promise<void>,
    private readonly intervalMs = WRITE_INTERVAL_MS,
  ) {}

  add(key: string, receipt: EventReceipt): Promise<bigint> {
    const waiting = this.waiting.get(key);
    if (waiting) {
      waiting.receipt = receipt;
      return waiting.stored;
    }
    const { promise, resolve } = Promise.withResolvers<bigint>();
    this.waiting.set(key, { receipt, stored: promise, settle: resolve });
    this.schedule(this.intervalMs);
    return promise;
  }

  /** Settles when the execution's last receipt is stored; undefined when it is already. */
  stored(key: string): Promise<bigint> | undefined {
    return (this.waiting.get(key) ?? this.writing?.get(key))?.stored;
  }

  /**
   * Runs `work`, which reads and may advance the stored receipt itself, with the
   * highest sequence still waiting to be written (0 for none). No write of this
   * execution runs meanwhile: it would put its older receipt over the new one.
   */
  async exclusively<T>(
    key: string,
    work: (pending: bigint) => Promise<T>,
    highestOf: (result: T) => bigint,
  ): Promise<T> {
    while (this.writing?.has(key)) await this.written;
    const pending = this.waiting.get(key);
    if (!pending) return work(0n);

    this.waiting.delete(key);
    let highest = 0n;
    try {
      const result = await work(pending.receipt.highest);
      highest = highestOf(result);
      return result;
    } finally {
      // A higher receipt was stored, and it covers the one that waited.
      if (highest > pending.receipt.highest) pending.settle(highest);
      else this.putBack(key, pending, this.intervalMs);
    }
  }

  /** Writes what waits. A failed write is logged and tried again later. */
  async flush(): Promise<void> {
    while (this.writing) await this.written;
    if (this.waiting.size === 0) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.writing = this.waiting;
    this.waiting = new Map();
    this.written = this.writeBatch(this.writing);
    await this.written;
  }

  private async writeBatch(batch: Map<string, PendingReceipt>): Promise<void> {
    try {
      await this.write([...batch.values()].map(({ receipt }) => receipt));
      for (const { receipt, settle } of batch.values()) settle(receipt.highest);
    } catch (error) {
      log.warn('Could not store the receipts of runner events', {
        namespace: 'runner-grpc',
        receipts: batch.size,
        error: errorMessage(error),
      });
      for (const [key, pending] of batch) this.putBack(key, pending, RETRY_INTERVAL_MS);
    } finally {
      this.writing = null;
    }
  }

  private putBack(key: string, pending: PendingReceipt, delayMs: number): void {
    const newer = this.waiting.get(key);
    // The newer receipt covers this one.
    if (newer) void newer.stored.then(pending.settle);
    else this.waiting.set(key, pending);
    this.schedule(delayMs);
  }

  private schedule(delayMs: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delayMs);
    this.timer.unref?.();
  }
}
