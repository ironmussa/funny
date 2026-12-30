import type { ReactNode, SyntheticEvent } from 'react';

import { badgeVariants } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useTooltipsOff } from '@/components/ui/tooltip';
import { keepKeysInside } from '@/lib/keep-keys-inside';
import { cn } from '@/lib/utils';

/** Keeps a click on the chip (or its portaled popover) from reaching the row. */
const stopRowEvent = (e: SyntheticEvent) => e.stopPropagation();

/**
 * What a thread has running (commands, GitHub Actions runs) as an outlined chip
 * (the git stats chip's look): an icon, plus `×n` when more than one runs. A
 * click (not a hover) opens the details, above the chip for every kind; the
 * click never reaches the row, so it does not open the thread. In a row whose
 * card tells the details (`TooltipsOff`) it is only an indicator.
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
  const indicatorOnly = useTooltipsOff();
  const chipClass = cn(badgeVariants({ variant: 'chip', size: 'stat-group' }), 'text-status-info');
  const content = (
    <>
      {icon}
      {count > 1 && (
        <span className="font-mono" data-testid={testIds.count}>
          ×{count}
        </span>
      )}
    </>
  );
  if (indicatorOnly) {
    return (
      <span className={chipClass} data-testid={testIds.chip}>
        {content}
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={testIds.chip}
          aria-label={label}
          onClick={stopRowEvent}
          onKeyDown={keepKeysInside}
          className={cn(chipClass, 'hover:bg-chip/80 cursor-pointer')}
        >
          {content}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        padding="sm"
        className="w-auto max-w-sm"
        onClick={stopRowEvent}
        onKeyDown={keepKeysInside}
        data-testid={testIds.popover}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
