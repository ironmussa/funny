import type { GitStatusInfo, Thread } from '@funny/shared';
import type { ReactElement, RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { ThreadPowerline } from '@/components/ThreadPowerline';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { visibleGitStats } from '@/lib/git-stats';
import { useThreadById } from '@/lib/thread-selectors';
import { hasOwnCheckout, isScratch, isWorktreeMissing } from '@/lib/thread-variant';

interface RowDetails {
  projectName?: string;
  projectColor?: string;
  gitStatus?: GitStatusInfo;
}

export interface ThreadRowTooltipProps {
  thread: Thread;
  /** What a compact row leaves out; a row that shows it all has none. */
  details?: RowDetails;
  /** The status the row shows, in words, with the time it takes the place of. */
  status?: string;
  /** The whole row: the tooltip opens past its end, clear of the row's actions. */
  rowRef: RefObject<HTMLElement | null>;
  /** The row's button: hovering or focusing any part of it opens the tooltip. */
  children: ReactElement;
}

/**
 * What a row does not show, in a tooltip: its status in words with its time,
 * and a compact row's project and branch (as the powerline), its uncommitted
 * changes and when it last changed (a scratch thread has only the last). The status is here, not on its glyph, because the row's
 * actions cover the glyph on hover.
 */
export function ThreadRowTooltip({
  thread,
  details,
  status,
  rowRef,
  children,
}: ThreadRowTooltipProps) {
  return (
    // Not hoverable: nothing in it to click. Disabled rather than left out when
    // it has nothing to say, so the row's button is not mounted again (and does
    // not lose the focus) when its status comes and goes.
    <Tooltip disableHoverablePopup disabled={!details && !status}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {/* Beside the list, so it does not cover the rows below. */}
      <TooltipContent anchor={rowRef} side="right" className="max-w-md">
        <div data-testid={`thread-row-details-${thread.id}`}>
          {status && <div data-testid={`thread-row-status-${thread.id}`}>{status}</div>}
          {details && <ThreadRowDetails thread={thread} {...details} />}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function ThreadRowDetails({
  thread,
  projectName,
  projectColor,
  gitStatus,
}: RowDetails & { thread: Thread }) {
  return (
    <div className="flex flex-col gap-1">
      {!isScratch(thread) && (
        <>
          <ThreadPowerline
            thread={thread}
            projectName={projectName}
            projectColor={projectColor}
            sharedBranch
            inTooltip
            data-testid={`thread-row-powerline-${thread.id}`}
          />
          <ThreadRowChanges thread={thread} gitStatus={gitStatus} />
        </>
      )}
      <ThreadRowUpdated thread={thread} />
    </div>
  );
}

/**
 * When the thread last changed. Read from the live row, since a list row does
 * not render again for a new `updatedAt`. A run that just ended moves only
 * `completedAt` on the client, so the later of the two is the one shown.
 */
function ThreadRowUpdated({ thread }: { thread: Thread }) {
  const { t, i18n } = useTranslation();
  const row = useThreadById(thread.id) ?? thread;
  const updated = Math.max(Date.parse(row.updatedAt) || 0, Date.parse(row.completedAt ?? '') || 0);
  if (!updated) return null;
  const date = new Date(updated).toLocaleString(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return (
    <time
      dateTime={new Date(updated).toISOString()}
      className="text-muted-foreground"
      data-testid={`thread-row-updated-${thread.id}`}
    >
      {t('sidebar.threadUpdated', { date })}
    </time>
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
