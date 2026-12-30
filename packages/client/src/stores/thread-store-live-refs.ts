/**
 * Payload anchors for the thread store, and the actions that register them.
 *
 * A thread is kept in `threadDataById` while EITHER it's the selected thread
 * (implicit anchor) OR its live-column refcount > 0. When both drop,
 * `evictIfUnreferenced` removes the payload so memory doesn't grow without
 * bound.
 */
import type { Result } from 'neverthrow';

import { removeThreadFromGrid } from '@/components/live-columns/grid-thread-opener';
import { seedQueueSummary } from '@/data/queue/store';
import {
  adoptThreadDetail,
  confirmCreatedThreadRow,
  insertOptimisticThread,
  removeThreadLocally,
} from '@/data/threads/loaders';
import { api } from '@/lib/api';
import { removeContextUsage } from '@/lib/context-usage-storage';
import { threadLoadCommits } from '@/lib/thread-load-commit-telemetry';
import { THREAD_MESSAGE_PAGE_SIZE } from '@/lib/thread-message-page';
import { fetchThreadForOpen, forgetThreadSnapshot } from '@/lib/thread-snapshot-reuse';

import { liveLandings } from './live-landing-queue';
import { settlePreSendStateFromFetch } from './optimistic-run-state';
import { optimisticThreadPayload, optimisticThreadRow } from './optimistic-thread';
import { clearThreadStale } from './stale-threads';
import { timeThreadApply } from './thread-apply-telemetry';
import { flushWSBuffer, hydrateThreadSnapshot } from './thread-hydrate';
import { clearSkippedLiveMessages } from './thread-live-skips';
import {
  cleanupThreadActor,
  isThreadDataPrefetched,
  loadThreadData,
  releaseThreadData,
  type ThreadDataSnapshot,
} from './thread-machine-bridge';
import * as mutations from './thread-mutations';
import type { ThreadState } from './thread-state';
import { clearWSBuffer } from './thread-store-internals';
import type { Get, Set } from './thread-ws-handlers/shared';

// Ref-count for explicit registrations from live columns.
const liveThreadRefCounts = new Map<string, number>();

/**
 * Outcome of an in-flight fetch started by `registerLiveThread`, shared with a
 * concurrent `selectThread` for the same thread so both surfaces reuse one
 * network call and one hydration pass.
 */
export type LiveFetchOutcome =
  | { ok: true; snapshot: ThreadDataSnapshot; landed: boolean }
  | { ok: false; error: unknown };

// In-flight fetches started by `registerLiveThread`, keyed by threadId.
// Keeps React StrictMode double-mounts (mount -> unmount -> remount while the
// first request is still pending), racing columns, and concurrent `selectThread`
// calls from firing duplicate `threads.get` + `getThreadEvents` requests.
const inFlightLiveFetches = new Map<string, Promise<LiveFetchOutcome>>();

/** Active fetch started by `registerLiveThread`, if one is currently in flight. */
export function getInFlightLiveFetch(threadId: string): Promise<LiveFetchOutcome> | undefined {
  return inFlightLiveFetches.get(threadId);
}

/** The threads a grid column is mounted for, on screen or not. */
export function liveThreadIds(): string[] {
  return [...liveThreadRefCounts.keys()];
}

/** Forget a thread's explicit registrations. */
export function dropLiveRef(threadId: string): void {
  liveThreadRefCounts.delete(threadId);
  inFlightLiveFetches.delete(threadId);
  clearThreadStale(threadId);
}

/**
 * Drop `threadDataById[threadId]` iff there's no remaining anchor
 * (refcount === 0 AND thread is not the currently selected one). Caller
 * is responsible for invoking after a refcount/select change.
 */
export function evictIfUnreferenced(get: Get, set: Set, threadId: string): void {
  if ((liveThreadRefCounts.get(threadId) ?? 0) > 0) return;
  const state = get();
  if (state.selectedThreadId === threadId) return;
  if (!(threadId in state.threadDataById)) return;
  clearThreadStale(threadId);
  const { [threadId]: _, ...rest } = state.threadDataById;
  set({ threadDataById: rest });
}

