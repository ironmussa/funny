import type { Thread, GitStatusInfo } from '@funny/shared';
import {
  Archive,
  Check,
  Trash2,
  MoreVertical,
  Pencil,
  GitFork,
  GitBranch,
  Factory,
  Pin,
  PinOff,
} from 'lucide-react';
import { useState, memo, useCallback, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  openThreadInNewGridColumn,
  removeThreadFromGrid,
} from '@/components/live-columns/grid-thread-opener';
import { StopThreadMenuItem } from '@/components/thread/StopThreadMenuItem';
import { ThreadOpenMenuItems } from '@/components/thread/ThreadOpenMenuItems';
import { ThreadRowStatusGlyph } from '@/components/thread/ThreadStatusPin';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/toast';
import { WithTooltip } from '@/components/ui/tooltip';
import { controlFactoryRun } from '@/data/factory/actions';
import { moveThreadStage } from '@/data/threads/actions';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import type { ThreadActivityView } from '@/hooks/use-thread-activity';
import { useThreadRowStatus, type ThreadRowStatus } from '@/hooks/use-thread-status-rest';
import { api } from '@/lib/api';
import { threadsVisuallyEqual } from '@/lib/shallow-compare';
import { timeAgo } from '@/lib/thread-utils';
import { canConvertToWorktree } from '@/lib/thread-variant';
import { toastError } from '@/lib/toast-error';
import { cn } from '@/lib/utils';
import { buildThreadPath } from '@/navigation/thread-paths';
import { useThreadStore } from '@/stores/thread-store';

import {
  ROW_END,
  ROW_MAIN,
  rowClass,
  RowHoverActions,
  RowRestSlot,
  TITLE_LINE_HEIGHT,
} from './row-parts';
import { resolveRowDetails, type CompactRow } from './thread-row-meta';
import {
  CreateBranchDialog,
  RenameThreadDialog,
  useCreateBranchDialog,
  useRenameThreadDialog,
} from './ThreadItemDialogs';
import { ThreadItemMetaRow, ThreadItemTitleRow, ThreadRowIndicators } from './ThreadItemRows';
import { ThreadRowCard } from './ThreadRowCard';

export interface ThreadItemProps {
  thread: Thread;
  projectPath: string;
  isSelected: boolean;
  onSelect: () => void;
  subtitle?: string;
  projectColor?: string;
  timeValue?: string;
  search?: string;
  contentSnippet?: string;
  /**
   * Show the agent's last message in the snippet slot, to fill a wide row (the
   * thread search). The sidebar leaves it off: its rows are narrow.
   */
  showLastMessage?: boolean;
  titleBadge?: ReactNode;
  metadataBadge?: ReactNode;
  hideActions?: boolean;
  /**
   * One line (the sidebar's list): the title and its icons, with the
   * branch and the changes in the card the row opens on hover.
   * `with-project` adds a second line with the project's icon and name, for a
   * list that mixes projects.
   */
  compact?: CompactRow;
  /**
   * Open a card beside the row on hover, with its status in words and what a
   * compact row leaves out. Only for the left sidebar's lists: elsewhere the row
   * is wide enough, and the card covers what is next to the list.
   */
  hoverCard?: boolean;
  onRename?: (newTitle: string) => void;
  onArchive?: () => void;
  onPin?: () => void;
  onDelete?: () => void;
  gitStatus?: GitStatusInfo;
  href?: string;
}

// Custom comparator: only re-render when visually-relevant props change.
// Uses shared `threadsVisuallyEqual` for the thread object comparison,
// preventing re-renders from high-churn fields (cost, sessionId, etc.).
const THREAD_ITEM_COMPARED_PROPS = [
  'isSelected',
  'onSelect',
  'onRename',
  'onArchive',
  'onPin',
  'onDelete',
  'subtitle',
  'projectColor',
  'timeValue',
  'search',
  'contentSnippet',
  'showLastMessage',
  'titleBadge',
  'metadataBadge',
  'hideActions',
  'hoverCard',
  'compact',
  'projectPath',
  'gitStatus',
  'href',
] as const satisfies readonly (keyof ThreadItemProps)[];

function threadItemAreEqual(prev: ThreadItemProps, next: ThreadItemProps): boolean {
  if (THREAD_ITEM_COMPARED_PROPS.some((key) => prev[key] !== next[key])) return false;
  return threadsVisuallyEqual(prev.thread, next.thread);
}

