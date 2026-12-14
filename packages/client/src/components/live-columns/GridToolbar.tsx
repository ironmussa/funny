import { SquarePen } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { GRID_COLS_KEY, GRID_ROWS_KEY } from '@/components/live-columns/grid-constants';
import { GridPicker } from '@/components/live-columns/GridPicker';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { WorkbenchToggle } from '@/components/workbench/WorkbenchToggle';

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
 * thread list (the new column in its left slot, the size in its right slot,
 * both registered by `SidebarTopBar`), or as a bar above the grid while the
 * thread list is not mounted.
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
  const sizeSlot = useGridToolbarSlot((s) => s.sizeElement);
  const newColumn = (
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
  const size = (
    <div className="contents" data-testid="grid-toolbar-size">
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
      <WorkbenchToggle testId="grid-workbench-toggle" />
    </div>
  );

  if (slot && sizeSlot) {
    return (
      <>
        {createPortal(newColumn, slot)}
        {createPortal(size, sizeSlot)}
      </>
    );
  }
  return (
    <div className="border-border flex h-10 shrink-0 items-center gap-1 border-b px-3">
      {newColumn}
      {size}
    </div>
  );
}
