import { SquarePen } from 'lucide-react';
import { useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { GRID_COLS_KEY, GRID_ROWS_KEY } from '@/components/live-columns/grid-constants';
import { GridPicker } from '@/components/live-columns/GridPicker';
import { CORNER_CLEARANCE, cornerClearance } from '@/components/pane-corners/corner-clearance';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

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
 * the thread list mounted, the new-thread button is in its header (the slot
 * `SidebarTopBar` registers) and the size is in its "more" menu; otherwise both are in a bar above the grid.
 */
export function GridToolbar({
  gridCols,
  gridRows,
  setGridCols,
  setGridRows,
  onNewColumn,
}: GridToolbarProps) {
  const { t } = useTranslation();
  const newThreadLabel = t('sidebar.newThread', 'New thread');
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
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="muted"
            size="icon-sm"
            data-testid="grid-new-thread"
            aria-label={newThreadLabel}
            onClick={onNewColumn}
          >
            <SquarePen className="icon-base" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{newThreadLabel}</TooltipContent>
      </Tooltip>
    </div>
  );

  if (slot) return createPortal(newThread, slot);
  return (
    <div
      ref={cornerClearance}
      className={cn(
        'border-border flex h-10 shrink-0 items-center gap-1 border-b px-3',
        CORNER_CLEARANCE,
      )}
    >
      {newThread}
      <GridPicker cols={gridCols} rows={gridRows} onChange={changeSize} />
    </div>
  );
}
