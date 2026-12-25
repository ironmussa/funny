import type { Thread, GitStatusInfo } from '@funny/shared';
import {
  Archive,
  CircleCheck,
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
import { HoverTimeMenu } from '@/components/ui/hover-time-menu';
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
   * Items of the place that lists the row, at the end of the thread's ⋮ menu
   * (e.g. a worktree's "Open directory" and "Delete worktree" in the worktrees list).
   */
  extraMenuItems?: ReactNode;
  /**
   * Show the project and branch chips (default). Off where the lister names both
   * itself (the worktrees list, of one project, headed by each branch).
   */
  powerline?: boolean;
  /**
   * Always one line (the sidebar's list): the title and its icons, with the
   * project, the branch and the changes in the card the row opens on hover.
   * `with-project` adds the project's icon, for a list that mixes projects.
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
  'extraMenuItems',
  'powerline',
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

/** The height of the title's line (`text-sm leading-tight`), so the time lines up with the title. */
const TITLE_LINE_HEIGHT = 'h-[1.09375rem]';

/**
 * The row's time, smaller than the title but on the title's baseline: an outer
 * line box of the title's font and line height (`text-sm leading-tight`), whose
 * strut sets the baseline, holding the smaller text inline.
 */
function TimeOnTitleLine({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <span className={cn('block text-sm leading-tight whitespace-nowrap', className)}>
      <span className="text-xs tabular-nums">{children}</span>
    </span>
  );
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

/**
 * The right end of a row's title line at rest: its status when it has one to
 * show, else its time. The slot is as wide as the longest time, so the title
 * keeps its width when the status changes; the glyph is centered where the ⋮
 * button comes in on hover.
 */
function ThreadItemRest({ thread, rest }: { thread: Thread; rest: RowRest }) {
  return (
    // `status-glyph-dots`: statuses show as dots here instead of icons.
    <span
      className={cn('status-glyph-dots flex min-w-10 items-center justify-end', TITLE_LINE_HEIGHT)}
      data-testid={`thread-rest-${thread.id}`}
    >
      {rest.status ? (
        <>
          <span className="flex w-7 justify-center">
            <ThreadRowStatusGlyph thread={thread} status={rest.status} />
          </span>
          <span id={rest.descriptionId} className="sr-only">
            {rest.text}
          </span>
        </>
      ) : (
        <TimeOnTitleLine className="text-muted-foreground pr-1">{rest.time}</TimeOnTitleLine>
      )}
    </span>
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
  extraMenuItems?: ReactNode;
}

/**
 * The hover button beside Done that pins the thread (or unpins a pinned one).
 * Offered whenever the lister passes `onPin`, busy or not: pinning only moves
 * the row to the sidebar's "Pinned" section.
 */
function PinButton(props: { thread: Thread; onPin?: () => void }) {
  const { thread, onPin } = props;
  const { t } = useTranslation();
  if (!onPin) return null;
  const label = thread.pinned ? t('sidebar.unpin', 'Unpin') : t('sidebar.pin', 'Pin');
  const Icon = thread.pinned ? PinOff : Pin;
  return (
    <WithTooltip label={label}>
      <Button
        variant="muted"
        size="icon-xs"
        aria-label={label}
        data-testid={`thread-pin-toggle-${thread.id}`}
        onClick={(e) => {
          e.stopPropagation();
          onPin();
        }}
      >
        <Icon className="icon-sm" />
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

/** The hover button beside the ⋮ that moves the thread to Done; nothing for a done thread. */
function MoveToDoneButton(props: { thread: Thread; canChange: boolean; isBusy: boolean }) {
  const { thread } = props;
  const { t } = useTranslation();
  if (!canMoveToDone(thread, props.canChange, props.isBusy)) return null;
  const label = t('sidebar.moveToDone', 'Move to Done');
  return (
    <WithTooltip label={label}>
      <Button
        variant="muted"
        size="icon-xs"
        aria-label={label}
        data-testid={`thread-item-done-${thread.id}`}
        onClick={(e) => {
          e.stopPropagation();
          void moveToDone(thread.id);
        }}
      >
        <CircleCheck className="icon-sm" />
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
  extraMenuItems,
}: ThreadItemActionsProps) {
  const { t } = useTranslation();
  const [openDropdown, setOpenDropdown] = useState(false);
  const handleDropdownChange = useCallback((open: boolean) => setOpenDropdown(open), []);

  return (
    <HoverTimeMenu
      time={<ThreadItemRest thread={thread} rest={rest} />}
      open={openDropdown}
      group="thread"
      layout="overlay"
      // One title line high (`text-sm leading-tight`): the time and the hover icons
      // sit centered on the title, also in a row with a second line.
      className={TITLE_LINE_HEIGHT}
      // The menu covers the end of the title: an opaque background of the row's color
      // (the hovered row's `bg-accent/50` laid on the sidebar, or the selected row's).
      menuSurface={isSelected ? 'selected' : 'sidebar'}
    >
      <div
        className={cn('flex items-center gap-0.5 rounded-md pl-1', !isSelected && 'bg-accent/50')}
      >
        <PinButton thread={thread} onPin={onPin} />
        {/* Same gate as Archive: the lister offers it only to who may change the thread. */}
        <MoveToDoneButton thread={thread} canChange={!!onArchive} isBusy={isBusy} />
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
            {extraMenuItems && (
              <>
                <DropdownMenuSeparator />
                {extraMenuItems}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </HoverTimeMenu>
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
      // Alt+click: in the grid, open it in a new column instead of the first one.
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
  extraMenuItems?: ReactNode;
}

function ThreadItemTrailing({ hideActions, rest, thread, ...actions }: ThreadItemTrailingProps) {
  // Thread status (used for busy checks + dropdown gating). A factory run
  // working outside the agent keeps the thread busy: no archive meanwhile.
  const isRunning = thread.status === 'running';
  const isBusy =
    isRunning || thread.status === 'setting_up' || actions.activity.activity === 'factory';
  return (
    <div className="flex shrink-0 items-start gap-1.5 pt-1.5 pr-1.5 pl-2">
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
  projectColor,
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
  | 'projectColor'
  | 'compact'
>) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const renameDialog = useRenameThreadDialog(thread.title, onRename);
  const createBranchDialog = useCreateBranchDialog(thread.id, thread.projectId);
  const effectiveGitStatus = useStickyGitStatus(gitStatus);

  const { status, activity } = useThreadRowStatus(thread);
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
      projectColor,
      gitStatus: effectiveGitStatus,
    }),
    fullGitStatus: effectiveGitStatus,
    rowHandlers,
    rowClassName: isSelected
      ? 'bg-sidebar-selected text-foreground'
      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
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
  powerline,
  compact,
  hoverCard = false,
  onRename,
  gitStatus,
  href,
  // What it passes through to the row's end: whether it has actions, and the
  // hover and ⋮ ones (pin, archive, delete and the lister's own).
  ...menuActions
}: ThreadItemProps) {
  const {
    rowRef,
    rest,
    activity,
    details,
    fullGitStatus,
    rowHandlers,
    rowClassName,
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
    projectColor,
    compact,
  });

  return (
    <div
      ref={rowRef}
      className={cn('group/thread w-full flex items-stretch rounded-md min-w-0', rowClassName)}
    >
      {/* A `div` with the button role, not a `<button>`: the title row holds the
          PR chip, itself a button and a GitHub link, and HTML does not allow
          either inside a `<button>`. `rowHandlers` handles Enter and Space. */}
      <ThreadRowCard
        thread={thread}
        enabled={hoverCard}
        details={details.card}
        gitStatus={fullGitStatus}
        status={rest.text}
        rowRef={rowRef}
      >
        <div
          role="button"
          tabIndex={0}
          aria-describedby={rest.descriptionId}
          data-testid={`thread-item-${thread.id}`}
          {...rowHandlers}
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 overflow-hidden bg-transparent py-1.5 pl-2 text-left"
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

          {/* Row 2, not in a compact row: project chip, PR and git chip + Snippet */}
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
            powerline={powerline}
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
