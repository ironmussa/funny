import { Grid2x2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import type { GridSizeControl } from './grid-toolbar-slot';
import { GridSizeCells } from './GridSizeCells';

/**
 * The grid size as a button of its own, for the bar above the grid while the
 * thread list (whose "more" menu holds the size) is not mounted. The current
 * size shows in its tooltip and inside the picker, not on the button.
 */
export function GridPicker({ cols, rows, onChange }: GridSizeControl) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  const label = t('sidebar.gridSize', 'Grid size: {{size}}', { size: `${cols}×${rows}` });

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
        <GridSizeCells
          cols={cols}
          rows={rows}
          onChange={(nextCols, nextRows) => {
            onChange(nextCols, nextRows);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
