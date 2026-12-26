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
import { ThreadActionRunsList } from '@/components/thread/ThreadActionRunsIndicator';
import { ThreadPrSummary } from '@/components/thread/ThreadPrChip';
import { ThreadBackgroundList } from '@/components/thread/ThreadWatcherIndicator';
import { ThreadPowerline } from '@/components/ThreadPowerline';
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card';
import { TooltipsOff } from '@/components/ui/tooltip';
import { branchSyncOf } from '@/lib/branch-state';
import { visibleGitStats } from '@/lib/git-stats';
import { useThreadById } from '@/lib/thread-selectors';
import {
  hasOwnCheckout,
  isFactoryThread,
  isScratch,
  isWorktreeMissing,
  rowReportsMissingWorktree,
} from '@/lib/thread-variant';
import { resolveThreadBranch } from '@/lib/utils';

import { useLiveSurfaces } from './ThreadItemRows';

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
  /** The thread's git status, whatever the row shows of it. */
  gitStatus?: GitStatusInfo;
  /** The status the row shows, in words, with the time it takes the place of. */
  status?: string;
  /** The whole row: the card opens past its end, clear of the row's actions. */
  rowRef: RefObject<HTMLElement | null>;
  /** The row's button: hovering or focusing any part of it opens the card. */
  children: ReactElement;
}

/**
 * Everything about a row's thread in one card, the one the History graph's
 * branches have: its status in words with its time, a compact row's project and
 * branch (with a button to copy it), how the branch compares with origin, its
 * uncommitted changes, when it last changed, its pull request, and what it has
 * running. The row's icons are then only indicators: hovering or clicking one
 * opens nothing of its own (`TooltipsOff`). Opening the pull request or a
 * command's output from the card closes it.
 */
export function ThreadRowCard({
  thread,
  enabled,
  details,
  gitStatus,
  status,
  rowRef,
  children,
}: ThreadRowCardProps) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <TooltipsOff value={enabled}>
      <HoverCard open={open && enabled} onOpenChange={setOpen} openDelay={300} closeDelay={100}>
        <HoverCardTrigger asChild onClick={close}>
          {children}
        </HoverCardTrigger>
        {/* Beside the list, so it does not cover the rows below. Passing over the
            rows must not freeze the desktop app's browser each time. */}
        <BranchHoverCardContent anchor={rowRef} side="right" coversBrowser={false}>
          <TooltipsOff value={false}>
            <ThreadRowCardContent
              thread={thread}
              details={details}
              gitStatus={gitStatus}
              status={status}
              onOpened={close}
            />
          </TooltipsOff>
        </BranchHoverCardContent>
      </HoverCard>
    </TooltipsOff>
  );
}

/** What the card holds, apart from how it opens: the stories show it open. */
export function ThreadRowCardContent({
  thread,
  details,
  gitStatus,
  status,
  onOpened,
}: Pick<ThreadRowCardProps, 'thread' | 'details' | 'gitStatus' | 'status'> & {
  /** Its pull request or a command's output was opened. */
  onOpened: () => void;
}) {
  return (
    // A line between its parts, each of which may render nothing. Its color
    // comes from the text's: some themes' border colors are the same as the card's surface.
    // One font and weight for the whole card (the powerline's medium looked darker than the pull
    // request's line): only a command (`code`) keeps the monospace one.
    <div className="[&>*+*]:border-tooltip-foreground/15 flex flex-col gap-2 [&_.font-mono:not(code)]:font-sans [&_.font-mono:not(code)]:font-normal [&>*+*]:border-t [&>*+*]:pt-2">
      <ThreadRowCardBody thread={thread} details={details} status={status} />
      {gitStatus && <ThreadPrSummary thread={thread} gitStatus={gitStatus} onOpened={onOpened} />}
      <ThreadActionRunsList thread={thread} gitStatus={gitStatus} />
      <ThreadBackgroundList threadId={thread.id} onOpened={onOpened} />
      <ThreadRowNotes thread={thread} gitStatus={gitStatus} />
    </div>
  );
}

/** What the browser, desktop and device icons mean, for the ones the thread uses. */
function useSurfaceNotes(thread: Thread): string[] {
  const { t } = useTranslation();
  const surfaces = useLiveSurfaces(thread);
  const notes: string[] = [];
  if (surfaces.browser) notes.push(t('threadCard.browser'));
  if (surfaces.desktop) notes.push(t('threadCard.desktop'));
  if (surfaces.device) notes.push(t('threadCard.device'));
  return notes;
}

/** What the row's other icons mean, a line each; nothing when it has none. */
function ThreadRowNotes({ thread, gitStatus }: Pick<ThreadRowCardProps, 'thread' | 'gitStatus'>) {
  const { t } = useTranslation();
  const surfaceNotes = useSurfaceNotes(thread);
  const { createdBy } = thread;
  const notes = [
    createdBy && createdBy !== 'user' && t('thread.createdBy', { creator: createdBy }),
    isFactoryThread(thread) && t('thread.factoryTooltip'),
    isScratch(thread) && t('threadCard.scratch'),
    rowReportsMissingWorktree(thread, gitStatus) && t('missingWorktree.rowTooltip'),
    ...surfaceNotes,
  ].filter(Boolean);
  if (notes.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5" data-testid={`thread-row-notes-${thread.id}`}>
      {notes.map((note) => (
        <span key={String(note)}>{note}</span>
      ))}
    </div>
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
      renderPowerline={
        showsBranch
          ? (buttons) => (
              <ThreadPowerline
                thread={thread}
                projectName={details.projectName}
                projectColor={details.projectColor}
                sharedBranch
                inTooltip
                trailing={buttons}
                data-testid={`thread-row-powerline-${thread.id}`}
              />
            )
          : undefined
      }
    >
      {showsBranch && <ThreadRowGit thread={thread} gitStatus={details.gitStatus} />}
      <ThreadRowUpdated thread={thread} />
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
