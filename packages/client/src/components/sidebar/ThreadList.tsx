import type { Thread, GitStatusInfo } from '@funny/shared';
import { ChevronRight, Folder, NotebookPen } from 'lucide-react';
import { useMemo, useCallback, useRef, useLayoutEffect, memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { openThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useGitStatuses } from '@/data/git-status/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useLoadedThreadsIn } from '@/data/threads/hooks';
import {
  ACTIVITY_LIMIT,
  selectActivityThreads,
  selectRecentDoneThreads,
} from '@/data/threads/views';
import { useGridThreadDrag } from '@/hooks/use-grid-thread-drag';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { useSidebarActiveThreadId } from '@/hooks/use-sidebar-active-thread-id';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { isThreadRunning, threadListTime } from '@/lib/thread-utils';
import { isAutomatedThread, isScratch } from '@/lib/thread-variant';
import { resolveThreadBranch } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { goToThread } from '@/navigation/go-to-thread';
import { buildThreadPath } from '@/navigation/thread-paths';
import { useActivitySortStore } from '@/stores/activity-sort-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadGroupsStore, type ThreadGroupId } from '@/stores/thread-groups-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { compactRowFor, groupThreadsByProject, type CompactRow } from './thread-row-meta';
import { ThreadItem } from './ThreadItem';
import { ViewAllButton } from './ViewAllButton';

const openThreadSearch = () => useUIStore.getState().setThreadSearchOpen(true);

interface EnrichedThread extends Thread {
  projectName: string;
  projectPath: string;
  projectColor?: string;
}

interface ThreadListProps {
  onRenameThread: (threadId: string, projectId: string, title: string) => void;
  onArchiveThread: (
    threadId: string,
    projectId: string,
    title: string,
    isWorktree: boolean,
  ) => void;
  onDeleteThread: (threadId: string, projectId: string, title: string, isWorktree: boolean) => void;
  /**
   * `activity` (default): threads that ran or are running, not done.
   * `done`: the threads recently moved to done; renders nothing when there are none.
   */
  variant?: 'activity' | 'done';
}

export function ThreadList({
  onRenameThread,
  onArchiveThread,
  onDeleteThread,
  variant = 'activity',
}: ThreadListProps) {
  const { t: _t } = useTranslation();
  const navigate = useStableNavigate();
  // Every loaded project list plus scratch, from a live query on the threads collection.
  // With projects picked in the global sidebar, only their threads.
  // The scratch pads, when picked, are listed beside the picked projects (or alone).
  const pickedProjectIds = useSidebarProjectStore((s) => s.projectIds);
  const scratchPicked = useSidebarProjectStore((s) => s.scratchPicked);
  const inScope = useLoadedThreadsIn(scratchPicked ? [] : pickedProjectIds);
  const loadedThreads = useMemo(() => {
    if (!scratchPicked) return inScope;
    const picked = new Set(pickedProjectIds);
    return inScope.filter((th) => isScratch(th) || picked.has(th.projectId));
  }, [inScope, scratchPicked, pickedProjectIds]);
  // Highlight follows the URL (or the focused grid cell while on /grid).
  const activeThreadId = useSidebarActiveThreadId();
  const projects = useProjects();
  const sort = useActivitySortStore((s) => s.sort);

  const { threads, totalCount } = useMemo(() => {
    const projectMap = new Map(
      projects.map((p) => [p.id, { name: p.name, path: p.path, color: p.color }]),
    );
    // Factory and automation threads have their own views (queue, inbox).
    const userThreads = loadedThreads.filter((th) => !isAutomatedThread(th));
    const activity = selectListThreads(userThreads, variant, sort);
    const enriched: EnrichedThread[] = activity.threads.map((thread) => {
      if (isScratch(thread)) {
        return {
          ...thread,
          projectName: _t('sidebar.scratchTitle', { defaultValue: 'Quick Chats' }),
          projectPath: '',
        };
      }
      const project = projectMap.get(thread.projectId);
      return {
        ...thread,
        projectName: project?.name ?? thread.projectId,
        projectPath: project?.path ?? '',
        projectColor: project?.color,
      };
    });
    return { threads: enriched, totalCount: activity.totalCount };
  }, [loadedThreads, projects, sort, variant, _t]);

  const gitStatusByThread = useGitStatuses(threads);

  // Keep a ref to threads so handleSelect always reads the latest list.
  const threadsRef = useRef(threads);
  useLayoutEffect(() => {
    threadsRef.current = threads;
  }, [threads]);

  // Stable callbacks that avoid creating new closures per thread inside .map().
  // ThreadItem is memo'd, so stable references prevent unnecessary re-renders.
  const handleSelect = useCallback(
    async (threadId: string, projectId: string) => {
      // In the grid view the thread opens in the grid, not in the single view.
      if (openThreadInGrid(threadId)) return;
      const thread = threadsRef.current.find((th) => th.id === threadId);
      // Expand/select project, kick hydration, and navigate — all via the one
      // facade. Falls back to a non-scratch target when the row isn't in the
      // current list (e.g. cross-project deep action).
      goToThread(navigate, thread ?? { id: threadId, projectId, isScratch: false });
    },
    [navigate],
  );

  const handleRename = useCallback(
    (thread: EnrichedThread, newTitle: string) => {
      onRenameThread(thread.id, thread.projectId, newTitle);
    },
    [onRenameThread],
  );

  const handleArchive = useCallback(
    (thread: EnrichedThread) => {
      onArchiveThread(
        thread.id,
        thread.projectId,
        thread.title,
        thread.mode === 'worktree' &&
          !!resolveThreadBranch(thread) &&
          thread.provider !== 'external',
      );
    },
    [onArchiveThread],
  );

  const pinThread = useThreadStore((s) => s.pinThread);
  const handlePin = useCallback(
    (thread: EnrichedThread) => {
      pinThread(thread.id, thread.projectId, !thread.pinned);
    },
    [pinThread],
  );

  const handleDelete = useCallback(
    (thread: EnrichedThread) => {
      onDeleteThread(
        thread.id,
        thread.projectId,
        thread.title,
        thread.mode === 'worktree' &&
          !!resolveThreadBranch(thread) &&
          thread.provider !== 'external',
      );
    },
    [onDeleteThread],
  );

  const renderRows = (group: readonly EnrichedThread[], compact: CompactRow) =>
    group.map((thread) => (
      <ThreadListItem
        key={thread.id}
        thread={thread}
        isSelected={activeThreadId === thread.id}
        isRunning={isThreadRunning(thread)}
        compact={compact}
        gitStatus={gitStatusByThread[thread.id]}
        onSelect={handleSelect}
        onRename={handleRename}
        onArchive={handleArchive}
        onPin={handlePin}
        onDelete={handleDelete}
      />
    ));

  // The Activity selection puts pinned threads first, so they are the leading rows.
  const pinnedCount = variant === 'activity' ? countLeadingPinned(threads) : 0;

  return (
    <ThreadListBody
      variant={variant}
      threads={threads}
      renderRows={renderRows}
      pinnedCount={pinnedCount}
      totalCount={totalCount}
      // The same thread search popup as the top bar's search and Ctrl+Shift+L,
      // not the full-screen `/list` page.
      onViewAll={openThreadSearch}
    />
  );
}

/** How many threads at the start of the list are pinned. */
function countLeadingPinned(threads: readonly Thread[]): number {
  const firstUnpinned = threads.findIndex((thread) => !thread.pinned);
  return firstUnpinned === -1 ? threads.length : firstUnpinned;
}

/**
 * The list's groups. The Activity variant is two sibling groups: "Pinned" (the
 * first `pinnedCount` rows, only when there are any) and "Activity" (the other
 * rows by project, or its empty note, and a link to every thread past the limit). The
 * done variant is the "Recently done" group (nothing when empty).
 */
function ThreadListBody(props: {
  variant: NonNullable<ThreadListProps['variant']>;
  threads: readonly EnrichedThread[];
  renderRows: (threads: readonly EnrichedThread[], compact: CompactRow) => ReactNode;
  pinnedCount: number;
  totalCount: number;
  onViewAll: () => void;
}) {
  const { t } = useTranslation();
  // Rows outside a project's group name theirs when the list mixes projects.
  const mixed = compactRowFor(props.threads);
  if (props.variant === 'done') {
    return props.threads.length > 0 ? (
      <ThreadGroup
        id="recent-done"
        title={t('sidebar.recentlyDone', 'Recently done')}
        count={props.threads.length}
      >
        {props.renderRows(props.threads, mixed)}
      </ThreadGroup>
    ) : null;
  }
  const pinned = props.threads.slice(0, props.pinnedCount);
  const unpinned = props.threads.slice(props.pinnedCount);
  const viewAll = props.totalCount > ACTIVITY_LIMIT && <ViewAllButton onClick={props.onViewAll} />;
  return (
    <>
      {pinned.length > 0 && (
        <ThreadGroup id="pinned" title={t('sidebar.pinned', 'Pinned')} count={pinned.length}>
          {props.renderRows(pinned, mixed)}
        </ThreadGroup>
      )}
      {/* With only pinned threads, the Activity group would be empty. */}
      {(unpinned.length > 0 || pinned.length === 0) && (
        <ThreadGroup id="activity" title={t('sidebar.threadsTitle')} count={unpinned.length}>
          {unpinned.length > 0 ? (
            <div className="space-y-1.5">
              {groupThreadsByProject(unpinned).map((group) => (
                <ProjectThreads
                  key={group.id}
                  id={group.id}
                  name={group.threads[0].projectName}
                  color={group.threads[0].projectColor}
                  count={group.threads.length}
                >
                  {props.renderRows(group.threads, 'without-project')}
                </ProjectThreads>
              ))}
            </div>
          ) : (
            <p
              data-testid="activity-no-threads"
              className="text-muted-foreground px-2 py-2 text-xs"
            >
              {t('sidebar.noThreads')}
            </p>
          )}
          {viewAll}
        </ThreadGroup>
      )}
      {unpinned.length === 0 && pinned.length > 0 && viewAll}
    </>
  );
}

/**
 * One group of the thread list (Pinned, Activity, Recently done): a
 * collapsible header over its rows, with their count while it is collapsed.
 * Whether it is collapsed is remembered on the device (`thread-groups-store`).
 * Its test ids are `sidebar-<id>-toggle` and `sidebar-<id>-list`.
 */
function ThreadGroup({
  id,
  title,
  count,
  children,
}: {
  id: ThreadGroupId;
  title: string;
  count: number;
  children: ReactNode;
}) {
  const isExpanded = useThreadGroupsStore((s) => !s.collapsed[id]);
  const setCollapsed = useThreadGroupsStore((s) => s.setCollapsed);
  return (
    <Collapsible
      open={isExpanded}
      onOpenChange={(open) => setCollapsed(id, !open)}
      className="min-w-0 not-first:mt-2"
    >
      <CollapsibleTrigger asChild>
        <button
          type="button"
          data-testid={`sidebar-${id}-toggle`}
          className="text-muted-foreground hover:bg-accent/50 hover:text-foreground flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-2 text-left select-none"
        >
          <ChevronRight className={cn('icon-sm', isExpanded && 'rotate-90')} />
          <h2 className="text-xs font-semibold tracking-wider uppercase">{title}</h2>
          {!isExpanded && count > 0 && (
            <span data-testid={`sidebar-${id}-count`} className="ml-1 text-xs tabular-nums">
              {count}
            </span>
          )}
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent data-testid={`sidebar-${id}-list`}>
        <div className="space-y-0.5">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * A project's threads in the Activity group, under its folder and name, so the
 * rows need not repeat it. The scratch threads are one more, under their icon.
 */
function ProjectThreads(props: {
  id: string;
  name: string;
  color?: string;
  count: number;
  children: ReactNode;
}) {
  const groupId = `project:${props.id}` as const;
  const isExpanded = useThreadGroupsStore((s) => !s.collapsed[groupId]);
  const setCollapsed = useThreadGroupsStore((s) => s.setCollapsed);
  const Icon = props.id === 'scratch' ? NotebookPen : Folder;
  return (
    <Collapsible
      open={isExpanded}
      onOpenChange={(open) => setCollapsed(groupId, !open)}
      className="min-w-0"
    >
      <CollapsibleTrigger asChild>
        <button
          type="button"
          data-testid={`sidebar-project-toggle-${props.id}`}
          className="group/project text-muted-foreground hover:bg-accent/50 hover:text-foreground flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left select-none"
        >
          <span
            aria-hidden="true"
            className={cn(
              'shrink-0',
              props.color && 'text-[color:var(--project-color)] [&>svg]:fill-current',
            )}
            style={props.color ? { '--project-color': props.color } : undefined}
          >
            <Icon className="icon-sm" />
          </span>
          <h3 className="truncate text-xs font-semibold">{props.name}</h3>
          {!isExpanded && <span className="text-xs tabular-nums">{props.count}</span>}
          {/* At rest only the folder leads the header: the chevron shows on hover and while collapsed. */}
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'icon-xs ml-auto shrink-0',
              isExpanded &&
                'rotate-90 opacity-0 group-hover/project:opacity-100 group-focus-visible/project:opacity-100',
            )}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent data-testid={`sidebar-project-list-${props.id}`}>
        <div className="space-y-0.5">{props.children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The threads a list variant shows. */
function selectListThreads(
  threads: Thread[],
  variant: NonNullable<ThreadListProps['variant']>,
  sort: Parameters<typeof selectActivityThreads>[1],
) {
  return variant === 'done'
    ? selectRecentDoneThreads(threads)
    : selectActivityThreads(threads, sort);
}

// Wrapper that converts stable (threadId, projectId) callbacks into the
// parameterless callbacks that ThreadItem expects, memoized per thread.
const ThreadListItem = memo(function ThreadListItem({
  thread,
  isSelected,
  isRunning,
  compact,
  gitStatus,
  onSelect,
  onRename,
  onArchive,
  onPin,
  onDelete,
}: {
  thread: EnrichedThread;
  isSelected: boolean;
  isRunning: boolean;
  compact: CompactRow;
  gitStatus?: GitStatusInfo;
  onSelect: (threadId: string, projectId: string) => void;
  onRename: (thread: EnrichedThread, newTitle: string) => void;
  onArchive: (thread: EnrichedThread) => void;
  onPin: (thread: EnrichedThread) => void;
  onDelete: (thread: EnrichedThread) => void;
}) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  // Use a ref for the thread so callbacks stay stable even when the
  // thread object reference changes (e.g. cost/sessionId updates).
  const threadRef = useRef<EnrichedThread>(thread);
  useLayoutEffect(() => {
    threadRef.current = thread;
  }, [thread]);

  // Drag support: allow dragging threads into grid cells
  const { dragRef, isDragging } = useGridThreadDrag(thread.id, thread.projectId);

  const handleSelect = useCallback(
    () => onSelect(thread.id, thread.projectId),
    [onSelect, thread.id, thread.projectId],
  );
  const handleRename = useCallback(
    (newTitle: string) => onRename(threadRef.current, newTitle),
    [onRename, threadRef],
  );
  const handleArchive = useCallback(() => onArchive(threadRef.current), [onArchive, threadRef]);
  const handlePin = useCallback(() => onPin(threadRef.current), [onPin, threadRef]);
  const handleDelete = useCallback(() => onDelete(threadRef.current), [onDelete, threadRef]);

  return (
    <div ref={dragRef} className={cn(isDragging && 'opacity-50')}>
      <ThreadItem
        thread={thread}
        projectPath={thread.projectPath}
        isSelected={isSelected}
        subtitle={thread.projectName}
        projectColor={thread.projectColor}
        compact={compact}
        timeValue={threadListTime(thread, t, now)}
        gitStatus={gitStatus}
        href={buildThreadPath(thread)}
        onSelect={handleSelect}
        onRename={handleRename}
        onArchive={isRunning ? undefined : handleArchive}
        onPin={handlePin}
        onDelete={handleDelete}
      />
    </div>
  );
});
