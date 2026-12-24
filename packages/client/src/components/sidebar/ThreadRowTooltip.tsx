import type { GitStatusInfo, Thread } from '@funny/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { visibleGitStats } from '@/lib/git-stats';
import { hasOwnCheckout, isScratch, isWorktreeMissing, runsInSandbox } from '@/lib/thread-variant';
import { resolveLocalThreadBranch } from '@/lib/utils';

export interface ThreadRowTooltipProps {
  thread: Thread;
  projectName?: string;
  gitStatus?: GitStatusInfo;
  /** The row's title. */
  children: ReactNode;
}

/**
 * The project, branch and uncommitted changes of a compact row, on its title:
 * the row itself shows only what tells the thread apart. Nothing for a scratch
 * thread, which has none of them.
 */
export function ThreadRowTooltip({ children, ...details }: ThreadRowTooltipProps) {
  if (isScratch(details.thread)) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="min-w-0" data-testid={`thread-row-title-${details.thread.id}`}>
          {children}
        </div>
      </TooltipTrigger>
      {/* Beside the list, so it does not cover the rows below. */}
      <TooltipContent side="right" className="max-w-sm">
        <ThreadRowDetails {...details} />
      </TooltipContent>
    </Tooltip>
  );
}

function ThreadRowDetails({
  thread,
  projectName,
  gitStatus,
}: Omit<ThreadRowTooltipProps, 'children'>) {
  const { t } = useTranslation();
  const branch = resolveLocalThreadBranch(thread);
  const inSandbox = runsInSandbox(thread);
  const branchKey =
    thread.mode === 'worktree' && !inSandbox
      ? 'powerline.tooltipWorktree'
      : 'powerline.tooltipLocalBranch';
  return (
    <div data-testid={`thread-row-details-${thread.id}`}>
      {projectName && (
        <div className="font-medium">
          {inSandbox ? t('powerline.tooltipSandbox', { project: projectName }) : projectName}
        </div>
      )}
      {branch && (
        <div className="break-all">
          {inSandbox ? <span className="font-mono">{branch}</span> : t(branchKey, { branch })}
        </div>
      )}
      <ThreadRowChanges thread={thread} gitStatus={gitStatus} />
    </div>
  );
}

/** The uncommitted files, saying so when they are the project folder's and not the thread's. */
function ThreadRowChanges({
  thread,
  gitStatus,
}: Pick<ThreadRowTooltipProps, 'thread' | 'gitStatus'>) {
  const { t } = useTranslation();
  if (!gitStatus || isWorktreeMissing(thread, gitStatus)) return null;
  if (!visibleGitStats(gitStatus).dirty) return null;
  const key = hasOwnCheckout(thread) ? 'gitStats.dirtyFiles' : 'gitStats.dirtyFilesInProjectFolder';
  return (
    <div className="text-muted-foreground">
      {t(key, { count: gitStatus.dirtyFileCount })}
      <span className="font-mono whitespace-nowrap">
        {' · '}
        <span className="text-diff-added">+{gitStatus.linesAdded}</span>{' '}
        <span className="text-diff-removed">-{gitStatus.linesDeleted}</span>
      </span>
    </div>
  );
}