/** What the right end of a row's title line shows while the row is not hovered. */
interface RowRest {
  time: string;
  /** What shows in place of the time, if anything. */
  status: ThreadRowStatus | null;
  /** The status in words, with the time it takes the place of: "Failed · 2d". */
  text?: string;
  /** The id of those words, which describe the row's button; none without a status. */
  descriptionId?: string;
}

function rowRest(time: string, status: ThreadRowStatus | null, descriptionId: string): RowRest {
  if (!status) return { time, status };
  return { time, status, text: `${status.label} · ${time}`, descriptionId };
}

/** The row's status or time (`RowRestSlot`). */
function ThreadItemRest({ thread, rest }: { thread: Thread; rest: RowRest }) {
  return (
    <RowRestSlot
      glyph={rest.status && <ThreadRowStatusGlyph thread={thread} status={rest.status} />}
      text={rest.text}
      descriptionId={rest.descriptionId}
      time={rest.time}
      narrow={!!thread.pinned}
      testId={`thread-rest-${thread.id}`}
    />
  );
}

/**
 * "Stop factory run", while the run a thread belongs to works outside its
 * agent (the agent's own Stop is gone then); nothing otherwise.
 */
function StopFactoryRunItem({
  thread,
  activity,
}: {
  thread: Thread;
  activity: ThreadActivityView;
}) {
  const { t } = useTranslation();
  const runId = activity.activity === 'factory' ? activity.run?.id : undefined;
  if (!runId) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        variant="destructive"
        data-testid={`thread-stop-factory-run-${thread.id}`}
        onClick={(e) => {
          e.stopPropagation();
          void controlFactoryRun('stop', thread.projectId, runId)
            .andTee(() => toast.success(t('factory.toast.stopped', 'Run stopped')))
            .orTee((error) => toastError(error, 'factory'));
        }}
      >
        <Factory className="icon-sm" />
        {t('factory.activity.stopRun', 'Stop factory run')}
      </DropdownMenuItem>
    </>
  );
}

interface ThreadItemActionsProps {
  thread: Thread;
  rest: RowRest;
  /** The row is the open thread: the overlaid menu takes the selected row's background. */
  isSelected: boolean;
  isBusy: boolean;
  isRunning: boolean;
  activity: ThreadActivityView;
  onRename?: () => void;
  onCreateBranch: () => void;
  onArchive?: () => void;
  onPin?: () => void;
  onDelete?: () => void;
}

/**
 * The button that pins the thread, beside the ⋮ on hover, or unpins a pinned one:
 * then it always shows, as the mark that the thread is pinned, and crosses the
 * pin out while it is pointed at or focused.
 * Offered whenever the lister passes `onPin`, busy or not: pinning only moves
 * the row to the sidebar's Inbox, or keeps it there when newer ones end.
 */
function PinButton(props: { thread: Thread; onPin?: () => void }) {
  const { thread, onPin } = props;
  const { t } = useTranslation();
  if (!onPin) return null;
  const label = thread.pinned ? t('sidebar.unpin', 'Unpin') : t('sidebar.pin', 'Pin');
  return (
    <WithTooltip label={label}>
      <Button
        variant="muted"
        size="icon-xs"
        className="group/pin"
        aria-label={label}
        data-testid={`thread-pin-toggle-${thread.id}`}
        onClick={(e) => {
          e.stopPropagation();
          onPin();
        }}
      >
        {thread.pinned ? (
          <>
            <Pin className="icon-sm group-hover/pin:hidden group-focus-visible/pin:hidden" />
            <PinOff className="icon-sm hidden group-hover/pin:block group-focus-visible/pin:block" />
          </>
        ) : (
          <Pin className="icon-sm" />
        )}
      </Button>
    </WithTooltip>
  );
}

/** Whether the row offers "Move to Done": who may change the thread, idle, not done yet. */
function canMoveToDone(thread: Thread, canChange: boolean, isBusy: boolean): boolean {
  return canChange && !isBusy && thread.stage !== 'done';
}

/**
 * Move the thread to Done, then close its grid column (a done thread leaves the grid).
 * A failed move rolls the row back with a toast and keeps the grid as it was.
 */
