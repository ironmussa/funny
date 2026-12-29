import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { EmptyGridCell } from '@/components/live-columns/EmptyGridCell';
import { GRID_CELL_THREAD_ATTR } from '@/components/live-columns/grid-cell-in-view';
import {
  GRID_COLS_KEY,
  GRID_ROWS_KEY,
  MAX_GRID_ROWS,
} from '@/components/live-columns/grid-constants';
import {
  columnIdAllocator,
  createColumnIds,
  insertColumnId,
  isColumnEmpty,
  removeColumnId,
  resizeColumnIds,
  withInsertedColumn,
  withoutColumn,
} from '@/components/live-columns/grid-layout';
import { useGridSizeRegistration } from '@/components/live-columns/grid-size-control';
import { useGridColumnFocus } from '@/components/live-columns/grid-thread-opener';
import { GridCellDropTarget } from '@/components/live-columns/GridCellDropTarget';
import { GridColumnInsertDropTarget } from '@/components/live-columns/GridColumnInsertDropTarget';
import { ProjectPickerDialog } from '@/components/live-columns/ProjectPickerDialog';
import { ThreadColumn } from '@/components/live-columns/ThreadColumn';
import { useCellCreateHandlers } from '@/components/live-columns/use-cell-create-handlers';
import { useGridColumnsInScope } from '@/components/live-columns/use-grid-columns-in-scope';
import { useGridDragMonitor } from '@/components/live-columns/use-grid-drag-monitor';
import { useGridNewColumnShortcut } from '@/components/live-columns/use-grid-new-column-shortcut';
import { useGridOffscreenColumns } from '@/components/live-columns/use-grid-offscreen-columns';
import { useGridRevealColumn } from '@/components/live-columns/use-grid-reveal-column';
import { useGridScopeFirstThread } from '@/components/live-columns/use-grid-scope-first-thread';
import {
  useGridNewThreadRegistration,
  useGridThreadBesideRegistration,
  useGridThreadOpenerRegistration,
  useGridThreadRemoverRegistration,
} from '@/components/live-columns/use-grid-thread-opener-registration';
import { useGridThreadSearch } from '@/components/live-columns/use-grid-thread-search';
import { useGridUrlSelection } from '@/components/live-columns/use-grid-url-selection';
import { useRevealPickedProject } from '@/components/live-columns/use-reveal-picked-project';
import { ThreadSearchDialog } from '@/components/ThreadSearchDialog';
import { useAskOpenThread } from '@/data/git/hooks';
import { useProjects } from '@/data/projects/hooks';
import { isProjectListed } from '@/data/threads/read';
import { useImageLightbox } from '@/hooks/use-image-lightbox';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { createClientLogger } from '@/lib/client-logger';
import {
  firstPlacedThreadId,
  resolveGridSelection,
  threadAfterClosing,
} from '@/lib/grid-selection';
import { GRID_CELLS_KEY, getGridCells, type GridCellAssignments } from '@/lib/grid-storage';
import { ThreadProvider } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

const log = createClientLogger('LiveColumnsView');

const allocColumnId = columnIdAllocator();

/** Shown when the project scope hides every column of the grid. */
function GridScopeEmpty({ visibleColumnCount }: { visibleColumnCount: number }) {
  const { t } = useTranslation();
  if (visibleColumnCount > 0) return null;
  return (
    <div
      className="text-muted-foreground flex flex-1 items-center justify-center p-6 text-sm"
      data-testid="grid-scope-empty"
    >
      {t('live.noColumnsInScope', 'No columns in the selected projects')}
    </div>
  );
}

/** `cells` with `threadId` in `cellIndex` only (moved there if it sat elsewhere). */
function placeThreadInCell(
  cells: GridCellAssignments,
  cellIndex: number,
  threadId: string,
): GridCellAssignments {
  const updated = Object.fromEntries(Object.entries(cells).filter(([, id]) => id !== threadId));
  updated[String(cellIndex)] = threadId;
  return updated;
}

/** A cell's key: its thread's, so the thread keeps its column when cells move. */
function gridCellKey(threadId: string | undefined, row: number): string {
  return threadId ? `col-${threadId}` : `empty-${row}`;
}

/** `remove` when column `col` holds no thread and is not the grid's only column. */
function closeEmptyColumn(
  cells: GridCellAssignments,
  col: number,
  cols: number,
  rows: number,
  remove: () => void,
): (() => void) | undefined {
  return cols > 1 && isColumnEmpty(cells, col, cols, rows) ? remove : undefined;
}

