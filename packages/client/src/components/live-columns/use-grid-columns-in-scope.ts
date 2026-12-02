import { useMemo } from 'react';

import { columnsOutOfScope } from '@/components/live-columns/grid-layout';
import { useProjectScope } from '@/hooks/use-project-scope';
import type { GridCellAssignments } from '@/lib/grid-storage';
import { useThreadsByProject } from '@/lib/thread-selectors';

/**
 * The grid columns the project scope (picked in the sidebar) shows, with their
 * index: it hides a column whose threads are all in other projects. Hidden
 * columns stay in the layout, so clearing the pick brings them back in place.
 */
export function useGridColumnsInScope(
  columnIds: readonly string[],
  gridCells: GridCellAssignments,
  pendingProjectByCell: Record<number, string>,
  gridRows: number,
): { colId: string; c: number }[] {
  const gridCols = columnIds.length;
  const { projectIds } = useProjectScope();
  const threadsByProject = useThreadsByProject();
  const projectOfThread = useMemo(() => {
    const byThread = new Map<string, string>();
    for (const [projectId, threads] of Object.entries(threadsByProject)) {
      for (const thread of threads) byThread.set(thread.id, projectId);
    }
    return (threadId: string) => byThread.get(threadId);
  }, [threadsByProject]);
  return useMemo(() => {
    const hidden = columnsOutOfScope(
      gridCells,
      pendingProjectByCell,
      gridCols,
      gridRows,
      projectOfThread,
      projectIds,
    );
    return columnIds.flatMap((colId, c) => (hidden.has(c) ? [] : [{ colId, c }]));
  }, [columnIds, gridCells, pendingProjectByCell, gridCols, gridRows, projectOfThread, projectIds]);
}