async function moveToDone(threadId: string) {
  const result = await moveThreadStage(threadId, 'done');
  if (result.isOk()) removeThreadFromGrid(threadId);
}

/** The hover button, first of the row's actions, that moves the thread to Done (`canMoveToDone`). */
function MoveToDoneButton({ thread }: { thread: Thread }) {
  const { t } = useTranslation();
  const label = t('sidebar.moveToDone', 'Move to Done');
  return (
    <WithTooltip label={label}>
      <Button
        variant="muted"
        size="icon-xs"
        aria-label={label}
        // The title's line makes room for it on hover (`ThreadItemRows`).
        data-done-action
        data-testid={`thread-item-done-${thread.id}`}
        onClick={(e) => {
          e.stopPropagation();
          void moveToDone(thread.id);
        }}
      >
        <Check className="icon-sm" />
      </Button>
    </WithTooltip>
  );
}

/** "Convert to worktree" and "Create branch", between separators. */
function BranchMenuItems({
  thread,
  onCreateBranch,
}: {
  thread: Thread;
  onCreateBranch: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        data-testid={`thread-convert-worktree-${thread.id}`}
        onClick={async (e) => {
          e.stopPropagation();
          const result = await api.convertToWorktree(thread.id);
          if (result.isErr()) {
            toastError(result.error);
          }
        }}
      >
        <GitFork className="icon-sm" />
        {t('dialog.convertToWorktreeTitle')}
      </DropdownMenuItem>
      <DropdownMenuItem
        data-testid={`thread-create-branch-${thread.id}`}
        onClick={(e) => {
          e.stopPropagation();
          onCreateBranch();
        }}
      >
        <GitBranch className="icon-sm" />
        {t('dialog.createBranchTitle')}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}

/** Rename, stop, archive and delete: each offered when the lister passes its handler. */
function LifecycleMenuItems({
  thread,
  activity,
  isBusy,
  isRunning,
  onRename,
  onArchive,
  onDelete,
}: Pick<
  ThreadItemActionsProps,
  'thread' | 'activity' | 'isBusy' | 'isRunning' | 'onRename' | 'onArchive' | 'onDelete'
>) {
  const { t } = useTranslation();
  return (
    <>
      {onRename && (
        <DropdownMenuItem
          data-testid={`thread-rename-${thread.id}`}
          onClick={(e) => {
            e.stopPropagation();
            onRename();
          }}
        >
          <Pencil className="icon-sm" />
          {t('sidebar.rename')}
        </DropdownMenuItem>
      )}
      {isRunning && (
        <>
          <DropdownMenuSeparator />
          <StopThreadMenuItem threadId={thread.id} />
        </>
      )}
      <StopFactoryRunItem thread={thread} activity={activity} />
      {onArchive && !isBusy && (
        <DropdownMenuItem
          onClick={(e) => {
            e.stopPropagation();
            onArchive();
          }}
        >
          <Archive className="icon-sm" />
          {t('sidebar.archive')}
        </DropdownMenuItem>
      )}
      {onDelete && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            data-testid={`thread-delete-${thread.id}`}
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
          >
            <Trash2 className="icon-sm" />
            {t('common.delete')}
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

function ThreadItemActions({
  thread,
  rest,
  isSelected,
  isBusy,
  isRunning,
  activity,
  onRename,
  onCreateBranch,
  onArchive,
  onPin,
  onDelete,
}: ThreadItemActionsProps) {
  const { t } = useTranslation();
  const [openDropdown, setOpenDropdown] = useState(false);
  const handleDropdownChange = useCallback((open: boolean) => setOpenDropdown(open), []);

  const pinButton = <PinButton thread={thread} onPin={onPin} />;
  // Same gate as Archive: the lister offers it only to who may change the thread.
  const doneButton = canMoveToDone(thread, !!onArchive, isBusy) && (
    <MoveToDoneButton thread={thread} />
  );
  const actions = (
    <RowHoverActions
      rest={<ThreadItemRest thread={thread} rest={rest} />}
      selected={isSelected}
      open={openDropdown}
    >
      {!thread.pinned && doneButton}
      {!thread.pinned && pinButton}
      <DropdownMenu onOpenChange={handleDropdownChange}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="muted"
            size="icon-xs"
            aria-label={t('sidebar.threadActions', 'Thread actions')}
            data-testid={`thread-item-more-${thread.id}`}
            onClick={(e) => e.stopPropagation()}
          >
            <MoreVertical className="icon-sm" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="bottom">
          <ThreadOpenMenuItems thread={thread} />
          {canConvertToWorktree(thread) && !isBusy && (
            <BranchMenuItems thread={thread} onCreateBranch={onCreateBranch} />
          )}
          <LifecycleMenuItems
            thread={thread}
            activity={activity}
            isBusy={isBusy}
            isRunning={isRunning}
            onRename={onRename}
            onArchive={onArchive}
            onDelete={onDelete}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </RowHoverActions>
  );
  if (!thread.pinned) return actions;
  // The pin always shows, in the place it has among the hover actions: Done
  // comes in at its left, over the title, and the ⋮ at its right.
  return (
    <div className={cn('flex items-center gap-0.5', TITLE_LINE_HEIGHT)}>
      {doneButton && (
        <RowHoverActions rest={null} selected={isSelected} open={openDropdown}>
          {doneButton}
        </RowHoverActions>
      )}
      {pinButton}
      {actions}
    </div>
  );
}

const NEW_WINDOW_FEATURES = 'noopener,noreferrer,popup=yes,width=1280,height=900';

function openThreadInNewWindow(e: React.MouseEvent, href: string) {
  e.preventDefault();
  e.stopPropagation();
  window.open(href, '_blank', NEW_WINDOW_FEATURES);
}

/** Pointer / keyboard handlers for the row's selection button. */
function useThreadRowHandlers(
  threadId: string,
  isSelected: boolean,
  threadHref: string,
  onSelect: () => void,
) {
  const prefetch = () => {
    if (!isSelected) useThreadStore.getState().prefetchThread(threadId);
  };
  return {
    onPointerEnter: prefetch,
    onFocus: prefetch,
    onClick: (e: React.MouseEvent) => {
      if (e.ctrlKey || e.metaKey) {
        openThreadInNewWindow(e, threadHref);
        return;
      }
      // Alt+click: in the grid, open it in a new column even when there is only one.
      if (e.altKey && openThreadInNewGridColumn(threadId)) return;
      onSelect();
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelect();
      }
    },
    // Middle-click also opens in a new window for consistency
    onAuxClick: (e: React.MouseEvent) => {
      if (e.button === 1) openThreadInNewWindow(e, threadHref);
    },
  };
}

/**
 * Keep the last known git status so the widget doesn't flicker away during
 * transient undefined gaps (e.g. thread selection race conditions).
 */
function useStickyGitStatus(gitStatus?: GitStatusInfo) {
  const [lastGitStatus, setLastGitStatus] = useState(gitStatus);
  if (gitStatus && gitStatus !== lastGitStatus) setLastGitStatus(gitStatus);
  return gitStatus ?? lastGitStatus;
}

interface ThreadItemTrailingProps {
  thread: Thread;
  rest: RowRest;
  isSelected: boolean;
  activity: ThreadActivityView;
  hideActions?: boolean;
  onRename?: () => void;
  onCreateBranch: () => void;
  onArchive?: () => void;
  onPin?: () => void;
  onDelete?: () => void;
}

function ThreadItemTrailing({ hideActions, rest, thread, ...actions }: ThreadItemTrailingProps) {
  // Thread status (used for busy checks + dropdown gating). A factory run
  // working outside the agent keeps the thread busy: no archive meanwhile.
  const isRunning = thread.status === 'running';
  const isBusy =
    isRunning || thread.status === 'setting_up' || actions.activity.activity === 'factory';
  return (
    <div className={ROW_END}>
      {hideActions ? (
        <ThreadItemRest thread={thread} rest={rest} />
      ) : (
        <ThreadItemActions
          thread={thread}
          rest={rest}
          isBusy={isBusy}
          isRunning={isRunning}
          {...actions}
        />
      )}
    </div>
  );
}

/** All of a row's hooks + derived values, kept out of the render body. */
function useThreadItemState({
  thread,
  isSelected,
  onSelect,
  timeValue,
  gitStatus,
  href,
  onRename,
  subtitle,
  compact,
}: Pick<
  ThreadItemProps,
  | 'thread'
  | 'isSelected'
  | 'onSelect'
  | 'timeValue'
  | 'gitStatus'
  | 'href'
  | 'onRename'
  | 'subtitle'
  | 'compact'
>) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const renameDialog = useRenameThreadDialog(thread.title, onRename);
  const createBranchDialog = useCreateBranchDialog(thread.id, thread.projectId);
  const effectiveGitStatus = useStickyGitStatus(gitStatus);

  // A held message is one of the row's icons, beside its commands and watchers.
  const { status, activity } = useThreadRowStatus(thread, { heldApart: true });
  const descriptionId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const displayTime = timeValue ?? timeAgo(thread.createdAt, t, now);
  const threadHref = href ?? buildThreadPath(thread);
  const rowHandlers = useThreadRowHandlers(thread.id, isSelected, threadHref, onSelect);

  return {
    rowRef,
    rest: rowRest(displayTime, status, descriptionId),
    activity,
    details: resolveRowDetails(thread, {
      compact,
      projectName: subtitle,
      gitStatus: effectiveGitStatus,
    }),
    fullGitStatus: effectiveGitStatus,
    rowHandlers,
    handleRename: onRename ? renameDialog.openDialog : undefined,
    renameDialog,
    createBranchDialog,
  };
}

export const ThreadItem = memo(function ThreadItem({
  thread,
  projectPath,
  isSelected,
  onSelect,
  subtitle,
  projectColor,
  timeValue,
  search,
  contentSnippet,
  showLastMessage = false,
  titleBadge,
  metadataBadge,
  compact,
  hoverCard = false,
  onRename,
  gitStatus,
  href,
  // What it passes through to the row's end: whether it has actions, and the
  // hover and ⋮ ones (pin, archive, delete).
  ...menuActions
}: ThreadItemProps) {
  const {
    rowRef,
    rest,
    activity,
    details,
    fullGitStatus,
    rowHandlers,
    handleRename,
    renameDialog,
    createBranchDialog,
  } = useThreadItemState({
    thread,
    isSelected,
    onSelect,
    timeValue,
    gitStatus,
    href,
    onRename,
    subtitle,
    compact,
  });

  return (
    <div ref={rowRef} className={rowClass(isSelected)}>
      {/* A `div` with the button role, not a `<button>`: the title row holds the
          PR chip, itself a button and a GitHub link, and HTML does not allow
          either inside a `<button>`. `rowHandlers` handles Enter and Space. */}
      <ThreadRowCard
        thread={thread}
        enabled={hoverCard}
        details={details.card}
        gitStatus={fullGitStatus}
        // The row's dot says it is unread: the card does not repeat it.
        status={rest.status?.rest === 'unread' ? undefined : rest.text}
        rowRef={rowRef}
      >
        <div
          role="button"
          tabIndex={0}
          aria-describedby={rest.descriptionId}
          data-testid={`thread-item-${thread.id}`}
          {...rowHandlers}
          className={cn(ROW_MAIN, 'cursor-pointer')}
        >
          {/* Row 1: Title */}
          <ThreadItemTitleRow
            thread={thread}
            search={search}
            titleBadge={titleBadge}
            compact={!!compact}
            indicators={
              <ThreadRowIndicators
                thread={thread}
                projectName={subtitle}
                markedProject={details.projectName}
                projectColor={projectColor}
                gitStatus={details.gitStatus}
                metadataBadge={metadataBadge}
              />
            }
          />

          {/* Row 2: project chip, PR and git chip + snippet; in a compact row, the project alone */}
          <ThreadItemMetaRow
            compact={!!compact}
            thread={thread}
            subtitle={details.projectName}
            projectColor={projectColor}
            projectPath={projectPath}
            gitStatus={details.gitStatus}
            metadataBadge={metadataBadge}
            contentSnippet={contentSnippet}
            showLastMessage={showLastMessage}
            search={search}
          />
        </div>
      </ThreadRowCard>
      <ThreadItemTrailing
        thread={thread}
        rest={rest}
        isSelected={isSelected}
        activity={activity}
        onRename={handleRename}
        onCreateBranch={createBranchDialog.openDialog}
        {...menuActions}
      />

      <RenameThreadDialog thread={thread} dialog={renameDialog} />
      <CreateBranchDialog thread={thread} dialog={createBranchDialog} />
    </div>
  );
}, threadItemAreEqual);