/** When the focused thread is about to leave the grid, moves the focus and the cursor to the next one. */
function passFocusOnClose(closing: Parameters<typeof threadAfterClosing>[0]): void {
  const { gridSelectedThreadId, setGridSelectedThreadId } = useUIStore.getState();
  const closed = closing.cells[String(closing.cellIndex)];
  if (!closed || closed !== gridSelectedThreadId) return;
  const next = threadAfterClosing(closing);
  setGridSelectedThreadId(next);
  if (next) useGridColumnFocus.getState().requestFocus(next);
  log.info({ closed, next }, 'grid.focus_after_close');
}

/** The column count the grid was left with (2 by default). */
function savedGridCols(): number {
  const saved = localStorage.getItem(GRID_COLS_KEY);
  return saved ? Math.max(Number(saved) || 1, 1) : 2;
}

/** The row count the grid was left with (2 by default, at most `MAX_GRID_ROWS`). */
function savedGridRows(): number {
  const saved = localStorage.getItem(GRID_ROWS_KEY);
  return saved ? Math.min(Math.max(Number(saved), 1), MAX_GRID_ROWS) : 2;
}

/**
 * The grid's columns and rows, starting from the size it was left with. Each
 * column has a stable id, so removing or inserting a column doesn't shift the
 * React keys of the surviving ones (which would unmount/remount their
 * ThreadColumns and evict/refetch thread payloads).
 */
function useGridSize() {
  const [columnIds, setColumnIds] = useState<string[]>(() =>
    createColumnIds(savedGridCols(), allocColumnId),
  );
  const setGridCols = useCallback((nextCols: number) => {
    setColumnIds((prev) => resizeColumnIds(prev, nextCols, allocColumnId));
  }, []);
  const insertColumnAt = useCallback((insertIndex: number) => {
    setColumnIds((prev) => insertColumnId(prev, insertIndex, allocColumnId()));
  }, []);
  const removeColumnAt = useCallback((col: number) => {
    setColumnIds((prev) => removeColumnId(prev, col));
  }, []);
  const [gridRows, setGridRows] = useState(savedGridRows);
  return {
    columnIds,
    gridCols: columnIds.length,
    setGridCols,
    insertColumnAt,
    removeColumnAt,
    gridRows,
    setGridRows,
  };
}

/** Refetches the threads of a column back on screen that missed events meanwhile. */
function refreshStaleThreads(column: Element): void {
  for (const cell of column.querySelectorAll(`[${GRID_CELL_THREAD_ATTR}]`)) {
    const threadId = cell.getAttribute(GRID_CELL_THREAD_ATTR);
    if (threadId) void useThreadStore.getState().refreshIfStale(threadId);
  }
}