/**
 * Drop every local trace of a thread that no longer exists for this user
 * (deleted here or elsewhere, or its share was revoked): status actor,
 * live-column refcount, loaded payload and selection. The row itself is
 * removed from the threads collection by the caller.
 */
export function forgetThread(get: Get, set: Set, threadId: string): void {
  cleanupThreadActor(threadId);
  forgetThreadSnapshot(threadId);
  clearSkippedLiveMessages(threadId);
  removeContextUsage(threadId);
  dropLiveRef(threadId);
  removeThreadFromGrid(threadId);
  set((state) => mutations.clearThreadData(state, threadId));
  if (get().selectedThreadId === threadId) {
    set({ selectedThreadId: null, activeThread: null });
  }
}

type LiveThreadDetail =
  Awaited<ReturnType<typeof api.getThread>> extends Result<infer T, unknown> ? T : never;
type LiveThreadEvents = Awaited<ReturnType<typeof api.getThreadEvents>>;

function eventsOf(eventsResult: LiveThreadEvents): ThreadDataSnapshot['events'] {
  return eventsResult.isOk() ? eventsResult.value.events : [];
}

/**
 * Hydrate a fetched live thread with the same pipeline as `selectThread`, so
 * grid columns render `threadEvents` (failed turn outcomes, sandbox/git cards),
 * `resultInfo`, `waitingReason` (e.g. ProviderErrorCard) and `compactionEvents`.
 */
function landLiveThread(
  set: Set,
  get: Get,
  threadId: string,
  detail: LiveThreadDetail,
  threadEvents: ThreadDataSnapshot['events'],
): boolean {
  // Refcount may have dropped while fetching (unmount, race) — only land
  // the data if someone still wants it.
  if ((liveThreadRefCounts.get(threadId) ?? 0) <= 0) return false;
  const { queuedCount, queuedNextMessage, queuePaused, ...thread } = detail;
  const messageCount = thread.messages?.length ?? 0;
  const hydrated = timeThreadApply('hydrate', 'live', messageCount, () =>
    hydrateThreadSnapshot(get, threadId, thread, threadEvents),
  );
  seedQueueSummary(threadId, queuedCount ?? 0, queuedNextMessage, queuePaused);
  settlePreSendStateFromFetch(thread.id, thread.status);
  timeThreadApply('adopt', 'live', messageCount, () => adoptThreadDetail(thread));
  threadLoadCommits.published(threadId, 'live', 'urgent', messageCount);
  timeThreadApply('publish', 'live', messageCount, () =>
    set((state) => mutations.setThreadData(state, threadId, hydrated)),
  );
  // A hover prefetch of this thread is superseded by the payload just landed.
  releaseThreadData(threadId);
  flushWSBuffer(threadId, get());
  return true;
}

// ── Thread data registration ────────────────────────────────
//
// A "registration" is an explicit anchor on `threadDataById[id]`. Live
// columns register on mount so the payload stays loaded for streaming;
// the right pane anchors implicitly via `selectedThreadId`. A thread is
// evicted from the map only when BOTH anchors drop.
export function createLiveThreadActions(
  set: Set,
  get: Get,
): Pick<
  ThreadState,
  | 'registerLiveThread'
  | 'unregisterLiveThread'
  | 'seedCreatedThread'
  | 'confirmCreatedThread'
  | 'discardCreatedThread'
