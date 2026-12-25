import { GitCompareArrows } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { BranchDiffStatsDTO, BranchUncommittedStatsDTO } from '@/lib/api/git';
import { cn } from '@/lib/utils';

/** The last folder of a path, either separator. */
function folderName(path: string): string {
  return path.split(/[\\/]/).findLast(Boolean) ?? path;
}

/**
 * The files and lines not committed yet where a branch is checked out, beside
 * its chip. A click opens the uncommitted-changes dialog for that branch,
 * never the commit row: every ref line of a commit is inside that row, so
 * the row's click opened the same commit for whichever branch was clicked.
 */
export function BranchUncommittedDiffStats({
  stats,
  onSelectUncommittedBranch,
}: {
  stats: BranchUncommittedStatsDTO;
  onSelectUncommittedBranch?: (stats: BranchUncommittedStatsDTO) => void;
}) {
  const { t } = useTranslation();
  const clickable = !!onSelectUncommittedBranch;
  const where = stats.isCurrent
    ? t('graph.thisCheckout', 'this checkout')
    : folderName(stats.worktreePath);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            'focus-ring-outset inline-flex shrink-0 items-center rounded-full',
            clickable ? 'cursor-pointer' : 'cursor-default',
          )}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onSelectUncommittedBranch?.(stats);
          }}
          data-testid={`graph-branch-uncommitted-stats-${stats.branch}`}
        >
          <DiffStats
            linesAdded={stats.linesAdded}
            linesDeleted={stats.linesDeleted}
            dirtyFileCount={stats.filesChanged}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">
        {t('graph.branchUncommittedStats', {
          count: stats.filesChanged,
          added: stats.linesAdded,
          deleted: stats.linesDeleted,
          where,
          defaultValue: `Uncommitted: {{count}} files, +{{added}} −{{deleted}} in {{where}}`,
        })}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * What a branch changes against the default branch, like its pull request. Its
 * icon tells it apart from the uncommitted stats, which can sit beside it.
 */
export function BranchTotalDiffStats({
  stats,
  defaultBranch,
}: {
  stats: BranchDiffStatsDTO;
  defaultBranch: string | null;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex shrink-0 items-center"
          data-testid={`graph-branch-diff-stats-${stats.tip}`}
        >
          <DiffStats
            linesAdded={stats.linesAdded}
            linesDeleted={stats.linesDeleted}
            dirtyFileCount={stats.filesChanged}
            icon={GitCompareArrows}
          />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">
        {t('graph.branchDiffStats', {
          count: stats.filesChanged,
          added: stats.linesAdded,
          deleted: stats.linesDeleted,
          base: defaultBranch ?? t('graph.defaultBranch', 'the default branch'),
          defaultValue: `Against {{base}}: {{count}} files, +{{added}} −{{deleted}}`,
        })}
      </TooltipContent>
    </Tooltip>
  );
}
