import type { Thread } from '@funny/shared';
import { useEffect, useMemo, useRef } from 'react';

import { useLoadedThreadsIn } from '@/data/threads/hooks';
import { selectActivityThreads } from '@/data/threads/views';
import { useProjectScope } from '@/hooks/use-project-scope';
import { createClientLogger } from '@/lib/client-logger';
import { isAutomatedThread, isScratch } from '@/lib/thread-variant';
import { useActivitySortStore } from '@/stores/activity-sort-store';

const log = createClientLogger('LiveColumnsView');

/**
 * The thread the grid opens when the project scope hides every column: the
 * first one the sidebar's thread list shows for that scope (same filter and
 * sort), or null when the scope is every project, a column is still shown, or
 * the scope has no thread loaded yet.
 */
export function scopeFirstThreadToOpen(input: {
  scope: readonly string[];
  visibleColumnCount: number;
  threads: readonly Thread[];
  sort: Parameters<typeof selectActivityThreads>[1];
}): string | null {
  if (input.scope.length === 0 || input.visibleColumnCount > 0) return null;
  const candidates = input.threads.filter((th) => !isAutomatedThread(th) && !isScratch(th));
  return selectActivityThreads(candidates, input.sort, 1).threads[0]?.id ?? null;
}

/**
 * When the project scope picked in the sidebar hides every column of the grid,
 * opens the scope's first thread in a new column, so the grid is not left
 * empty. Once per scope: closing that column does not bring it back until the
 * scope changes.
 */
export function useGridScopeFirstThread(
  visibleColumnCount: number,
  openInNewColumn: (threadId: string) => void,
) {
  const { projectIds } = useProjectScope();
  const threads = useLoadedThreadsIn(projectIds);
  const sort = useActivitySortStore((s) => s.sort);
  const scopeKey = projectIds.join(',');
  const handledScopeRef = useRef<string | null>(null);
  const threadId = useMemo(
    () => scopeFirstThreadToOpen({ scope: projectIds, visibleColumnCount, threads, sort }),
    [projectIds, visibleColumnCount, threads, sort],
  );

  useEffect(() => {
    if (handledScopeRef.current === scopeKey) return;
    // A shown column (or every project) settles this scope; no thread yet waits for the list.
    if (projectIds.length === 0 || visibleColumnCount > 0) {
      handledScopeRef.current = scopeKey;
      return;
    }
    if (!threadId) return;
    handledScopeRef.current = scopeKey;
    log.info({ threadId, scope: scopeKey }, 'grid.open_first_thread_in_scope');
    openInNewColumn(threadId);
  }, [scopeKey, projectIds.length, visibleColumnCount, threadId, openInNewColumn]);
}
