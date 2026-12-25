import { useState } from 'react';

import { DropdownMenuItem } from '@/components/ui/dropdown-menu';

import { MAX_GRID_COLS, MAX_GRID_ROWS } from './grid-constants';
import type { GridSizeControl } from './grid-size-control';

/** The hover grid that picks how many columns and rows the grid view has. Each cell is a menu item, so the menu's keys reach it. */
export function GridSizeCells({ cols, rows, onChange }: GridSizeControl) {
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
            return (
              <DropdownMenuItem
                key={`${c}-${r}`}
                size="cell"
                variant={isHighlighted ? 'cell-picked' : 'cell'}
                aria-label={`Use a ${cell.cols} by ${cell.rows} grid`}
                data-testid={`grid-size-${cell.cols}x${cell.rows}`}
                onMouseEnter={() => setHovered(cell)}
                onFocus={() => setHovered(cell)}
                onClick={() => onChange(cell.cols, cell.rows)}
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
