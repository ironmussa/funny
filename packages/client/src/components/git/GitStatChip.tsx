import type { LucideIcon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';

import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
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
 * The shadcn badge (`chip`: an outlined pill, at the dense cards' size) that holds git stat,
 * PR, issue and factory chips, so the sidebar, kanban and factory board show
 * them the same way. `inverse` is for a chip on an inverted surface (the
 * user's message card), where the pill's own fill and state colors do not read.
 */
export function GitStatBadge({
  inverse = false,
  ...props
}: Omit<BadgeProps, 'variant' | 'size'> & { inverse?: boolean }) {
  return <Badge variant={inverse ? 'inverse' : 'chip'} size="stat-group" {...props} />;
}

export interface GitStat {
  key: string;
  /** The stat without its own badge; empty (`null`, `false`) when it does not apply. */
  node: ReactNode;
}

/**
 * The stats that apply, in one chip split by separators: a thread's
 * (`GitStatsChip`) and the commit graph's (a branch's line, a commit's title).
 * Nothing renders when none applies.
 */
export function GitStatGroup({
  stats,
  ...props
}: { stats: GitStat[] } & Omit<BadgeProps, 'variant' | 'size' | 'children'>) {
  const shown = stats.filter(({ node }) => !!node);
  if (shown.length === 0) return null;
  return (
    <GitStatBadge {...props}>
      {shown.map(({ key, node }, i) => (
        <Fragment key={key}>
          {i > 0 && <Separator orientation="vertical" className="h-2.5" />}
          {node}
        </Fragment>
      ))}
    </GitStatBadge>
  );
}

/** Text color of a chip inside an `inverse` badge, in place of its state color. */
export const INVERSE_CHIP_TEXT_CLASS = 'text-background/70';

/**
 * A stat as its icon alone, in its state's color (`GitStatsChip iconsOnly`).
 * What it counts is its tooltip and its name for screen readers.
 */
export function GitStatIcon({
  testId,
  className,
  icon: Icon,
  label,
}: {
  testId: string;
  className?: string;
  icon: LucideIcon;
  label: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn(GIT_STAT_CHIP_CLASS, className)} data-testid={testId}>
          <Icon className={GIT_STAT_ICON_CLASS} aria-hidden="true" />
          <span className="sr-only">{label}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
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
