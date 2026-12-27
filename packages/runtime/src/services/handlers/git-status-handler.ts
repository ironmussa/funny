/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 * @domain consumes: git:changed
 * @domain emits: git:status
 *
 * Emits git status via WebSocket when file-modifying tools are executed.
 * Uses per-thread debouncing, single-flight coalescing, and a minimum interval
 * between consecutive scans so overlapping Bash + filesystem-watcher triggers
 * do not flood `getStatusSummary()` on the same checkout.
 */

import { emitGitStatusForThread } from '../../utils/git-status-helpers.js';
import type { GitChangedEvent } from '../thread-event-bus.js';
import type { EventHandler, HandlerServiceContext } from './types.js';

interface PendingEmit {
  event: GitChangedEvent;
  ctx: HandlerServiceContext;
  detectBranchDrift: boolean;
}

interface ThreadStatusState {
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  lastCompletedAt: number;
  pending: PendingEmit | null;
}

const threadStates = new Map<string, ThreadStatusState>();
const DEBOUNCE_MS = 500;
/** Minimum gap between two background debounced status scans of the same thread. */
const MIN_INTERVAL_MS = 2_000;

function scheduleEmit(threadId: string, state: ThreadStatusState): void {
  if (state.inFlight || !state.pending) return;
  if (state.timer) clearTimeout(state.timer);

  const elapsed = state.lastCompletedAt > 0 ? Date.now() - state.lastCompletedAt : MIN_INTERVAL_MS;
  const delay = Math.max(DEBOUNCE_MS, MIN_INTERVAL_MS - elapsed);

  state.timer = setTimeout(() => {
    state.timer = null;
    const next = state.pending;
    if (!next) return;
    state.pending = null;
    state.inFlight = true;

    next.ctx.log(
      `Emitting git status for thread ${threadId} (debounced, tool: ${next.event.toolName})`,
    );
    // Drift detection is only safe when this thread's own agent could have
    // run a checkout — i.e., a Bash tool call. Write/Edit/NotebookEdit
    // tools cannot change the branch, so trusting the current checkout in
    // those cases would let a parallel thread's checkout silently rewrite
    // this thread's branch.
    emitGitStatusForThread({ ...next.event, detectBranchDrift: next.detectBranchDrift }, next.ctx)
      .catch((err) => {
        next.ctx.log(`Failed to emit git status for thread ${threadId}: ${err?.message ?? err}`);
      })
      .finally(() => {
        state.inFlight = false;
        state.lastCompletedAt = Date.now();
        if (threadStates.get(threadId) !== state) return;
        if (state.pending) {
          scheduleEmit(threadId, state);
        }
      });
  }, delay);
}

export const gitStatusHandler: EventHandler<'git:changed'> = {
  name: 'emit-git-status-on-change',
  event: 'git:changed',

  action(event: GitChangedEvent, ctx) {
    const { threadId } = event;
    let state = threadStates.get(threadId);
    if (!state) {
      state = { timer: null, inFlight: false, lastCompletedAt: 0, pending: null };
      threadStates.set(threadId, state);
    }

    // Preserve `detectBranchDrift` if a Bash event coalesced with a subsequent
    // Write/external watcher event before the scan ran.
    const detectBranchDrift =
      (state.pending?.detectBranchDrift ?? false) || event.toolName === 'Bash';
    state.pending = { event, ctx, detectBranchDrift };
    scheduleEmit(threadId, state);
  },
};

/** Clear pending debounce state for a thread (e.g. on thread deletion). */
export function clearGitStatusDebounce(threadId: string): void {
  const state = threadStates.get(threadId);
  if (!state) return;
  if (state.timer) clearTimeout(state.timer);
  threadStates.delete(threadId);
}
