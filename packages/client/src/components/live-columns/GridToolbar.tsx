import { SquarePen } from 'lucide-react';
import { useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { GRID_COLS_KEY, GRID_ROWS_KEY } from '@/components/live-columns/grid-constants';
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
 * The grid's controls: a new thread (in a new column) and the grid size. With
 * the thread list mounted, the new-thread button is the first one of its header
 * (the slot `SidebarTopBar` registers) and the size is in its "more" menu;
 * otherwise both are in a bar above the grid.
 */
export function GridToolbar({
  gridCols,
  gridRows,
  setGridCols,
  setGridRows,
  onNewColumn,
}: GridToolbarProps) {
  const { t } = useTranslation();
  const slot = useGridToolbarSlot((s) => s.element);
  const setSize = useGridToolbarSlot((s) => s.setSize);

  const changeSize = useCallback(
    (cols: number, rows: number) => {
      setGridCols(cols);
      setGridRows(rows);
      localStorage.setItem(GRID_COLS_KEY, String(cols));
      localStorage.setItem(GRID_ROWS_KEY, String(rows));
    },
    [setGridCols, setGridRows],
  );

  useEffect(() => {
    setSize({ cols: gridCols, rows: gridRows, onChange: changeSize });
    return () => setSize(null);
  }, [gridCols, gridRows, changeSize, setSize]);

  const newThread = (
    <div className="contents" data-testid="grid-toolbar">
      <Button
        variant="outline"
        size="sm"
        gap="snug"
        className="min-w-0"
        data-testid="grid-new-thread"
        onClick={onNewColumn}
      >
        <SquarePen className="icon-base" />
        <span className="truncate">{t('sidebar.newThread', 'New thread')}</span>
      </Button>
    </div>
  );

  if (slot) return createPortal(newThread, slot);
  return (
    <div className="border-border flex h-10 shrink-0 items-center gap-1 border-b px-3">
      {newThread}
      <GridPicker cols={gridCols} rows={gridRows} onChange={changeSize} />
    </div>
  );
}
