import type { GitStatusInfo, Thread } from '@funny/shared';
import { useState, type ReactElement, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import {
  BranchCardFrame,
  BranchChangesRow,
  BranchHoverCardContent,
  BranchStateRow,
  UpdatedRow,
} from '@/components/BranchDetailCard';
import { ThreadPowerline } from '@/components/ThreadPowerline';
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card';
import { branchSyncOf } from '@/lib/branch-state';
import { visibleGitStats } from '@/lib/git-stats';
import { useThreadById } from '@/lib/thread-selectors';
import { hasOwnCheckout, isScratch, isWorktreeMissing } from '@/lib/thread-variant';
import { resolveThreadBranch } from '@/lib/utils';

interface RowDetails {
  projectName?: string;
  projectColor?: string;
  gitStatus?: GitStatusInfo;
}

interface ThreadRowCardProps {
  thread: Thread;
  /** Whether this list's rows open the card (`ThreadItemProps.hoverCard`). */
  enabled: boolean;
  /** What a compact row leaves out; a row that shows it all has none. */
  details?: RowDetails;
  /** The status the row shows, in words, with the time it takes the place of. */
  status?: string;
  /** The whole row: the card opens past its end, clear of the row's actions. */
  rowRef: RefObject<HTMLElement | null>;
  /** The row's button: hovering or focusing any part of it opens the card. */
  children: ReactElement;
}

/**
 * What a row does not show, in the card the History graph's branches have: its
 * status in words with its time, and a compact row's project and branch (with a
 * button to copy it), how the branch compares with origin, its uncommitted
 * changes and when it last changed. The status is here, not on its glyph,
 * because the row's actions cover the glyph on hover.
 */
export function ThreadRowCard({
  thread,
  enabled,
  details,
  status,
  rowRef,
  children,
}: ThreadRowCardProps) {
  const [open, setOpen] = useState(false);
  return (
    // Kept closed rather than left out when it has nothing to say, so the row's
    // button is not mounted again (and does not lose the focus) when its status
    // comes and goes.
    <HoverCard
      open={open && enabled && !!(details || status)}
      onOpenChange={setOpen}
      openDelay={300}
      closeDelay={100}
    >
      <HoverCardTrigger asChild onClick={() => setOpen(false)}>
        {children}
      </HoverCardTrigger>
      {/* Beside the list, so it does not cover the rows below. Passing over the
          rows must not freeze the desktop app's browser each time. */}
      <BranchHoverCardContent anchor={rowRef} side="right" coversBrowser={false}>
        <ThreadRowCardBody thread={thread} details={details} status={status} />
      </BranchHoverCardContent>
    </HoverCard>
  );
}

function ThreadRowCardBody({
  thread,
  details,
  status,
}: Pick<ThreadRowCardProps, 'thread' | 'details' | 'status'>) {
  const showsBranch = !!details && !isScratch(thread);
  return (
    <BranchCardFrame
      testId={`thread-row-details-${thread.id}`}
      status={status}
      branch={showsBranch ? (resolveThreadBranch(thread) ?? thread.baseBranch) : undefined}
      powerline={
        showsBranch && (
          <ThreadPowerline
            thread={thread}
            projectName={details.projectName}
            projectColor={details.projectColor}
            sharedBranch
            inTooltip
            data-testid={`thread-row-powerline-${thread.id}`}
          />
        )
      }
    >
      {details && (
        <>
          {showsBranch && <ThreadRowGit thread={thread} gitStatus={details.gitStatus} />}
          <ThreadRowUpdated thread={thread} />
        </>
      )}
    </BranchCardFrame>
  );
}

/**
 * When the thread last changed. Read from the live row, since a list row does
 * not render again for a new `updatedAt`. A run that just ended moves only
 * `completedAt` on the client, so the later of the two is the one shown.
 */
function ThreadRowUpdated({ thread }: { thread: Thread }) {
  const row = useThreadById(thread.id) ?? thread;
  const updated = Math.max(Date.parse(row.updatedAt) || 0, Date.parse(row.completedAt ?? '') || 0);
  return <UpdatedRow at={updated} testId={`thread-row-updated-${thread.id}`} />;
}

/** The branch against origin and the uncommitted files, saying so when they are the project folder's and not the thread's. */
function ThreadRowGit({ thread, gitStatus }: Pick<RowDetails, 'gitStatus'> & { thread: Thread }) {
  const { t } = useTranslation();
  if (!gitStatus || isWorktreeMissing(thread, gitStatus)) return null;
  const place = hasOwnCheckout(thread) ? undefined : t('threadCard.inProjectFolder');
  return (
    <>
      <BranchStateRow
        sync={branchSyncOf(gitStatus)}
        place={place}
        testId={`thread-row-branch-state-${thread.id}`}
      />
      {visibleGitStats(gitStatus).dirty && (
        <BranchChangesRow
          files={gitStatus.dirtyFileCount}
          linesAdded={gitStatus.linesAdded}
          linesDeleted={gitStatus.linesDeleted}
          place={place}
          testId={`thread-row-changes-${thread.id}`}
        />
      )}
    </>
  );
}
