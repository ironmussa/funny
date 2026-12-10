import { FileIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { GIT_STAT_ICON_CLASS, GitStatBadge } from '@/components/git/GitStatChip';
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
  /** Show tooltips on hover (default: false; rows and powerlines stay quiet). */
  tooltips?: boolean;
  /**
   * Without its own badge, for a chip group that draws it (`GitStatsChip`, the
   * thread rows and kanban cards), so every diff line is this one.
   */
  bare?: boolean;
}

/**
 * Git diff stats chip: [file icon] X · +N -N, in the shadcn chip badge
 * (`GitStatBadge`) the PR, issue and factory chips use. The one look for diff
 * stats everywhere: the prompt's powerline, thread rows, kanban cards, the
 * review pane's file tree, the commit graph and the PR views.
 *
 * `variant="local"` — workspace diff stats (dirty files)
 * `variant="pr"` — PR diff stats from GitHub (changed files)
 */
export function DiffStats({
  linesAdded,
  linesDeleted,
  dirtyFileCount,
  variant = 'local',
  tooltips = false,
  bare = false,
}: DiffStatsProps) {
  const { t } = useTranslation();

  const hasDirty = dirtyFileCount != null && dirtyFileCount > 0;

  if (linesAdded === 0 && linesDeleted === 0 && !hasDirty) return null;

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

  // Monospace on the numbers, as the PR chip does: the badge owns its own typography.
  const body = (
    <span className="inline-flex items-center gap-1 font-mono">
      {hasDirty && (
        <>
          <FileIcon className={cn(GIT_STAT_ICON_CLASS, 'text-muted-foreground')} />
          <Stat
            value={dirtyFileCount}
            colorClass="text-muted-foreground"
            tooltip={tooltips ? fileTooltip : undefined}
          />
        </>
      )}
      {hasDirty && (linesAdded > 0 || linesDeleted > 0) && (
        <span className="text-muted-foreground">·</span>
      )}
      <Stat
        value={`+${linesAdded}`}
        colorClass="text-diff-added"
        tooltip={tooltips ? addedTooltip : undefined}
      />
      <Stat
        value={`-${linesDeleted}`}
        colorClass="text-diff-removed"
        tooltip={tooltips ? deletedTooltip : undefined}
      />
    </span>
  );
  if (bare) return body;
  return <GitStatBadge>{body}</GitStatBadge>;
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
