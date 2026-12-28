import type { GitStatusInfo } from '@funny/shared';
import { FileIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import {
  GIT_STAT_CHIP_CLASS,
  type GitStat,
  GitStatChip,
  GitStatGroup,
  GitStatIcon,
} from '@/components/git/GitStatChip';
import { usePrLook } from '@/components/git/use-pr-look';
import { PRBadge } from '@/components/PRBadge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { visibleGitStats } from '@/lib/git-stats';
import { gitSyncStateConfig } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';

interface GitStatsChipProps {
  gitStatus: GitStatusInfo;
  /** The thread id, the last part of every test id. */
  id: string;
  /** Builds `<prefix>-stats-<id>`, `<prefix>-dirty-<id>` and `<prefix>-sync-<id>`. */
  testIdPrefix: string;
  prTestId: string;
  /** The thread's project: its PR chip opens funny's PR view. */
  projectId?: string;
  /**
   * Each stat as its icon alone, without numbers or links: a compact thread
   * row, whose card tells the rest.
   */
  iconsOnly?: boolean;
  /** Leave out the commits not yet pushed. */
  hideUnpushed?: boolean;
}

/**
 * A thread's PR and the pending work it cannot show — uncommitted changes (the
 * `DiffStats` line: files · +added -deleted) and commits not yet pushed — grouped in
 * one outlined chip, split by separators. Each stat keeps its
 * state color (icon and count) and tooltip. Nothing renders when none applies.
 * Used by the sidebar's thread rows (`iconsOnly` in the
 * compact ones) and the kanban cards.
 */
export function GitStatsChip({ iconsOnly = false, ...props }: GitStatsChipProps) {
  return iconsOnly ? <GitStatIcons {...props} /> : <GitStatCounts {...props} />;
}

function GitStatIcons({
  gitStatus,
  id,
  testIdPrefix,
  prTestId,
  projectId,
  hideUnpushed = false,
}: Omit<GitStatsChipProps, 'iconsOnly'>) {
  const { t } = useTranslation();
  const { dirty, unpushed } = visibleGitStats(gitStatus);
  const { prNumber, prState = 'OPEN', prUrl } = gitStatus;
  const prLook = usePrLook({ projectId, prNumber, prState, prUrl });
  const unpushedCfg = gitSyncStateConfig.unpushed;
  const stats: GitStat[] = [
    {
      key: 'pr',
      node: !!prNumber && (
        <GitStatIcon
          testId={prTestId}
          className={prLook.textClass}
          icon={prLook.icon}
          label={prLook.tooltip}
        />
      ),
    },
    {
      key: 'dirty',
      node: dirty && (
        <GitStatIcon
          testId={`${testIdPrefix}-dirty-${id}`}
          className="text-muted-foreground"
          icon={FileIcon}
          label={t('gitStats.dirtyFiles', { count: gitStatus.dirtyFileCount })}
        />
      ),
    },
    {
      key: 'unpushed',
      node: unpushed && !hideUnpushed && (
        <GitStatIcon
          testId={`${testIdPrefix}-sync-${id}`}
          className={unpushedCfg.className}
          icon={unpushedCfg.icon}
          label={`${t(unpushedCfg.labelKey)}: ${gitStatus.unpushedCommitCount}`}
        />
      ),
    },
  ];
  return <GitStatGroup stats={stats} data-testid={`${testIdPrefix}-stats-${id}`} />;
}

function GitStatCounts({
  gitStatus,
  id,
  testIdPrefix,
  prTestId,
  projectId,
  hideUnpushed = false,
}: Omit<GitStatsChipProps, 'iconsOnly'>) {
  const { t } = useTranslation();
  const { dirty, unpushed } = visibleGitStats(gitStatus);
  const dirtyCfg = gitSyncStateConfig.dirty;
  const unpushedCfg = gitSyncStateConfig.unpushed;
  const stats: GitStat[] = [];
  if (gitStatus.prNumber) {
    stats.push({
      key: 'pr',
      node: (
        <PRBadge
          prNumber={gitStatus.prNumber}
          prState={gitStatus.prState ?? 'OPEN'}
          prUrl={gitStatus.prUrl}
          projectId={projectId}
          variant="plain"
          showExternalIcon={false}
          data-testid={prTestId}
        />
      ),
    });
  }
  if (dirty) {
    // The diff line the prompt's powerline and the review pane show (`DiffStats`):
    // files · +added -deleted.
    stats.push({
      key: 'dirty',
      node: (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              className={cn(GIT_STAT_CHIP_CLASS, 'cursor-default')}
              data-testid={`${testIdPrefix}-dirty-${id}`}
            >
              <DiffStats
                bare
                linesAdded={gitStatus.linesAdded}
                linesDeleted={gitStatus.linesDeleted}
                dirtyFileCount={gitStatus.dirtyFileCount}
              />
            </span>
          </TooltipTrigger>
          <TooltipContent side="top">
            <div>{t(dirtyCfg.labelKey)}</div>
            <div className="text-muted-foreground font-mono">
              {t('gitStats.dirtyFiles', { count: gitStatus.dirtyFileCount })}
            </div>
          </TooltipContent>
        </Tooltip>
      ),
    });
  }
  if (unpushed && !hideUnpushed) {
    stats.push({
      key: 'unpushed',
      node: (
        <GitStatChip
          testId={`${testIdPrefix}-sync-${id}`}
          className={unpushedCfg.className}
          icon={unpushedCfg.icon}
          count={gitStatus.unpushedCommitCount}
          tooltip={t(unpushedCfg.labelKey)}
        />
      ),
    });
  }
  return <GitStatGroup stats={stats} data-testid={`${testIdPrefix}-stats-${id}`} />;
}
