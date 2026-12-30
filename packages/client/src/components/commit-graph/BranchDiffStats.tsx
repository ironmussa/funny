import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import { GIT_STAT_CHIP_CLASS } from '@/components/git/GitStatChip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
import { cn } from '@/lib/utils';

/** The last folder of a path, either separator. */
function folderName(path: string): string {
  return path.split(/[\\/]/).findLast(Boolean) ?? path;
}

/**
 * The files and lines not committed yet where a branch is checked out, beside
 * its chip, inside the line's chip group. A click opens the uncommitted-changes
 * dialog for that branch, never the commit row: every ref line of a commit is inside that row, so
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
            GIT_STAT_CHIP_CLASS,
            'chip-control',
            clickable ? 'cursor-pointer' : 'cursor-default',
          )}
          data-chip-main=""
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onSelectUncommittedBranch?.(stats);
          }}
          data-testid={`graph-branch-uncommitted-stats-${stats.branch}`}
        >
          <DiffStats
            bare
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
