import { Plus } from 'lucide-react';
import { createPortal } from 'react-dom';

import {
  GRID_COLS_KEY,
  GRID_ROWS_KEY,
  MAX_GRID_COLS,
} from '@/components/live-columns/grid-constants';
import { GridPicker } from '@/components/live-columns/GridPicker';
import { Button } from '@/components/ui/button';

import { useGridToolbarSlot } from './grid-toolbar-slot';

interface GridToolbarProps {
  gridCols: number;
  gridRows: number;
  setGridCols: (cols: number) => void;
  setGridRows: (rows: number) => void;
  onNewColumn: () => void;
}

/**
 * The grid's controls: a new column and the grid size. Shown at the top of the
 * thread list (the slot `SidebarTopBar` registers), or as a bar above the grid
 * while the thread list is not mounted.
 */
export function GridToolbar({
  gridCols,
  gridRows,
  setGridCols,
  setGridRows,
  onNewColumn,
}: GridToolbarProps) {
  const slot = useGridToolbarSlot((s) => s.element);
  const controls = (
    <div className="flex items-center gap-1" data-testid="grid-toolbar">
      <Button
        variant="outline"
        size="icon"
        className="size-7"
        data-testid="grid-new-thread"
        disabled={gridCols >= MAX_GRID_COLS}
        onClick={onNewColumn}
      >
        <Plus className="icon-base" />
      </Button>
      <GridPicker
        cols={gridCols}
        rows={gridRows}
        onChange={(c, r) => {
          setGridCols(c);
          setGridRows(r);
          localStorage.setItem(GRID_COLS_KEY, String(c));
          localStorage.setItem(GRID_ROWS_KEY, String(r));
        }}
      />
    </div>
  );

  if (slot) return createPortal(controls, slot);
  return (
    <div className="border-border flex shrink-0 items-center border-b px-4 py-2">{controls}</div>
  );
}
