import { Grid2x2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { MAX_GRID_COLS, MAX_GRID_ROWS } from './grid-constants';

interface Props {
  cols: number;
  rows: number;
  onChange: (cols: number, rows: number) => void;
}

/**
 * The grid icon in the thread list's view toolbar that opens a hover-grid
 * picker for choosing the number of grid columns/rows. The current size shows
 * in its tooltip and inside the picker, not on the button. Extracted so LiveColumnsView
 * doesn't need the Popover or Grid2x2 icon.
 */
export function GridPicker({ cols, rows, onChange }: Props) {
  const [hoverCol, setHoverCol] = useState(0);
  const [hoverRow, setHoverRow] = useState(0);
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  const label = t('sidebar.gridSize', 'Grid size: {{size}}', { size: `${cols}×${rows}` });

  const displayCol = open && hoverCol > 0 ? hoverCol : cols;
  const displayRow = open && hoverRow > 0 ? hoverRow : rows;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="muted"
              size="icon-sm"
              data-testid="grid-size-picker"
              aria-label={label}
            >
              <Grid2x2 className="icon-base" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent className="w-auto" padding="md" align="end" sideOffset={4}>
        <div
          className="grid grid-cols-[repeat(var(--grid-picker-columns),1fr)] gap-1"
          style={{ '--grid-picker-columns': MAX_GRID_COLS }}
          onMouseLeave={() => {
            setHoverCol(0);
            setHoverRow(0);
          }}
        >
          {Array.from({ length: MAX_GRID_ROWS }, (_, r) =>
            Array.from({ length: MAX_GRID_COLS }, (_, c) => {
              const isHighlighted = c + 1 <= displayCol && r + 1 <= displayRow;
              return (
                <button
                  type="button"
                  aria-label={`Use a ${c + 1} by ${r + 1} grid`}
                  key={`${c}-${r}`}
                  className={cn(
                    'w-5 h-5 rounded-sm border transition-colors',
                    isHighlighted
                      ? 'bg-primary border-primary'
                      : 'bg-muted/40 border-border hover:border-muted-foreground/40',
                  )}
                  onMouseEnter={() => {
                    setHoverCol(c + 1);
                    setHoverRow(r + 1);
                  }}
                  onClick={() => {
                    onChange(c + 1, r + 1);
                    setOpen(false);
                  }}
                />
              );
            }),
          )}
        </div>
        <p className="text-muted-foreground text-2xs mt-2 text-center">
          {displayCol}×{displayRow}
        </p>
      </PopoverContent>
    </Popover>
  );
}
