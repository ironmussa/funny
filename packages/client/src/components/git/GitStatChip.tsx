import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * Layout of a git stat chip (icon + count, no border or fill; the color is the
 * state). Shared with `PRBadge variant="plain"` so the uncommitted-changes,
 * unpushed-commits and PR indicators line up at the same size.
 */
export const GIT_STAT_CHIP_CLASS = 'flex shrink-0 items-center gap-0.5 chip-text leading-none';
export const GIT_STAT_ICON_CLASS = 'icon-chip';

/**
 * The shadcn badge (`chip` pill, lighter than secondary, at the dense cards' size) that holds git stat,
 * PR, issue and factory chips, so the sidebar, kanban and factory board show
 * them the same way.
 */
export function GitStatBadge(props: Omit<BadgeProps, 'variant' | 'size'>) {
  return <Badge variant="chip" size="stat-group" {...props} />;
}

export function GitStatChip({
  testId,
  className,
  icon: Icon,
  count,
  tooltip,
}: {
  testId: string;
  className: string;
  icon: LucideIcon;
  /** Always shown, 1 included: a chip never shows a bare icon. */
  count: number;
  tooltip: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn(GIT_STAT_CHIP_CLASS, className)} data-testid={testId}>
          <Icon className={GIT_STAT_ICON_CLASS} aria-hidden="true" />
          <span className="font-mono">{count}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{tooltip}</TooltipContent>
    </Tooltip>
  );
}
