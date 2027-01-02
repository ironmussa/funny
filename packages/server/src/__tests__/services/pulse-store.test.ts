import { beforeAll, describe, expect, test } from 'bun:test';

import { initDatabase } from '../../db/index.js';
import { autoMigrate } from '../../db/migrate.js';
import {
  claimDuePulseBatch,
  enqueuePulseEvent,
  formatPulseIndexBlock,
  getPulseCounts,
  getPulseSettings,
  listPulseIndex,
  markPulseEventsDelivered,
  markPulseItemsSeen,
  resolvePulseIndexItem,
  upsertPulseIndexItem,
  upsertPulseSettings,
} from '../../services/pulse/pulse-store.js';

describe('pulse-store', () => {
  beforeAll(async () => {
    await initDatabase({ sqlitePath: ':memory:' });
    await autoMigrate();
  });

  test('tracks per-user settings, index items, counts, markSeen, and silent resolve', async () => {
    const userId = `pulse-user-${crypto.randomUUID()}`;
    const initial = await getPulseSettings(userId);
    expect(initial.threadId).toBeNull();
    expect(initial.paused).toBe(false);

    const saved = await upsertPulseSettings(userId, { threadId: 't-pulse-1', paused: true });
    expect(saved.threadId).toBe('t-pulse-1');
    expect(saved.paused).toBe(true);

    const item1 = await upsertPulseIndexItem(userId, {
      entityType: 'thread',
      entityId: 't-1',
      projectId: 'p-1',
      projectName: 'funny',
      title: 'Refactor auth',
      status: 'waiting',
      summary: 'Waiting for permission',
      deepLink: '/projects/p-1/threads/t-1',
    });
    await upsertPulseIndexItem(userId, {
      entityType: 'factory_run',
      entityId: 'fr-1',
      projectId: 'p-1',
      projectName: 'funny',
      title: '#412 Fix login',
      status: 'blocked',
      summary: 'Awaiting approval',
      deepLink: '/factory?projects=p-1',
    });

    const counts = await getPulseCounts(userId);
    expect(counts).toEqual({
      total: 2,
      unread: 2,
      threads: 1,
      factory: 1,
      automations: 0,
      workflows: 0,
    });

    const block = formatPulseIndexBlock(await listPulseIndex(userId));
    expect(block).toContain('[PULSE INDEX]');
    expect(block).toContain('Refactor auth');
    expect(block).toContain('#412 Fix login');

    const marked = await markPulseItemsSeen(userId, { itemIds: [item1.id] });
    expect(marked).toBe(1);
    expect((await getPulseCounts(userId)).unread).toBe(1);

    const resolved = await resolvePulseIndexItem(userId, 'thread', 't-1');
    expect(resolved).toBe(true);
    expect((await getPulseCounts(userId)).total).toBe(1);
    expect((await getPulseCounts(userId)).threads).toBe(0);
  });

  test('coalesces duplicate pending events for the same entity and claims due batches once', async () => {
    const userId = `pulse-batch-${crypto.randomUUID()}`;
    await enqueuePulseEvent({
      userId,
      entityType: 'thread',
      entityId: 't-coalesce',
      eventKind: 'thread_waiting',
      payload: { title: 'Task A', summary: 'First', deepLink: '/projects/p-1/threads/t-coalesce' },
      debounceMs: -1_000,
    });
    await enqueuePulseEvent({
      userId,
      entityType: 'thread',
      entityId: 't-coalesce',
      eventKind: 'thread_completed',
      payload: {
        title: 'Task A',
        summary: 'Updated',
        deepLink: '/projects/p-1/threads/t-coalesce',
      },
      debounceMs: -1_000,
    });

    const batch = await claimDuePulseBatch();
    expect(batch).not.toBeNull();
    expect(batch!.userId).toBe(userId);
    expect(batch!.events).toHaveLength(1);
    expect(batch!.events[0]?.eventKind).toBe('thread_completed');

    // Second claim sees nothing because the batch is already claimed.
    const second = await claimDuePulseBatch();
    expect(second?.userId).not.toBe(userId);

    await markPulseEventsDelivered(batch!.events.map((e) => e.id));
  });
});