export function LiveColumnsView() {
  useMinuteTick();
  const projects = useProjects();
  const loadThreadsForProject = useThreadStore((s) => s.loadThreadsForProject);
  const {
    columnIds,
    gridCols,
    setGridCols,
    insertColumnAt,
    removeColumnAt,
    gridRows,
    setGridRows,
  } = useGridSize();

  // Load threads once for any project that hasn't been loaded yet (no polling —
  // WS events keep the store in sync after the initial load).
  const projectIdsKey = useMemo(() => projects.map((p) => p.id).join(','), [projects]);
  useEffect(() => {
    for (const projectId of projectIdsKey.split(',')) {
      if (projectId && !isProjectListed(projectId)) {
        loadThreadsForProject(projectId);
      }
    }
  }, [projectIdsKey, loadThreadsForProject]);

  // --- Image lightbox (shared across all columns) ---
  const { openLightbox, lightbox } = useImageLightbox();

  const [gridCells, setGridCells] = useState<GridCellAssignments>(getGridCells);
  // Threads currently placed in the grid — used by the per-cell thread picker
  // to flag entries that are already on screen.
  const gridThreadIds = useMemo(() => new Set(Object.values(gridCells)), [gridCells]);

  // --- Selected thread (drives the consolidated header actions + right pane) ---
  const gridSelectedThreadId = useUIStore((s) => s.gridSelectedThreadId);
  const setGridSelectedThreadId = useUIStore((s) => s.setGridSelectedThreadId);
  const initedSelectionRef = useRef(false);
  const prevHadThreadsRef = useRef(false);

  // Keep the selection valid and auto-select the first occupied cell at
  // load time (and when threads first appear in a previously-empty grid).
  // Closing the selected thread moves the selection itself (passFocusOnClose).
  useEffect(() => {
    const current = useUIStore.getState().gridSelectedThreadId;
    const next = resolveGridSelection({
      current,
      placedIds: gridThreadIds,
      firstPlaced: firstPlacedThreadId(gridCells, gridCols, gridRows),
      inited: initedSelectionRef.current,
      prevHadThreads: prevHadThreadsRef.current,
    });
    if (next !== current) setGridSelectedThreadId(next);
    initedSelectionRef.current = true;
    prevHadThreadsRef.current = gridThreadIds.size > 0;
  }, [gridThreadIds, gridCells, gridCols, gridRows, setGridSelectedThreadId]);

  useAskOpenThread(gridSelectedThreadId);
  // Tracks cells where the user has pre-selected a project (via the header
  // "+") but hasn't typed a prompt yet. The EmptyGridCell uses this to skip
  // the project picker and jump straight to the prompt input — same flow as
  // clicking "New thread" in an empty cell.
  const [pendingProjectByCell, setPendingProjectByCell] = useState<Record<number, string>>({});

  // Shared project-picker dialog. The same modal is used by the header "+",
  // the per-cell "New thread" button, and the Ctrl+N shortcut. The target
  // tells us what to do once the user picks a project.
  const [pickerTarget, setPickerTarget] = useState<
    { kind: 'new-column' } | { kind: 'cell'; cellIndex: number } | null
  >(null);

  useEffect(() => {
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify(gridCells));
  }, [gridCells]);

  const revealPickedProject = useRevealPickedProject();
  const presetProjectInCell = useCallback(
    (cellIndex: number, projectId: string) => {
      revealPickedProject(projectId);
      setPendingProjectByCell((prev) => ({ ...prev, [cellIndex]: projectId }));
    },
    [revealPickedProject],
  );

  const assignThreadToCell = useCallback(
    (cellIndex: number, threadId: string) => {
      setGridCells((prev) => placeThreadInCell(prev, cellIndex, threadId));
      // Focus the freshly placed thread (created or loaded) so its header
      // action icons surface — auto-select otherwise only fires on the
      // empty→non-empty transition, leaving new threads in a populated grid
      // unselected.
      setGridSelectedThreadId(threadId);
    },
    [setGridSelectedThreadId],
  );
  useGridThreadOpenerRegistration(setGridCells, setGridSelectedThreadId, gridCols * gridRows);

  const cellCreate = useCellCreateHandlers({
    gridCells,
    setGridCells,
    setPendingProjectByCell,
    assignThreadToCell,
    setGridSelectedThreadId,
  });

  // The project scope picked in the sidebar narrows the grid as it narrows the thread list.
  const visibleColumns = useGridColumnsInScope(
    columnIds,
    gridCells,
    pendingProjectByCell,
    gridRows,
  );

  const handleRemoveFromGrid = useCallback(
    (cellIndex: number) => {
      passFocusOnClose({
        cells: gridCells,
        cellIndex,
        cols: gridCols,
        rows: gridRows,
        visibleCols: visibleColumns.map(({ c }) => c),
      });
      const updated = { ...gridCells };
      delete updated[String(cellIndex)];

      const col = cellIndex % gridCols;

      if (gridCols <= 1) {
        setGridCells(updated);
        return;
      }

      if (!isColumnEmpty(updated, col, gridCols, gridRows)) {
        setGridCells(updated);
        return;
      }

      const newCols = gridCols - 1;
      setGridCells(withoutColumn(updated, col, gridCols));
      removeColumnAt(col);
      setPendingProjectByCell((prevPending) => withoutColumn(prevPending, col, gridCols));
      localStorage.setItem(GRID_COLS_KEY, String(newCols));
    },
    [gridCells, gridCols, gridRows, visibleColumns, removeColumnAt],
  );
  useGridThreadRemoverRegistration(gridCells, handleRemoveFromGrid);

  // Header "+" flow: append a column composing on the project in its top cell (the
  // user types the prompt there, as in EmptyGridCell); no draft thread up front.
  // A thread about an issue comes with the prompt's start.
  const { presetPrompt } = cellCreate;
  const addColumn = useCallback(
    (pid: string, prompt?: string, worktree?: boolean) => {
      const insertIndex = gridCols;
      revealPickedProject(pid);
      setGridCells((prev) => withInsertedColumn(prev, insertIndex, gridCols));
      setPendingProjectByCell((prev) => ({
        ...withInsertedColumn(prev, insertIndex, gridCols),
        [insertIndex]: pid,
      }));
      if (prompt !== undefined) presetPrompt(insertIndex, prompt, worktree);
      insertColumnAt(insertIndex);
      localStorage.setItem(GRID_COLS_KEY, String(gridCols + 1));
      log.info({ projectId: pid, cellIndex: insertIndex }, 'header preset project for new column');
      return insertIndex;
    },
    [gridCols, insertColumnAt, revealPickedProject, presetPrompt],
  );
  useGridNewThreadRegistration({ gridCells, setGridCells, presetProjectInCell, addColumn });

  const handlePickerSelect = useCallback(
    (projectId: string) => {
      const target = pickerTarget;
      if (!target) return;
      if (target.kind === 'new-column') {
        addColumn(projectId);
      } else {
        presetProjectInCell(target.cellIndex, projectId);
      }
      setPickerTarget(null);
    },
    [pickerTarget, addColumn, presetProjectInCell],
  );
  const openNewColumnPicker = useCallback(() => setPickerTarget({ kind: 'new-column' }), []);
  useGridSizeRegistration({ gridCols, gridRows, setGridCols, setGridRows });
  useGridNewColumnShortcut({
    gridCells,
    setGridCells,
    openNewColumnPicker,
    addColumn,
    presetProjectInCell,
    pickProjectForCell: (cellIndex) => setPickerTarget({ kind: 'cell', cellIndex }),
  });

  // Ctrl+Alt+L / Ctrl+Shift+L: search a thread in a popup, open it in a new column.
  const columnInserts = { gridCols, setGridCells, setPendingProjectByCell, insertColumnAt };
  const threadSearch = useGridThreadSearch({ gridThreadIds, ...columnInserts });
  // A fork made in a column opens in a new column beside it.
  useGridThreadBesideRegistration({ gridCells, ...columnInserts });
  // The selected thread in the URL (`?thread=<id>`), so the grid's address can be copied.
  useGridUrlSelection(gridSelectedThreadId);

  const isDragging = useGridDragMonitor({
    gridCells,
    pendingProjectByCell,
    gridCols,
    gridRows,
    setGridCells,
    setPendingProjectByCell,
    onInsertColumn: insertColumnAt,
    onRemoveColumn: removeColumnAt,
  });

  // A scope that hides every column opens its first thread in a new column.
  useGridScopeFirstThread(visibleColumns.length, threadSearch.onSelect);

  const gridContainerRef = useGridRevealColumn(columnIds, gridCells, gridSelectedThreadId);
  useGridOffscreenColumns(
    gridContainerRef,
    visibleColumns.map(({ colId }) => colId).join(','),
    refreshStaleThreads,
  );

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden" data-testid="grid-view">
      <div
        ref={gridContainerRef}
        data-testid="grid-container"
        data-grid-scroller
        className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden"
      >
        <div className="flex h-full">
          <GridColumnInsertDropTarget insertIndex={0} isDragging={isDragging} />
          <GridScopeEmpty visibleColumnCount={visibleColumns.length} />
          {visibleColumns.flatMap(({ colId, c }) => [
            // A column scrolled out of view skips style, layout and paint
            // (content-visibility) but stays mounted, so its scroll position,
            // composer and terminal state survive. The grid measured ~20k
            // elements with several columns open, most of them off screen.
            // `auto` alone still renders a viewport past each edge, so a column
            // more than one column away is hidden (useGridOffscreenColumns).
            <div
              key={colId}
              className="divide-border flex h-full min-w-[min(650px,100%)] flex-1 flex-col divide-y [contain-intrinsic-size:auto_650px] [content-visibility:auto] data-[offscreen]:[content-visibility:hidden]"
              data-testid={`grid-col-${c}`}
              data-grid-column
            >
              {Array.from({ length: gridRows }, (_, r) => {
                const cellIndex = r * gridCols + c;
                const threadId = gridCells[String(cellIndex)];
                return (
                  <GridCellDropTarget key={gridCellKey(threadId, r)} cellIndex={cellIndex}>
                    {threadId ? (
                      <ThreadColumn
                        threadId={threadId}
                        cellIndex={cellIndex}
                        alone={gridThreadIds.size === 1}
                        onRemove={handleRemoveFromGrid}
                        onOpenLightbox={openLightbox}
                      />
                    ) : (
                      // Isolate the compose cell from the app-level thread
                      // context (which follows the grid-selected thread) — a new
                      // thread must not inherit the selected thread's queue /
                      // context. See `grid-thread-actions`.
                      <ThreadProvider threadId={null}>
                        <EmptyGridCell
                          cellIndex={cellIndex}
                          {...cellCreate.propsFor(cellIndex)}
                          onLoadExisting={(existingId) => assignThreadToCell(cellIndex, existingId)}
                          initialProjectId={pendingProjectByCell[cellIndex]}
                          onRequestPickProject={() => setPickerTarget({ kind: 'cell', cellIndex })}
                          onClose={closeEmptyColumn(gridCells, c, gridCols, gridRows, () =>
                            handleRemoveFromGrid(cellIndex),
                          )}
                        />
                      </ThreadProvider>
                    )}
                  </GridCellDropTarget>
                );
              })}
            </div>,
            <GridColumnInsertDropTarget
              key={`insert-${colId}`}
              insertIndex={c + 1}
              isDragging={isDragging}
              divider={c < columnIds.length - 1}
            />,
          ])}
        </div>
      </div>

      <ProjectPickerDialog
        open={pickerTarget !== null}
        onOpenChange={(v) => {
          if (!v) setPickerTarget(null);
        }}
        onSelect={handlePickerSelect}
        preselectedThreadId={gridSelectedThreadId}
      />

      <ThreadSearchDialog {...threadSearch} />

      {lightbox}
    </div>
  );
}
