/**
 * Factory change relay (openspec factory-change-events, D3): subscribes to
 * change notices, coalesces per factory within a 250 ms window, resolves the
 * owner, and relays `factory:changed` to the browser. Also triggers run wakes
 * on flush, debounced per factory per 5 s.
 */

import { log } from '../../../lib/logger.js';
import { metric } from '../../../lib/telemetry.js';
import { relayToUser } from '../../browser-events.js';
import {
  onFactoryChange,
  type FactoryChangeKind,
  type FactoryChangeNotice,
} from '../notices/index.js';
import { getWatchedFactory, type WatchedFactory } from '../settings/index.js';
import { wakeSubscribedThreadsOf } from './factory-run-wakes.js';
import type { FactoryWatcherContext } from './factory-watcher-state.js';

const COALESCE_MS = 250;
const MAX_RUN_IDS = 100;
const WAKE_DEBOUNCE_MS = 5_000;
const FACTORY_CACHE_TTL_MS = 5 * 60_000;

/** An opaque timer handle returned by setTimeout and accepted by clearTimeout. */
type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

export interface RelayTimers {
  setTimeout: (cb: () => void, ms: number) => TimerHandle;
  clearTimeout: (handle: TimerHandle) => void;
  now: () => number;
}

interface PendingFlush {
  runIds: Set<string>;
  kinds: Set<FactoryChangeKind>;
  timer: TimerHandle;
}

interface CachedFactory {
  factory: WatchedFactory;
  at: number;
}

let unsubscribe: (() => void) | null = null;
const pending = new Map<string, PendingFlush>();
const factoryCache = new Map<string, CachedFactory>();
const lastWake = new Map<string, number>();

async function resolveFactory(factoryId: string): Promise<WatchedFactory | null> {
  const cached = factoryCache.get(factoryId);
  const now = Date.now();
  if (cached && now - cached.at < FACTORY_CACHE_TTL_MS) return cached.factory;
  const factory = await getWatchedFactory(factoryId);
  if (factory) factoryCache.set(factoryId, { factory, at: now });
  else factoryCache.delete(factoryId);
  return factory;
}

function flush(
  factoryId: string,
  watcher: FactoryWatcherContext | null,
  timers: RelayTimers,
): void {
  const entry = pending.get(factoryId);
  if (!entry) return;
  pending.delete(factoryId);

  const runIds = entry.runIds.size > MAX_RUN_IDS ? null : [...entry.runIds];
  const kinds = [...entry.kinds];

  void resolveFactory(factoryId)
    .then((factory) => {
      if (!factory) return;
      relayToUser(factory.userId, {
        type: 'factory:changed',
        data: { projectId: factory.projectId, runIds, kinds },
      });
      metric('factory.change_events.sent', 1, {
        type: 'sum',
        unit: '{event}',
        attributes: { kinds: kinds.join(',') },
      });
      if (runIds) {
        metric('factory.change_events.runs', runIds.length, {
          type: 'sum',
          unit: '{run}',
        });
      }

      if (watcher && !watcher.stopped) {
        const now = timers.now();
        const last = lastWake.get(factoryId) ?? 0;
        if (now - last >= WAKE_DEBOUNCE_MS) {
          lastWake.set(factoryId, now);
          void wakeSubscribedThreadsOf(watcher, factoryId).catch((cause: unknown) => {
            log.warn('factory change relay: run wake failed', {
              namespace: 'factory',
              factoryId,
              error: cause instanceof Error ? cause.message : String(cause),
            });
          });
        }
      }
    })
    .catch((cause: unknown) => {
      log.warn('factory change relay: flush failed', {
        namespace: 'factory',
        factoryId,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    });
}

function handleNotice(
  notice: FactoryChangeNotice,
  watcher: FactoryWatcherContext | null,
  timers: RelayTimers,
): void {
  let entry = pending.get(notice.factoryId);
  if (!entry) {
    entry = {
      runIds: new Set(),
      kinds: new Set(),
      timer: timers.setTimeout(() => flush(notice.factoryId, watcher, timers), COALESCE_MS),
    };
    pending.set(notice.factoryId, entry);
  }
  if (notice.runId) entry.runIds.add(notice.runId);
  entry.kinds.add(notice.kind);
}

/** Start the relay, subscribed to factory change notices. */
const defaultTimers: RelayTimers = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  now: Date.now,
};

export function startChangeRelay(
  watcher: FactoryWatcherContext | null,
  timers: RelayTimers = defaultTimers,
): void {
  stopChangeRelay(timers);
  unsubscribe = onFactoryChange((notice) => handleNotice(notice, watcher, timers));
}

/** Stop the relay and flush nothing. */
export function stopChangeRelay(timers: Pick<RelayTimers, 'clearTimeout'> = defaultTimers): void {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  for (const entry of pending.values()) timers.clearTimeout(entry.timer);
  pending.clear();
  lastWake.clear();
}

/** Visible for tests (tests import directly from this file, not the index). */
export { COALESCE_MS };
