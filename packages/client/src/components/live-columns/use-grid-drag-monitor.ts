import { monitorForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

import { GRID_COLS_KEY } from '@/components/live-columns/grid-constants';
import {
  withEmptiedColumnClosed,
  withInsertedColumn,
  withThreadDroppedOnCell,
} from '@/components/live-columns/grid-layout';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { createClientLogger } from '@/lib/client-logger';
import { saveGridValue, type GridCellAssignments } from '@/lib/grid-storage';

const log = createClientLogger('LiveColumnsView');

type GridDropTarget = { kind: 'cell'; cellIndex: number } | { kind: 'insert'; insertIndex: number };

interface GridDragMonitorInput {
  gridCells: GridCellAssignments;
  pendingProjectByCell: Record<number, string>;
  gridCols: number;
  gridRows: number;
  setGridCells: Dispatch<SetStateAction<GridCellAssignments>>;
  setPendingProjectByCell: Dispatch<SetStateAction<Record<number, string>>>;
  onInsertColumn: (insertIndex: number) => void;
  onRemoveColumn: (col: number) => void;
}

/**
 * Moves grid threads on drop: onto a cell (swapping with its thread when the
 * drag started inside the grid) or into a new column. The column the thread
 * left closes when nothing is left in it, as "Remove from grid" does, so a
 * move never leaves an empty column behind. Returns whether a grid thread is
 * being dragged.
 */
export function useGridDragMonitor({
  gridCells,
  pendingProjectByCell,
  gridCols,
  gridRows,
  setGridCells,
  setPendingProjectByCell,
  onInsertColumn,
  onRemoveColumn,
}: GridDragMonitorInput) {
  const [isDragging, setIsDragging] = useState(false);

  /** Commit a move whose source column (in a `cols`-column layout) may now be empty. */
  const commit = useStableCallback(
    (
      cells: GridCellAssignments,
      pending: Record<number, string>,
      cols: number,
      sourceCol: number | null,
    ) => {
      const closed =
        sourceCol === null
          ? { cells, pending, cols, removed: null }
          : withEmptiedColumnClosed(cells, pending, sourceCol, cols, gridRows);
      setGridCells(closed.cells);
      setPendingProjectByCell(closed.pending);
      if (closed.removed !== null) {
        onRemoveColumn(closed.removed);
        log.info({ col: closed.removed }, 'grid.close_column_left_by_drag');
      }
      if (closed.cols !== gridCols) saveGridValue(GRID_COLS_KEY, String(closed.cols));
    },
  );

  const onDrop = useStableCallback((threadId: string, target: GridDropTarget) => {
    if (target.kind === 'cell') {
      const dropped = withThreadDroppedOnCell(gridCells, threadId, target.cellIndex, gridCols);
      commit(dropped.cells, pendingProjectByCell, gridCols, dropped.sourceCol);
      return;
    }

    const { insertIndex } = target;
    const sourceKey = Object.keys(gridCells).find((key) => gridCells[key] === threadId);
    const oldSourceCol = sourceKey === undefined ? null : Number(sourceKey) % gridCols;
    const withoutSource = Object.fromEntries(
      Object.entries(gridCells).filter(([, val]) => val !== threadId),
    );
    const cells = {
      ...withInsertedColumn(withoutSource, insertIndex, gridCols),
      [String(insertIndex)]: threadId,
    };
    const pending = withInsertedColumn(pendingProjectByCell, insertIndex, gridCols);
    onInsertColumn(insertIndex);
    // The source column shifts one step right when the new one went before it.
    const sourceCol =
      oldSourceCol === null || oldSourceCol < insertIndex ? oldSourceCol : oldSourceCol + 1;
    commit(cells, pending, gridCols + 1, sourceCol);
  });

  useEffect(() => {
    return monitorForElements({
      onDragStart: ({ source }) => {
        if (source.data.type === 'grid-thread') setIsDragging(true);
      },
      onDrop: ({ source, location }) => {
        setIsDragging(false);
        if (source.data.type !== 'grid-thread') return;
        const targets = location.current.dropTargets;
        if (!targets.length) return;
        const data = targets[0].data;
        // SAFETY: every 'grid-thread' draggable (ThreadColumn, useGridThreadDrag)
        // puts the thread id string in `threadId`.
        const threadId = source.data.threadId as string;
        if (data.type === 'grid-cell') {
          // SAFETY: GridCellDropTarget's 'grid-cell' data carries its `cellIndex: number` prop.
          onDrop(threadId, { kind: 'cell', cellIndex: data.cellIndex as number });
        } else if (data.type === 'grid-col-insert') {
          // SAFETY: GridColumnInsertDropTarget's 'grid-col-insert' data carries its
          // `insertIndex: number` prop.
          onDrop(threadId, { kind: 'insert', insertIndex: data.insertIndex as number });
        }
      },
    });
  }, [onDrop]);

  return isDragging;
}
