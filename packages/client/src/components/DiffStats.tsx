import type { TFunction } from 'i18next';
import { FileIcon, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { GitStatBadge } from '@/components/git/GitStatChip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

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
  /** The icon before the file count, to tell two stats on one line apart. */
  icon?: LucideIcon;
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
  icon: Icon = FileIcon,
}: DiffStatsProps) {
  const { t } = useTranslation();
  const hasDirty = dirtyFileCount != null && dirtyFileCount > 0;
  if (linesAdded === 0 && linesDeleted === 0 && !hasDirty) return null;

  const tips = tooltips
    ? diffTooltips(t, variant, { linesAdded, linesDeleted, dirtyFileCount })
    : undefined;
  // Monospace on the numbers, as the PR chip does: the badge owns its own typography.
  const body = (
    <span className="inline-flex items-center gap-1 font-mono">
      {hasDirty && (
        <>
          <span className="text-muted-foreground inline-flex">
            <Icon className="icon-chip" />
          </span>
          <Stat value={dirtyFileCount} colorClass="text-muted-foreground" tooltip={tips?.files} />
        </>
      )}
      {hasDirty && (linesAdded > 0 || linesDeleted > 0) && (
        <span className="text-muted-foreground">·</span>
      )}
      <Stat value={`+${linesAdded}`} colorClass="text-diff-added" tooltip={tips?.added} />
      <Stat value={`-${linesDeleted}`} colorClass="text-diff-removed" tooltip={tips?.deleted} />
    </span>
  );
  if (bare) return body;
  return <GitStatBadge>{body}</GitStatBadge>;
}

interface DiffTooltips {
  added: string;
  deleted: string;
  files: string;
}

/** The tooltips of the three stats: a PR's changes, or the workspace's. */
function diffTooltips(
  t: TFunction,
  variant: 'local' | 'pr',
  c: { linesAdded: number; linesDeleted: number; dirtyFileCount?: number },
): DiffTooltips {
  if (variant === 'pr') {
    return {
      added: t('gitStats.prLinesAdded', {
        count: c.linesAdded,
        defaultValue: '{{count}} lines added in PR',
      }),
      deleted: t('gitStats.prLinesDeleted', {
        count: c.linesDeleted,
        defaultValue: '{{count}} lines deleted in PR',
      }),
      files: t('gitStats.prChangedFiles', {
        count: c.dirtyFileCount,
        defaultValue: '{{count}} changed files in PR',
      }),
    };
  }
  return {
    added: t('gitStats.linesAdded', { count: c.linesAdded }),
    deleted: t('gitStats.linesDeleted', { count: c.linesDeleted }),
    files: t('gitStats.dirtyFiles', { count: c.dirtyFileCount }),
  };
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
