/**
 * Helpers shared by the thread WebSocket handlers: the store accessor types,
 * the sidebar row patch, the hydration buffer and the debounced project refresh.
 */

import type { Thread, ThreadStatus } from '@funny/shared';

import { isThreadListed, listedProjectIds } from '@/data/threads/read';
import { createClientLogger } from '@/lib/client-logger';
import { isGridRoute } from '@/lib/grid-route';

import { liveLandings } from '../live-landing-queue';
import { patchThreadRow } from '../thread-row-writes';
import type { ThreadState } from '../thread-state';
import { bufferWSEvent, getUrlThreadId } from '../thread-store-internals';
import { useUIStore } from '../ui-store';

export const wsLog = createClientLogger('ws-handlers');

export type Get = () => ThreadState;
export type Set = (
  partial: Partial<ThreadState> | ((state: ThreadState) => Partial<ThreadState>),
) => void;
/**
 * Whether the user is looking at the thread: the one the URL or the thread
 * view names, or the selected column while the grid is shown. A run that ends
 * on a thread in view is read at once, so it shows no unread dot.
 */
export function isThreadInView(threadId: string, state: ThreadState): boolean {
  if ((getUrlThreadId() ?? state.selectedThreadId) === threadId) return true;
  return isGridRoute() && useUIStore.getState().gridSelectedThreadId === threadId;
}

const TERMINAL_STATUSES = new Set<ThreadStatus>(['completed', 'failed', 'stopped', 'interrupted']);

/**
 * `completedAt` for a run that just ended, for the list order and the
 * "ended ago" label. `updatedAt` is left to the server: the stale-row guard
 * compares it with server rows, and the client clock may be skewed.
 */
export function terminalTimestamps(status: ThreadStatus, now = new Date().toISOString()) {
  if (!TERMINAL_STATUSES.has(status)) return {};
  return { completedAt: now };
}

export function findTailUserMessageWithContent(
  messages: NonNullable<ThreadState['activeThread']>['messages'],
  content: string,
): number {
  const tailIdx = messages.length - 1;
  if (tailIdx < 0) return -1;
  const tail = messages[tailIdx];
  return tail.role === 'user' && tail.content === content ? tailIdx : -1;
}

// ── Sidebar update helper ─────────────────────────────────────
//
// Thread rows live once, in the data layer's threads collection. Patching a
// sidebar-visible field (status, lastAssistantMessage, cost, stage, etc.) is
// a synced write via `patchThreadRow`, regardless of which list it is in.
//
// `found` tells callers whether the thread is in a loaded list, so they can
// fall back to a project refresh otherwise. A row can be held without being
// listed (a thread opened by URL); it is still patched, so the detail view
// stays live, but the refresh still runs to list it.
export function patchSidebarThread(threadId: string, updater: (thread: Thread) => Thread): boolean {
  return patchThreadRow(threadId, updater) && isThreadListed(threadId);
}

/**
 * The first `length` characters of `text` as a string of their own, ending in
 * an ellipsis when `text` is longer (a cut snippet must not look whole).
 *
 * V8 may represent `text.slice()` as a "sliced string": a view that keeps the
 * whole parent alive. A snippet stored on a long-lived thread row would then
 * pin the full message (streamed messages arrive cumulatively, so that can be
 * a large string per thread). Building the result from its characters makes
 * V8 allocate a flat copy that does not reference the parent.
 */
function detachedPrefix(text: string, length: number): string {
  if (text.length <= length) return text;
  return `${Array.from({ length }, (_, i) => text[i])
    .join('')
    .trimEnd()}…`;
}

/**
 * Convenience wrapper around `patchSidebarThread` for the common case of
 * patching `lastAssistantMessage`. Cuts content to 120 chars plus an ellipsis,
 * like the server's list snippet (`getLastAssistantSnippets`).
 */
export function patchSidebarLastAssistant(threadId: string, content: string): void {
  const snippet = detachedPrefix(content, 120);
  patchSidebarThread(threadId, (t) =>
    t.lastAssistantMessage === snippet ? t : { ...t, lastAssistantMessage: snippet },
  );
}

/** True when the thread payload is loaded in the unified map. */
export function isHydrated(state: ThreadState, threadId: string): boolean {
  return !!state.threadDataById[threadId];
}

/**
 * Buffer the event when the thread is being selected, or its column's snapshot
 * waits to land, and it is not yet hydrated.
 * Returns true when buffering happened so callers can short-circuit.
 */
export function maybeBuffer<EventData>(
  state: ThreadState,
  threadId: string,
  type: string,
  data: EventData,
): boolean {
  if (isHydrated(state, threadId)) return false;
  // A column's snapshot that waits for its turn was read before this event.
  const isLanding = liveLandings.isWaiting(threadId);
  if (isLanding || (getUrlThreadId() ?? state.selectedThreadId) === threadId) {
    bufferWSEvent(threadId, type, data);
    return true;
  }
  return false;
}

// ── Debounced "refresh all projects" for unknown threads ─────────
// When a WS event arrives for a thread not in any loaded project, we need to
// refresh projects so it appears. But doing this on every event causes an
// O(projects) API storm. Debounce to at most once per 2 seconds.
let refreshAllTimer: ReturnType<typeof setTimeout> | null = null;
const pendingRefreshPids = new Set<string>();

export function scheduleProjectRefresh(get: Get, specificPid?: string): void {
  if (specificPid) {
    pendingRefreshPids.add(specificPid);
  }
  if (refreshAllTimer) return; // already scheduled
  refreshAllTimer = setTimeout(() => {
    refreshAllTimer = null;
    const { loadThreadsForProject } = get();
    if (pendingRefreshPids.size > 0) {
      for (const pid of pendingRefreshPids) {
        loadThreadsForProject(pid);
      }
    } else {
      // No specific project — refresh all loaded projects
      for (const pid of listedProjectIds()) {
        loadThreadsForProject(pid);
      }
    }
    pendingRefreshPids.clear();
  }, 2000);
}
