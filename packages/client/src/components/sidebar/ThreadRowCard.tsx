import type { GitStatusInfo, Thread } from '@funny/shared';
import {
  Bot,
  Factory,
  FolderX,
  Globe,
  type LucideIcon,
  Monitor,
  NotebookPen,
  Smartphone,
} from 'lucide-react';
import { useState, type ReactElement, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import {
  BranchChanges,
  BranchHoverCardContent,
  BranchLine,
  UpdatedTime,
} from '@/components/BranchDetailCard';
import { type GitStat, GitStatGroup, GitStatIcon } from '@/components/git/GitStatChip';
import { HeldMessageIcon } from '@/components/thread/activity-icons';
import { ThreadActionRunsList } from '@/components/thread/ThreadActionRunsIndicator';
import { ThreadPrSummary } from '@/components/thread/ThreadPrChip';
import { ThreadTitle } from '@/components/thread/ThreadTitle';
import { ThreadBackgroundList } from '@/components/thread/ThreadWatcherIndicator';
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card';
import { TooltipsOff } from '@/components/ui/tooltip';
import { useThreadHasHeldMessage } from '@/data/thread-messages/hooks';
import { visibleGitStats } from '@/lib/git-stats';
import { useThreadById } from '@/lib/thread-selectors';
import {
  isFactoryThread,
  isScratch,
  isWorktreeMissing,
  rowReportsMissingWorktree,
} from '@/lib/thread-variant';
import { resolveThreadBranch } from '@/lib/utils';

import { useLiveSurfaces } from './ThreadItemRows';

interface RowDetails {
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
 * Everything about a row's thread in one card: its whole title, which the row
 * may cut; then, on one line, a compact row's
 * branch (a click copies it), its uncommitted changes, the row's other icons and
 * when it last changed; then its pull request, what it has running and, last, its status in words with its time. The row's icons are then only indicators: hovering or clicking one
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
    <div className="flex flex-col gap-1.5">
      <div data-testid={`thread-row-title-${thread.id}`}>
        <ThreadTitle thread={thread} variant="popover" />
      </div>
      {/* A line between its parts, each of which may render nothing. Its color
          comes from the text's: some themes' border colors are the same as the card's surface. */}
      <div className="[&>*+*]:border-tooltip-foreground/15 flex flex-col gap-2 [&>*+*]:border-t [&>*+*]:pt-2">
        <ThreadRowCardBody thread={thread} details={details} gitStatus={gitStatus} />
        {gitStatus && <ThreadPrSummary thread={thread} gitStatus={gitStatus} onOpened={onOpened} />}
        <ThreadActionRunsList thread={thread} gitStatus={gitStatus} />
        <HeldMessageLine threadId={thread.id} />
        <ThreadBackgroundList threadId={thread.id} onOpened={onOpened} />
        {status && <div data-testid={`thread-row-status-${thread.id}`}>{status}</div>}
      </div>
    </div>
  );
}

/** What the row's envelope says; nothing without a held message. */
function HeldMessageLine({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  if (!useThreadHasHeldMessage(threadId)) return null;
  return (
    <div
      className="flex max-w-sm items-start gap-1.5 text-xs"
      data-testid={`thread-row-held-${threadId}`}
    >
      <HeldMessageIcon className="mt-px size-3.5" aria-hidden="true" />
      {t('threadMessages.heldIndicator')}
    </div>
  );
}

/**
 * What else the row's icons say (who made the thread, what it uses), as the
 * same icons: each one's words are its tooltip.
 */
function useThreadIcons({
  thread,
  gitStatus,
}: Pick<ThreadRowCardProps, 'thread' | 'gitStatus'>): GitStat[] {
  const { t } = useTranslation();
  const surfaces = useLiveSurfaces(thread);
  const { createdBy } = thread;
  const icons: Array<{ key: string; shown: boolean; icon: LucideIcon; label: string }> = [
    {
      key: 'created-by',
      shown: !!createdBy && createdBy !== 'user',
      icon: Bot,
      label: t('thread.createdBy', { creator: createdBy }),
    },
    {
      key: 'factory',
      shown: isFactoryThread(thread),
      icon: Factory,
      label: t('thread.factoryTooltip'),
    },
    {
      key: 'scratch',
      shown: isScratch(thread),
      icon: NotebookPen,
      label: t('threadCard.scratch'),
    },
    {
      key: 'missing-worktree',
      shown: rowReportsMissingWorktree(thread, gitStatus),
      icon: FolderX,
      label: t('missingWorktree.rowTooltip'),
    },
    { key: 'browser', shown: surfaces.browser, icon: Globe, label: t('threadCard.browser') },
    { key: 'desktop', shown: surfaces.desktop, icon: Monitor, label: t('threadCard.desktop') },
    { key: 'device', shown: surfaces.device, icon: Smartphone, label: t('threadCard.device') },
  ];
  return icons.flatMap(({ key, shown, icon, label }) =>
    shown
      ? [
          {
            key,
            node: (
              <GitStatIcon
                testId={`thread-row-icon-${key}-${thread.id}`}
                className="text-muted-foreground"
                icon={icon}
                label={label}
              />
            ),
          },
        ]
      : [],
  );
}

/** The line under the title. */
function ThreadRowCardBody({
  thread,
  details,
  gitStatus,
}: Pick<ThreadRowCardProps, 'thread' | 'details' | 'gitStatus'>) {
  const branch =
    details && !isScratch(thread) ? (resolveThreadBranch(thread) ?? thread.baseBranch) : undefined;
  return (
    <BranchLine
      chip={branch ? { branch, inWorktree: thread.mode === 'worktree' } : undefined}
      testId={`thread-row-details-${thread.id}`}
    >
      <ThreadRowChanges thread={thread} details={details} gitStatus={gitStatus} />
      <ThreadRowUpdated thread={thread} />
    </BranchLine>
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
  return <UpdatedTime at={updated} testId={`thread-row-updated-${thread.id}`} />;
}

/**
 * The uncommitted files with the thread's icons beside them; the icons alone
 * when there are no changes.
 */
function ThreadRowChanges({
  thread,
  details,
  gitStatus,
}: Pick<ThreadRowCardProps, 'thread' | 'details' | 'gitStatus'>) {
  const { t } = useTranslation();
  const icons = useThreadIcons({ thread, gitStatus });
  const iconsChip = icons.length > 0 && (
    <GitStatGroup stats={icons} data-testid={`thread-row-icons-${thread.id}`} />
  );
  const changes = isScratch(thread) ? undefined : details?.gitStatus;
  if (!changes || isWorktreeMissing(thread, changes) || !visibleGitStats(changes).dirty) {
    return (
      iconsChip && (
        <>
          <dt className="sr-only">{t('threadCard.details')}</dt>
          <dd className="flex">{iconsChip}</dd>
        </>
      )
    );
  }
  return (
    <BranchChanges
      files={changes.dirtyFileCount}
      linesAdded={changes.linesAdded}
      linesDeleted={changes.linesDeleted}
      trailing={iconsChip}
      testId={`thread-row-changes-${thread.id}`}
    />
  );
}
