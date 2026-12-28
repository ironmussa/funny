import { useEffect, useLayoutEffect, useRef } from 'react';

import { viewCheckoutKey } from '@/data/git/ask';
import { readThreadRow } from '@/data/threads/read';
import { useReviewPaneStore } from '@/stores/review-pane-store';

/** Whether the view of `id` (a thread, or a project with none open) is of one of the folders. */
function showsOneOf(id: string, checkouts: readonly string[]): boolean {
  if (checkouts.length === 0) return false;
  const view = readThreadRow(id)
    ? { threadId: id, projectModeId: null }
    : { threadId: undefined, projectModeId: id };
  return checkouts.includes(viewCheckoutKey(view));
}

/**
 * Triggers `onRefresh` (debounced) whenever a file-modifying tool call
 * is detected for the given threadId.
 *
 * The debounce uses a trailing-edge strategy: each new dirty signal
 * restarts the timer. This coalesces rapid tool executions (e.g., 10
 * Write calls in 5 seconds) into a single diff fetch.
 *
 * After a refresh, the next one waits `minIntervalMs`: an agent that edits a
 * file every few seconds outlasts any debounce, and each of its tool calls
 * asked for a diff summary that the next one aborted or replaced (678 requests
 * for one thread in five hours, 523 of them within 3 s of another). A signal
 * that arrives while waiting is not lost: it refreshes when the wait ends.
 *
 * When `isVisible` is false (pane hidden), dirty signals are tracked
 * but the timer is not started. Instead, a pending flag is set so that
 * the next time the pane becomes visible, the refresh fires immediately.
 */
export function useAutoRefreshDiff(
  threadId: string | undefined,
  onRefresh: () => void,
  debounceMs = 1000,
  isVisible = true,
  minIntervalMs = 5000,
) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Runs from a refresh until the next one is allowed; non-null while waiting.
  const cooldownRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingAfterCooldownRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);
  useLayoutEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);
  const pendingWhileHiddenRef = useRef(false);

  const fireRef = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    fireRef.current = () => {
      onRefreshRef.current();
      if (minIntervalMs <= 0) return;
      cooldownRef.current = setTimeout(() => {
        cooldownRef.current = null;
        if (!pendingAfterCooldownRef.current) return;
        pendingAfterCooldownRef.current = false;
        fireRef.current();
      }, minIntervalMs);
    };
  }, [minIntervalMs]);

  // A wait belongs to one thread: another thread's first refresh is not held.
  useEffect(() => {
    return () => {
      if (cooldownRef.current) clearTimeout(cooldownRef.current);
      cooldownRef.current = null;
      pendingAfterCooldownRef.current = false;
    };
  }, [threadId]);

  const dirtySignal = useReviewPaneStore((s) => s.dirtySignal);
  const dirtyThreadId = useReviewPaneStore((s) => s.dirtyThreadId);
  const dirtyCheckouts = useReviewPaneStore((s) => s.dirtyCheckouts);

  useEffect(() => {
    // Only react if the dirty signal is for our thread, or for the folder it is in
    if (!threadId || dirtySignal === 0) return;
    if (dirtyThreadId !== threadId && !showsOneOf(threadId, dirtyCheckouts)) return;

    // If the pane is hidden, just mark as pending for when it becomes visible
    if (!isVisible) {
      pendingWhileHiddenRef.current = true;
      return;
    }

    // A refresh just ran: this signal refreshes when its wait ends.
    if (cooldownRef.current) {
      pendingAfterCooldownRef.current = true;
      return;
    }

    // Clear any existing timer (restart debounce on each new signal)
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }

    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      fireRef.current();
    }, debounceMs);

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [dirtySignal, dirtyThreadId, dirtyCheckouts, threadId, debounceMs, isVisible]);

  // When the pane becomes visible with a pending refresh, fire immediately
  useEffect(() => {
    if (isVisible && pendingWhileHiddenRef.current) {
      pendingWhileHiddenRef.current = false;
      if (cooldownRef.current) pendingAfterCooldownRef.current = true;
      else fireRef.current();
    }
  }, [isVisible]);
}