> {
  const release = (threadId: string) => {
    const count = (liveThreadRefCounts.get(threadId) ?? 1) - 1;
    if (count > 0) {
      liveThreadRefCounts.set(threadId, count);
      return;
    }
    liveThreadRefCounts.delete(threadId);
    evictIfUnreferenced(get, set, threadId);
  };

  /** Lands a column's snapshot when its turn comes; false when nobody wants it any more. */
  const landInTurn = async (threadId: string, snapshot: ThreadDataSnapshot): Promise<boolean> => {
    const isLoaded = () => threadId in get().threadDataById;
    const wrote = await liveLandings.land(
      threadId,
      () =>
        // Skip hydration if `selectThread` already landed the same snapshot.
        !isLoaded() && landLiveThread(set, get, threadId, snapshot.thread, snapshot.events),
    );
    if (wrote || isLoaded()) return true;
    // The events kept while it waited belong to this snapshot. A selection that
    // joined this fetch lands the snapshot itself, and replays them.
    if (get().selectedThreadId !== threadId) clearWSBuffer(threadId);
    return false;
  };

  return {
    registerLiveThread: async (threadId) => {
      const prev = liveThreadRefCounts.get(threadId) ?? 0;
      liveThreadRefCounts.set(threadId, prev + 1);

      // Already hydrated (either by a previous register or because it's the
      // selected thread) — just hold the anchor.
      if (get().threadDataById[threadId]) return;
      const existingFetch = inFlightLiveFetches.get(threadId);
      if (existingFetch) {
        await existingFetch;
        return;
      }
      if (prev > 0) return; // a sibling registration is racing the same fetch

      const fetchPromise = (async (): Promise<LiveFetchOutcome> => {
        // The thread list prefetches a row on hover, and a concurrent
        // `selectThread` may already be loading the thread in its data actor:
        // reuse that snapshot instead of fetching the thread and its events again.
        if (isThreadDataPrefetched(threadId)) {
          const snapshot = await loadThreadData(threadId).catch(() => null);
          if (snapshot) {
            return { ok: true, snapshot, landed: await landInTurn(threadId, snapshot) };
          }
          // The prefetch failed: fetch it here, which also tells a missing thread.
        }

        const [result, eventsResult] = await Promise.all([
          fetchThreadForOpen(threadId, 'live'),
          api.getThreadEvents(threadId),
        ]);
        if (result.isErr()) {
          // A thread that no longer exists for this user (deleted while the grid
          // was not shown, or its share revoked) would keep its column loading.
          if (result.error.type === 'NOT_FOUND') removeThreadFromGrid(threadId);
          return { ok: false, error: result.error };
        }
        const snapshot: ThreadDataSnapshot = {
          thread: result.value,
          events: eventsOf(eventsResult),
        };
        return { ok: true, snapshot, landed: await landInTurn(threadId, snapshot) };
      })();

      inFlightLiveFetches.set(threadId, fetchPromise);
      try {
        await fetchPromise;
      } finally {
        if (inFlightLiveFetches.get(threadId) === fetchPromise) {
          inFlightLiveFetches.delete(threadId);
        }
      }
    },

    unregisterLiveThread: release,

    // The create's own anchor (one ref) holds the payload from the send until
    // the create settles, whether or not a column has mounted yet. While the
    // payload is present a column's register only holds its anchor, and WS
    // events for the id apply to it.
    seedCreatedThread: (seed) => {
      const now = new Date().toISOString();
      liveThreadRefCounts.set(seed.id, (liveThreadRefCounts.get(seed.id) ?? 0) + 1);
      insertOptimisticThread(optimisticThreadRow(seed, now));
      set((state) => mutations.setThreadData(state, seed.id, optimisticThreadPayload(seed, now)));
    },

    confirmCreatedThread: async (thread) => {
      const threadId = thread.id;
      confirmCreatedThreadRow(thread);
      const [result, eventsResult] = await Promise.all([
        api.getThread(threadId, THREAD_MESSAGE_PAGE_SIZE),
        api.getThreadEvents(threadId),
      ]);
      // A failed fetch leaves the optimistic payload in place (still readable,
      // still inert); the next refresh or reopen loads it.
      if (result.isOk()) landLiveThread(set, get, threadId, result.value, eventsOf(eventsResult));
      release(threadId);
    },

    discardCreatedThread: (threadId) => {
      removeThreadLocally(threadId);
      dropLiveRef(threadId);
      set((state) => mutations.clearThreadData(state, threadId));
    },
  };
}
