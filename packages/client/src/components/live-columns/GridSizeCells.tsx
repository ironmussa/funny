import { useState } from 'react';

import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

import { MAX_GRID_COLS, MAX_GRID_ROWS } from './grid-constants';
import type { GridSizeControl } from './grid-toolbar-slot';

interface Props extends GridSizeControl {
  /** In a dropdown menu each cell is a menu item, so the menu's keys reach it. */
  inMenu?: boolean;
}

/** The hover grid that picks how many columns and rows the grid view has. */
export function GridSizeCells({ cols, rows, onChange, inMenu = false }: Props) {
  const [hovered, setHovered] = useState<{ cols: number; rows: number } | null>(null);
  const shown = hovered ?? { cols, rows };

  return (
    <>
      <div
        className="grid grid-cols-[repeat(var(--grid-picker-columns),1fr)] gap-1"
        style={{ '--grid-picker-columns': MAX_GRID_COLS }}
        onMouseLeave={() => setHovered(null)}
      >
        {Array.from({ length: MAX_GRID_ROWS }, (_, r) =>
          Array.from({ length: MAX_GRID_COLS }, (_, c) => {
            const cell = { cols: c + 1, rows: r + 1 };
            const isHighlighted = cell.cols <= shown.cols && cell.rows <= shown.rows;
            const cellProps = {
              'aria-label': `Use a ${cell.cols} by ${cell.rows} grid`,
              'data-testid': `grid-size-${cell.cols}x${cell.rows}`,
              onMouseEnter: () => setHovered(cell),
              onFocus: () => setHovered(cell),
              onClick: () => onChange(cell.cols, cell.rows),
            };
            const key = `${c}-${r}`;
            return inMenu ? (
              <DropdownMenuItem
                key={key}
                size="cell"
                variant={isHighlighted ? 'cell-picked' : 'cell'}
                {...cellProps}
              />
            ) : (
              <button
                type="button"
                key={key}
                className={cn(
                  'size-5 rounded-sm border transition-colors',
                  isHighlighted
                    ? 'bg-primary border-primary'
                    : 'bg-muted/40 border-border hover:border-muted-foreground/40',
                )}
                {...cellProps}
              />
            );
          }),
        )}
      </div>
      <p className="text-muted-foreground text-2xs mt-2 text-center">
        {shown.cols}×{shown.rows}
      </p>
    </>
  );
}
