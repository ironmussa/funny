import { describe, expect, test } from 'bun:test';

import { type EventReceipt, PendingReceipts } from '../../services/grpc/pending-receipts.js';

const receipt = (highest: bigint, executionId = 'e1'): EventReceipt => ({
  runnerId: 'r1',
  threadId: 't1',
  executionId,
  highest,
});
const NEVER = 60_000;

describe('receipts waiting to be stored', () => {
  test('a failed write is not reported as stored, and is tried again', async () => {
    const written: bigint[] = [];
    let fails = true;
    const pending = new PendingReceipts(async (receipts) => {
      if (fails) throw new Error('disk full');
      written.push(...receipts.map(({ highest }) => highest));
    }, NEVER);
    let stored: bigint | undefined;
    void pending.add('e1', receipt(2n)).then((highest) => (stored = highest));

    await pending.flush();
    expect(stored).toBeUndefined();

    fails = false;
    const later = pending.add('e1', receipt(3n));
    await pending.flush();
    expect(await later).toBe(3n);
    expect(stored).toBe(3n);
    expect(written).toEqual([3n]);
  });

  test('a receipt that arrives while a failing write runs covers the older one', async () => {
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const pending = new PendingReceipts(async () => {
      calls += 1;
      if (calls > 1) return;
      await release.promise;
      throw new Error('connection lost');
    }, NEVER);
    const older = pending.add('e1', receipt(2n));
    const firstWrite = pending.flush();
    const newer = pending.add('e1', receipt(3n));
    release.resolve();
    await firstWrite;
    await pending.flush();
    expect(await older).toBe(3n);
    expect(await newer).toBe(3n);
  });

  test('a write under way never lands after the work that advances the same receipt', async () => {
    const release = Promise.withResolvers<void>();
    const order: string[] = [];
    const pending = new PendingReceipts(async () => {
      await release.promise;
      order.push('write');
    }, NEVER);
    void pending.add('e1', receipt(2n));
    const write = pending.flush();
    const work = pending.exclusively(
      'e1',
      async (highest) => {
        order.push(`work after ${highest}`);
        return 3n;
      },
      (highest) => highest,
    );
    await Bun.sleep(0);
    expect(order).toEqual([]);
    release.resolve();
    await Promise.all([write, work]);
    expect(order).toEqual(['write', 'work after 0']);
  });

  test('a receipt taken for other work is left out of a write meanwhile', async () => {
    const written: string[] = [];
    const pending = new PendingReceipts(async (receipts) => {
      written.push(...receipts.map(({ executionId }) => executionId));
    }, NEVER);
    const waiting = pending.add('e1', receipt(2n));
    void pending.add('e2', receipt(1n, 'e2'));
    await pending.exclusively(
      'e1',
      async () => {
        await pending.flush();
        return 3n;
      },
      (highest) => highest,
    );
    expect(written).toEqual(['e2']);
    expect(await waiting).toBe(3n);
  });
});
