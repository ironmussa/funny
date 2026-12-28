import type { FileDiffSummary } from '@funny/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { checkoutMayHaveChanged } from '@/data/git/ask';
import { askDiffSummary } from '@/data/git/diffs';
import { useFilesChanged } from '@/data/git/hooks';
import { useAdjustOnChange } from '@/hooks/use-resettable-state';
import { api } from '@/lib/api';
import { setVisibleInterval } from '@/lib/visible-interval';
import { withCleanup } from '@/lib/while-pending';
import { useReviewPaneStore } from '@/stores/review-pane-store';
import { useThreadId, useThreadStatus } from '@/stores/thread-context';

/** Stable empty Set so that referential equality is preserved across renders. */
const EMPTY_SET = new Set<string>();

// The per-session attribution logic is shared with the runtime (which snapshots
// each session's summary at completion) — see `@funny/shared`. Re-exported here
// so existing client callers keep their import path.
export { collectSessionChanges } from '@funny/shared';

/**
 * Fetch ALL file paths touched by file-modifying tool calls (Write, Edit, NotebookEdit)
 * for the active thread. Uses a dedicated API endpoint that queries the database directly,
 * so it returns complete results regardless of message pagination limits.
 */
function useThreadTouchedPaths(enabled: boolean): Set<string> {
  const threadId = useThreadId();
  const isRunning = useThreadStatus() === 'running';
  const [paths, setPaths] = useState<Set<string>>(EMPTY_SET);
  const prevRef = useRef<Set<string>>(EMPTY_SET);
  const prevThreadIdRef = useRef<string | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);

  // Cleanup cancels the request and every post-await update checks both guards.
  // react-doctor-disable-next-line no-set-state-after-await-in-effect
  useEffect(() => {
    // Clear when switching threads
    if (threadId !== prevThreadIdRef.current) {
      prevThreadIdRef.current = threadId;
      setPaths(EMPTY_SET);
      prevRef.current = EMPTY_SET;
      // Abort any in-flight request for the old thread
      abortRef.current?.abort();
      abortRef.current = null;
    }

    if (!threadId || !enabled) return;

    let cancelled = false;

    const fetchPaths = async () => {
      // Abort the previous in-flight request to prevent pileup when
      // responses are slower than the polling interval
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;

      // Background polling: never let a transient/unexpected failure surface as
      // an unhandled rejection — just skip this tick.
      let result;
      try {
        result = await api.getTouchedFiles(threadId, ac.signal);
      } catch {
        return;
      }
      if (cancelled || ac.signal.aborted) return;
      if (result.isOk()) {
        const files = result.value.files;
        // Use stable EMPTY_SET for empty results to avoid unnecessary re-renders
        if (files.length === 0) {
          if (prevRef.current.size !== 0) {
            prevRef.current = EMPTY_SET;
            setPaths(EMPTY_SET);
          }
          return;
        }
        const newPaths = new Set(files);
        const prev = prevRef.current;
        // Stable reference check
        if (newPaths.size !== prev.size || ![...newPaths].every((p) => prev.has(p))) {
          prevRef.current = newPaths;
          setPaths(newPaths);
        }
      }
    };

    fetchPaths();

    // Re-fetch periodically while the thread is running to pick up new files
    if (isRunning) {
      const stopPolling = setVisibleInterval(fetchPaths, 5000);
      return () => {
        cancelled = true;
        abortRef.current?.abort();
        stopPolling();
      };
    }

    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
  }, [threadId, isRunning, enabled]);

  return paths;
}

/**
 * The set of files this thread's agent actually modified, with diff stats.
 *
 * Cross-references the agent's touched-file tool calls against the working-tree
 * diff summary so callbacks only see files this thread changed (not unrelated
 * dirty files in the repo). Shared by the Activity pane and the in-chat
 * "changed files" completion summary.
 */
export function useThreadChangedFiles(enabled: boolean = true) {
  const threadId = useThreadId();
  const dirtySignal = useReviewPaneStore((s) => s.dirtySignal);
  const touchedPaths = useThreadTouchedPaths(enabled);
  const [files, setFiles] = useState<FileDiffSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [manualRefresh, setManualRefresh] = useState(0);

  // Clear stale data immediately when switching threads, during render
  // (react.dev "adjusting state when a prop changes").
  useAdjustOnChange([threadId], () => {
    setFiles([]);
    setLoading(!!threadId);
  });

  // No touched paths → no modified files to show, and no diff API call (see
  // the effect). This prevents unnecessary loading flickers for idle threads.
  if (threadId && touchedPaths.size === 0 && (files.length > 0 || loading)) {
    setFiles([]);
    setLoading(false);
  }

  useEffect(() => {
    if (!threadId || touchedPaths.size === 0) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      return withCleanup(
        async () => {
          try {
            const result = await askDiffSummary({ threadId, projectModeId: null });
            if (!cancelled && result.isOk()) {
              const filtered = result.value.files.filter((file) => {
                for (const path of touchedPaths) {
                  if (path.endsWith(`/${file.path}`) || path === file.path) return true;
                }
                return false;
              });
              setFiles(filtered);
            }
          } catch {
            // Keep the previous file list when the refresh fails.
          }
        },
        () => {
          // Cleanup owns cancelled, so only the live timer request clears loading.
          // react-doctor-disable-next-line no-loading-flag-reset-outside-finally
          if (!cancelled) setLoading(false);
        },
      );
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [threadId, dirtySignal, manualRefresh, touchedPaths]);

  useFilesChanged(threadId ?? undefined, null, () => setManualRefresh((n) => n + 1));

  const refresh = useCallback(() => {
    if (threadId) checkoutMayHaveChanged({ threadId, projectModeId: null });
    setManualRefresh((n) => n + 1);
  }, [threadId]);

  return { files, loading, refresh };
}
