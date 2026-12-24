import type { GitStatusInfo, Thread } from '@funny/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { visibleGitStats } from '@/lib/git-stats';
import { hasOwnCheckout, isScratch, isWorktreeMissing, runsInSandbox } from '@/lib/thread-variant';
import { resolveLocalThreadBranch } from '@/lib/utils';

interface RowDetails {
  projectName?: string;
  gitStatus?: GitStatusInfo;
}

export interface ThreadRowTooltipProps {
  thread: Thread;
  /** What a compact row leaves out; a row that shows it all has none. */
  details?: RowDetails;
  /** The status the row shows, in words, with the time it takes the place of. */
  status?: string;
  /** The row's title. */
  children: ReactNode;
}

/**
 * What a row does not show, on its title: its status in words with its time,
 * and a compact row's project, branch and uncommitted changes (a scratch thread
 * has none of them). The status is here, not on its glyph, because the row's
 * actions cover the glyph on hover.
 */
export function ThreadRowTooltip({ thread, details, status, children }: ThreadRowTooltipProps) {
  const shown = isScratch(thread) ? undefined : details;
  if (!shown && !status) return children;
  return (
    // Not hoverable: it lies over the row's actions, and must let the pointer reach them.
    <Tooltip disableHoverablePopup>
      <TooltipTrigger asChild>
        <div className="min-w-0" data-testid={`thread-row-title-${thread.id}`}>
          {children}
        </div>
      </TooltipTrigger>
      {/* Beside the list, so it does not cover the rows below. */}
      <TooltipContent side="right" className="max-w-sm">
        <div data-testid={`thread-row-details-${thread.id}`}>
          {status && <div data-testid={`thread-row-status-${thread.id}`}>{status}</div>}
          {shown && <ThreadRowDetails thread={thread} {...shown} />}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function ThreadRowDetails({ thread, projectName, gitStatus }: RowDetails & { thread: Thread }) {
  const { t } = useTranslation();
  const branch = resolveLocalThreadBranch(thread);
  const inSandbox = runsInSandbox(thread);
  const branchKey =
    thread.mode === 'worktree' && !inSandbox
      ? 'powerline.tooltipWorktree'
      : 'powerline.tooltipLocalBranch';
  return (
    <>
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
    </>
  );
}

/** The uncommitted files, saying so when they are the project folder's and not the thread's. */
function ThreadRowChanges({
  thread,
  gitStatus,
}: Pick<RowDetails, 'gitStatus'> & { thread: Thread }) {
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
