import type { ReactNode, SyntheticEvent } from 'react';

import { badgeVariants } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/** Keeps a click or key press on the chip (or its portaled popover) from reaching the row. */
const stopRowEvent = (e: SyntheticEvent) => e.stopPropagation();

/**
 * What a thread has running (commands, GitHub Actions runs) as an outlined chip
 * (the git stats chip's look): an icon, plus `×n` when more than one runs. A
 * click (not a hover) opens the details, above the chip for every kind; the
 * click never reaches the row, so it does not open the thread.
 */
export function ActivityChipPopover({
  icon,
  label,
  count,
  testIds,
  open,
  onOpenChange,
  children,
}: {
  icon: ReactNode;
  label: string;
  count: number;
  testIds: { chip: string; count: string; popover: string };
  /** Only for a chip whose content closes the popover. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={testIds.chip}
          aria-label={label}
          onClick={stopRowEvent}
          onKeyDown={stopRowEvent}
          className={cn(
            badgeVariants({ variant: 'chip', size: 'stat-group' }),
            'text-status-info hover:bg-chip/80 cursor-pointer',
          )}
        >
          {icon}
          {count > 1 && (
            <span className="font-mono" data-testid={testIds.count}>
              ×{count}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        padding="sm"
        className="w-auto max-w-sm"
        onClick={stopRowEvent}
        onKeyDown={stopRowEvent}
        data-testid={testIds.popover}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
