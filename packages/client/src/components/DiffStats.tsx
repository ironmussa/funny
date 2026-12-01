import { FileIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { GitStatBadge } from '@/components/git/GitStatChip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

interface DiffStatsProps {
  linesAdded: number;
  linesDeleted: number;
  dirtyFileCount?: number;
  /**
   * Variant distinguishes the source of the stats:
   * - "local" (default): workspace diff (uncommitted changes)
   * - "pr": remote PR diff from GitHub
   */
  variant?: 'local' | 'pr';
  /** "sm" for sidebar/kanban, "xs" for compact, "xxs" for kanban cards */
  size?: 'sm' | 'xs' | 'xxs';
  /** Show tooltips on hover (default: true for sm, false for xs) */
  tooltips?: boolean;
  className?: string;
  /** Optional content rendered inside the pill after the stats (e.g. sync arrows). */
  trailing?: React.ReactNode;
  /**
   * `outline` (default): a bordered pill, for lists of files. `chip`: the shadcn
   * chip badge the PR, issue and factory chips use (`GitStatBadge`), for a
   * thread's powerline where it sits beside them.
   */
  appearance?: 'outline' | 'chip';
}

/**
 * Compact git diff stats chip: +N -N · X
 * Used in sidebar thread items, kanban cards, review pane, and PR summary.
 *
 * `variant="local"` — workspace diff stats (dirty files)
 * `variant="pr"` — PR diff stats from GitHub (changed files)
 */
export function DiffStats({
  linesAdded,
  linesDeleted,
  dirtyFileCount,
  variant = 'local',
  size = 'sm',
  tooltips,
  className,
  trailing,
  appearance = 'outline',
}: DiffStatsProps) {
  const { t } = useTranslation();
  const showTooltips = tooltips ?? size === 'sm';

  const hasDirty = dirtyFileCount != null && dirtyFileCount > 0;

  if (linesAdded === 0 && linesDeleted === 0 && !hasDirty) return null;

  const textSize =
    // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
    size === 'xxs' ? 'text-2xs' : size === 'xs' ? 'text-2xs leading-4' : 'text-sm';
  // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
  const padding = size === 'xxs' ? 'px-1 py-0' : size === 'xs' ? 'px-1.5 py-0' : 'px-2 py-0.5';
  const height = size === 'xs' ? 'h-4' : null;

  const addedTooltip =
    variant === 'pr'
      ? t('gitStats.prLinesAdded', {
          count: linesAdded,
          defaultValue: '{{count}} lines added in PR',
        })
      : t('gitStats.linesAdded', { count: linesAdded });

  const deletedTooltip =
    variant === 'pr'
      ? t('gitStats.prLinesDeleted', {
          count: linesDeleted,
          defaultValue: '{{count}} lines deleted in PR',
        })
      : t('gitStats.linesDeleted', { count: linesDeleted });

  const fileTooltip =
    variant === 'pr'
      ? t('gitStats.prChangedFiles', {
          count: dirtyFileCount,
          defaultValue: '{{count}} changed files in PR',
        })
      : t('gitStats.dirtyFiles', { count: dirtyFileCount });

  const added = (
    <Stat
      value={`+${linesAdded}`}
      colorClass="text-diff-added"
      tooltip={showTooltips ? addedTooltip : undefined}
    />
  );

  const deleted = (
    <Stat
      value={`-${linesDeleted}`}
      colorClass="text-diff-removed"
      tooltip={showTooltips ? deletedTooltip : undefined}
    />
  );

  const iconSize = size === 'xxs' || size === 'xs' ? 10 : 14;

  return (
    <DiffStatsFrame appearance={appearance} className={cn(height, textSize, padding, className)}>
      {hasDirty && (
        <>
          <FileIcon size={iconSize} className="text-muted-foreground shrink-0" />
          <Stat
            value={dirtyFileCount}
            colorClass="text-muted-foreground"
            tooltip={showTooltips ? fileTooltip : undefined}
          />
        </>
      )}
      {hasDirty && (linesAdded > 0 || linesDeleted > 0) && (
        <span className="text-muted-foreground">·</span>
      )}
      {added}
      {deleted}
      {trailing}
    </DiffStatsFrame>
  );
}

/** The pill around the stats: a bordered outline, or the shadcn chip badge. */
function DiffStatsFrame({
  appearance,
  className,
  children,
}: {
  appearance: 'outline' | 'chip';
  className: string;
  children: React.ReactNode;
}) {
  if (appearance === 'chip') {
    // Monospace on the numbers, as the PR chip does: the badge owns its own typography.
    return (
      <GitStatBadge>
        <span className="inline-flex items-center gap-1 font-mono">{children}</span>
      </GitStatBadge>
    );
  }
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-lg border border-border font-mono',
        className,
      )}
    >
      {children}
    </span>
  );
}

function Stat({
  value,
  colorClass,
  tooltip,
}: {
  value: React.ReactNode;
  colorClass: string;
  tooltip?: string;
}) {
  const content = <span className={colorClass}>{value}</span>;
  if (!tooltip) return content;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{content}</TooltipTrigger>
      <TooltipContent side="top">{tooltip}</TooltipContent>
    </Tooltip>
  );
}
