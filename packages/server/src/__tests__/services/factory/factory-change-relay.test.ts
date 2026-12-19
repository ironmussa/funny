/**
 * The change relay (openspec factory-change-events, D3): coalesce, resolve
 * owner, relay. Run wakes are tested through the watcher integration, not here.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import type { RelayTimers } from '../../../services/factory/engine/factory-change-relay.js';
import {
  clearFactoryChangeListeners,
  noticeFactoryChange,
} from '../../../services/factory/notices/index.js';

type Handle = ReturnType<typeof globalThis.setTimeout>;

function fakeTimers(): RelayTimers & { advance: (ms: number) => void; pending: () => number } {
  const scheduled = new Map<Handle, { cb: () => void; at: number }>();
  let now = 1000;
  return {
    now: () => now,
    setTimeout: (cb: () => void, ms: number): Handle => {
      const handle = globalThis.setTimeout(cb, 1_000_000);
      scheduled.set(handle, { cb, at: now + ms });
      return handle;
    },
    clearTimeout: (handle: Handle) => {
      globalThis.clearTimeout(handle);
      scheduled.delete(handle);
    },
    advance: (ms: number) => {
      now += ms;
      for (const [handle, entry] of [...scheduled]) {
        if (entry.at <= now) {
          globalThis.clearTimeout(handle);
          scheduled.delete(handle);
          entry.cb();
        }
      }
    },
    pending: () => scheduled.size,
  };
}

let timers: ReturnType<typeof fakeTimers>;

const relayed: Array<{ userId: string; type: string; data: unknown }> = [];
mock.module('../../../services/browser-events.js', () => ({
  relayToUser: (userId: string, event: { type: string; data?: unknown }) => {
    relayed.push({ userId, type: event.type, data: event.data });
  },
}));

const factories = new Map<string, { userId: string; projectId: string }>();
mock.module('../../../services/factory/settings/index.js', () => ({
  getWatchedFactory: async (id: string) => factories.get(id) ?? null,
}));

mock.module('../../../services/factory/engine/factory-run-wakes.js', () => ({
  wakeSubscribedThreadsOf: async () => {},
}));

mock.module('../../../lib/telemetry.js', () => ({
  metric: () => {},
}));

mock.module('../../../lib/logger.js', () => ({
  log: { warn: () => {}, info: () => {}, debug: () => {}, error: () => {} },
}));

const { startChangeRelay, stopChangeRelay, COALESCE_MS } =
  await import('../../../services/factory/engine/factory-change-relay.js');

beforeEach(() => {
  timers = fakeTimers();
  relayed.length = 0;
  factories.clear();
  factories.set('f1', { userId: 'u1', projectId: 'p1' });
  factories.set('f2', { userId: 'u2', projectId: 'p2' });
});

afterEach(() => {
  stopChangeRelay(timers);
  clearFactoryChangeListeners();
});

describe('factory change relay', () => {
  test('coalesces notices within the window and relays one event', async () => {
    startChangeRelay(null, timers);

    noticeFactoryChange({ factoryId: 'f1', runId: 'r1', kind: 'run' });
    noticeFactoryChange({ factoryId: 'f1', runId: 'r2', kind: 'gate' });

    expect(relayed).toHaveLength(0);
    timers.advance(COALESCE_MS);
    await Bun.sleep(50);

    expect(relayed).toHaveLength(1);
    expect(relayed[0].userId).toBe('u1');
    expect(relayed[0].type).toBe('factory:changed');
    const data = relayed[0].data as { projectId: string; runIds: string[]; kinds: string[] };
    expect(data.projectId).toBe('p1');
    expect(data.runIds).toEqual(expect.arrayContaining(['r1', 'r2']));
    expect(data.kinds).toEqual(expect.arrayContaining(['run', 'gate']));
  });

  test('separate factories get separate events', async () => {
    startChangeRelay(null, timers);

    noticeFactoryChange({ factoryId: 'f1', runId: 'r1', kind: 'run' });
    noticeFactoryChange({ factoryId: 'f2', runId: 'r2', kind: 'finding' });

    timers.advance(COALESCE_MS);
    await Bun.sleep(50);

    expect(relayed).toHaveLength(2);
    expect(relayed.map((r) => r.userId).sort()).toEqual(['u1', 'u2']);
  });

  test('a notice after the timer fires starts a new window', async () => {
    startChangeRelay(null, timers);

    noticeFactoryChange({ factoryId: 'f1', runId: 'r1', kind: 'run' });
    timers.advance(COALESCE_MS);
    await Bun.sleep(50);

    noticeFactoryChange({ factoryId: 'f1', runId: 'r3', kind: 'approval' });
    timers.advance(COALESCE_MS);
    await Bun.sleep(50);

    expect(relayed).toHaveLength(2);
  });

  test('unknown factory is silently dropped', async () => {
    startChangeRelay(null, timers);

    noticeFactoryChange({ factoryId: 'unknown', runId: 'r1', kind: 'run' });
    timers.advance(COALESCE_MS);
    await Bun.sleep(50);

    expect(relayed).toHaveLength(0);
  });

  test('dedups run ids and collects kinds', async () => {
    startChangeRelay(null, timers);

    noticeFactoryChange({ factoryId: 'f1', runId: 'r1', kind: 'run' });
    noticeFactoryChange({ factoryId: 'f1', runId: 'r1', kind: 'gate' });
    noticeFactoryChange({ factoryId: 'f1', runId: 'r1', kind: 'run' });

    timers.advance(COALESCE_MS);
    await Bun.sleep(50);

    const data = relayed[0].data as { runIds: string[]; kinds: string[] };
    expect(data.runIds).toEqual(['r1']);
    expect(data.kinds).toEqual(expect.arrayContaining(['run', 'gate']));
    expect(data.kinds).toHaveLength(2);
  });

  test('stopChangeRelay clears pending timers', () => {
    startChangeRelay(null, timers);

    noticeFactoryChange({ factoryId: 'f1', runId: 'r1', kind: 'run' });
    expect(timers.pending()).toBe(1);

    stopChangeRelay(timers);
    expect(timers.pending()).toBe(0);
  });
});
