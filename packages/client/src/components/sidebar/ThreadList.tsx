import type { Thread, GitStatusInfo } from '@funny/shared';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import { ChevronRight, Folder, FolderOpen, NotebookPen } from 'lucide-react';
import {
  useMemo,
  useCallback,
  useRef,
  useLayoutEffect,
  useState,
  memo,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';

import { openThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useGitStatuses } from '@/data/git/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useLoadedThreadsIn, useProjectListTotals } from '@/data/threads/hooks';
import {
  selectActivityThreads,
  selectInboxThreads,
  selectRecentDoneThreads,
} from '@/data/threads/views';
import { useNavigatorShown } from '@/hooks/use-active-view';
import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { useGridThreadDrag } from '@/hooks/use-grid-thread-drag';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { useProjectReorder } from '@/hooks/use-project-reorder';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { isThreadRunning, threadListTime } from '@/lib/thread-utils';
import { isAutomatedThread, isScratch } from '@/lib/thread-variant';
import { resolveThreadBranch } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { goToThread } from '@/navigation/go-to-thread';
import { buildThreadPath } from '@/navigation/thread-paths';
import { useActivitySortStore } from '@/stores/activity-sort-store';
import { useProjectOrderStore } from '@/stores/project-order-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadGroupsStore, type ThreadGroupId } from '@/stores/thread-groups-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { ProjectGroupMenu } from './ProjectGroupMenu';
import { ProjectMoreThreads } from './ProjectMoreThreads';
import {
  compactRowFor,
  groupThreadsByProject,
  PROJECT_THREADS_STEP,
  SCRATCH_GROUP_ID,
  type CompactRow,
  type ProjectThreadGroup,
  type ShownThreads,
} from './thread-row-meta';
import { ThreadItem } from './ThreadItem';

/**
 * "Search all" of a project: the thread search popup of the top bar and
 * Ctrl+Shift+L, on that project (scratch threads have none: on every project).
 */
const searchAllThreadsOf = (groupId: string) =>
  useUIStore.getState().searchThreadsIn(groupId === SCRATCH_GROUP_ID ? null : groupId);

interface EnrichedThread extends Thread {
  projectName: string;
  projectPath: string;
  projectColor?: string;
}

/** What the list shows: rows of any project, then the ones grouped by project. */
interface ListedThreads {
  /** The Inbox (`selectInboxThreads`), or the done threads. */
  flat: EnrichedThread[];
  groups: ListedGroup[];
}

interface ListedGroup extends ProjectThreadGroup<EnrichedThread> {
  name: string;
  color?: string;
}

/** The projects with threads on the server that `loaded` does not have. */
function usePartlyLoadedProjects(loaded: readonly Thread[]): ReadonlySet<string> {
  const totals = useProjectListTotals();
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const { projectId } of loaded) counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
    return new Set(
      Array.from(counts.keys()).filter((id) => (totals[id] ?? 0) > (counts.get(id) ?? 0)),
    );
  }, [loaded, totals]);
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
  /** Ask to confirm the deletion of a project (its header's menu). */
  onDeleteProject: (projectId: string, name: string) => void;
  /**
   * `activity` (default): threads that ran or are running, not done.
   * `done`: the threads recently moved to done; renders nothing when there are none.
   */
  variant?: 'activity' | 'done';
}

/** The threads a variant of the list shows, of the projects picked in the global sidebar. */
function useListedThreads(
  variant: NonNullable<ThreadListProps['variant']>,
  shown: ShownThreads,
): ListedThreads & { partial: ReadonlySet<string> } {
  const { t: _t } = useTranslation();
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
  const projects = useProjects();
  const sort = useActivitySortStore((s) => s.sort);
  const limit = useSettingsStore((s) => s.projectThreadsLimit);
  const order = useProjectOrderStore((s) => s.order);

  const partial = usePartlyLoadedProjects(loadedThreads);

  // Factory and automation threads have their own views (queue, inbox).
  const userThreads = useMemo(
    () => loadedThreads.filter((th) => !isAutomatedThread(th)),
    [loadedThreads],
  );
  const activity = useMemo(() => selectActivityThreads(userThreads, sort), [userThreads, sort]);
  const inbox = useMemo(() => selectInboxThreads(activity), [activity]);
  // A pinned thread is only at the top; the rest of the Inbox is under its project too.
  const unpinned = useMemo(() => activity.filter((thread) => !thread.pinned), [activity]);

  const listed = useMemo((): ListedThreads => {
    const projectMap = new Map(
      projects.map((p) => [p.id, { name: p.name, path: p.path, color: p.color }]),
    );
    const scratchName = _t('sidebar.scratchTitle', { defaultValue: 'Quick Chats' });
    const enrich = (thread: Thread): EnrichedThread => {
      if (isScratch(thread)) return { ...thread, projectName: scratchName, projectPath: '' };
      const project = projectMap.get(thread.projectId);
      return {
        ...thread,
        projectName: project?.name ?? thread.projectId,
        projectPath: project?.path ?? '',
        projectColor: project?.color,
      };
    };
    if (variant === 'done') {
      return { flat: selectRecentDoneThreads(userThreads).map(enrich), groups: [] };
    }
    // Every project of the scope has its place, also without threads to list.
    const everyProject = pickedProjectIds.length === 0 && !scratchPicked;
    const listedProjectIds = projects
      .map((p) => p.id)
      .filter((id) => everyProject || pickedProjectIds.includes(id));
    return {
      flat: inbox.map(enrich),
      groups: groupThreadsByProject(
        unpinned,
        (projectId) => projectMap.get(projectId)?.name ?? projectId,
        limit,
        shown,
        order,
        listedProjectIds,
      ).map((group) => ({
        ...group,
        name:
          group.id === SCRATCH_GROUP_ID
            ? scratchName
            : (projectMap.get(group.id)?.name ?? group.id),
        color: projectMap.get(group.id)?.color,
        threads: group.threads.map(enrich),
      })),
    };
  }, [
    userThreads,
    inbox,
    unpinned,
    projects,
    pickedProjectIds,
    scratchPicked,
    variant,
    limit,
    shown,
    order,
    _t,
  ]);
  return useMemo(() => ({ ...listed, partial }), [listed, partial]);
}

export function ThreadList({
  onRenameThread,
  onArchiveThread,
  onDeleteThread,
  onDeleteProject,
  variant = 'activity',
}: ThreadListProps) {
  const navigate = useStableNavigate();
  const [shown, setShown] = useState<ShownThreads>({});
  // Highlight follows the URL (or the focused grid cell while on /grid).
  const activeThreadId = useFocusedThreadId();
  const listed = useListedThreads(variant, shown);
  const threads = useMemo(
    // By id: a thread can be in the Inbox and under its project.
    () => [
      ...new Map(
        [...listed.flat, ...listed.groups.flatMap((group) => group.threads)].map((thread) => [
          thread.id,
          thread,
        ]),
      ).values(),
    ],
    [listed],
  );
  const gitStatusByThread = useGitStatuses(threads, useNavigatorShown());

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
        threadDisplayTitle(thread.title),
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
        threadDisplayTitle(thread.title),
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

  // Rows outside a project's group name theirs when the list mixes projects.
  const flatRows = renderRows(listed.flat, compactRowFor(threads));
  if (variant === 'done') return <DoneSection rows={flatRows} />;
  return (
    <>
      <InboxSection rows={flatRows} />
      {/* Without projects (only quick chats) and every thread pinned, it would be empty. */}
      {(listed.groups.length > 0 || flatRows.length === 0) && (
        <ProjectsSection
          groups={listed.groups}
          partial={listed.partial}
          onShow={(id, count) => setShown((prev) => ({ ...prev, [id]: count }))}
          onDeleteProject={onDeleteProject}
          renderRows={(group) => renderRows(group, 'without-project')}
        />
      )}
    </>
  );
}

/** The threads recently moved to done; nothing when there are none. */
function DoneSection({ rows }: { rows: ReactNode[] }) {
  const { t } = useTranslation();
  if (rows.length === 0) return null;
  return (
    <ThreadGroup
      id="recent-done"
      title={t('sidebar.recentlyDone', 'Recently done')}
      count={rows.length}
    >
      {rows}
    </ThreadGroup>
  );
}

/** The pinned threads, the ones at work and the last ones that ended, of every project; nothing when there are none. */
function InboxSection({ rows }: { rows: ReactNode[] }) {
  const { t } = useTranslation();
  if (rows.length === 0) return null;
  return (
    <ThreadGroup id="inbox" title={t('sidebar.inbox', 'Inbox')} count={rows.length}>
      {rows}
    </ThreadGroup>
  );
}

/**
 * The threads that ran or are running, by project: a collapsible group of
 * one accordion per project, or a note when there are none. A project
 * without threads to list stays, with a line that says so.
 */
function ProjectsSection(props: {
  groups: ListedThreads['groups'];
  /** The projects with threads that are not loaded. */
  partial: ReadonlySet<string>;
  /** Show `count` of a project's threads; never fewer than the user's limit, so 0 closes it. */
  onShow: (groupId: string, count: number) => void;
  onDeleteProject: ThreadListProps['onDeleteProject'];
  renderRows: (threads: readonly EnrichedThread[]) => ReactNode;
}) {
  const { t } = useTranslation();
  const limit = useSettingsStore((s) => s.projectThreadsLimit);
  return (
    <ThreadGroup
      id="projects"
      title={t('sidebar.projectsTitle')}
      count={props.groups.reduce((sum, group) => sum + group.total, 0)}
    >
      {props.groups.length === 0 && (
        <p data-testid="activity-no-threads" className="text-muted-foreground px-2 py-2 text-xs">
          {t('sidebar.noThreads')}
        </p>
      )}
      {props.groups.map((group) => (
        <ProjectThreads
          key={group.id}
          id={group.id}
          name={group.name}
          color={group.color}
          total={group.total}
          onDelete={props.onDeleteProject}
        >
          {group.total === 0 && (
            <p
              data-testid={`sidebar-project-empty-${group.id}`}
              className="text-muted-foreground px-2 py-1 text-xs"
            >
              {t('sidebar.noOtherThreads')}
            </p>
          )}
          {props.renderRows(group.threads)}
          <ProjectMoreThreads
            id={group.id}
            projectName={group.name}
            limit={limit}
            shown={group.threads.length}
            total={group.total}
            partial={props.partial.has(group.id)}
            onShowMore={() => props.onShow(group.id, group.threads.length + PROJECT_THREADS_STEP)}
            onShowLess={() => props.onShow(group.id, 0)}
            onSearchAll={() => searchAllThreadsOf(group.id)}
          />
        </ProjectThreads>
      ))}
    </ThreadGroup>
  );
}

/**
 * One group of the thread list (Inbox, Projects, Recently done): a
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
          <h2 className="text-xs font-semibold tracking-wider uppercase">{title}</h2>
          <ChevronRight className={cn('icon-sm', isExpanded && 'rotate-90')} />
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
 * A project's accordion in Projects: its threads under its folder and name, so
 * the rows need not repeat it. The folder is open while the threads show. The
 * scratch threads are one more, under their icon and with no project menu.
 * A project is dragged by its header to another place (`useProjectReorder`).
 */
function ProjectThreads(props: {
  id: string;
  name: string;
  color?: string;
  /** Shown while collapsed. */
  total: number;
  onDelete: ThreadListProps['onDeleteProject'];
  children: ReactNode;
}) {
  const groupId = `project:${props.id}` as const;
  const isExpanded = useThreadGroupsStore((s) => !s.collapsed[groupId]);
  const setCollapsed = useThreadGroupsStore((s) => s.setCollapsed);
  const scratch = props.id === SCRATCH_GROUP_ID;
  const FolderIcon = isExpanded ? FolderOpen : Folder;
  const Icon = scratch ? NotebookPen : FolderIcon;
  const { groupRef, headerRef, isDragging, edge } = useProjectReorder(props.id, !scratch);
  return (
    <div ref={groupRef} className={cn('relative min-w-0', isDragging && 'opacity-50')}>
      {edge && (
        <div
          aria-hidden="true"
          data-testid={`sidebar-project-drop-${props.id}`}
          className={cn(
            'bg-primary pointer-events-none absolute inset-x-0 z-10 h-0.5 rounded-full',
            edge === 'top' ? '-top-0.5' : '-bottom-0.5',
          )}
        />
      )}
      <Collapsible
        open={isExpanded}
        onOpenChange={(open) => setCollapsed(groupId, !open)}
        className="min-w-0"
      >
        <div
          ref={headerRef}
          className="group/project text-muted-foreground hover:bg-accent/50 hover:text-foreground flex min-w-0 items-center rounded-md"
        >
          <CollapsibleTrigger asChild>
            <button
              type="button"
              data-testid={`sidebar-project-toggle-${props.id}`}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left select-none"
            >
              <span
                aria-hidden="true"
                className={cn(
                  'shrink-0',
                  props.color && 'text-[color:var(--project-color)]',
                  // Filled solid, the open folder looks like the closed one: its flap needs the outline.
                  props.color &&
                    (isExpanded && !scratch ? '[&>svg]:fill-current/25' : '[&>svg]:fill-current'),
                )}
                style={props.color ? { '--project-color': props.color } : undefined}
              >
                <Icon className="icon-sm" />
              </span>
              <h3 className="truncate text-xs font-semibold">{props.name}</h3>
              {!isExpanded && props.total > 0 && (
                <span className="text-xs tabular-nums">{props.total}</span>
              )}
            </button>
          </CollapsibleTrigger>
          {!scratch && <ProjectGroupMenu projectId={props.id} onDelete={props.onDelete} />}
        </div>
        <CollapsibleContent data-testid={`sidebar-project-list-${props.id}`}>
          <div className="space-y-0.5 pb-1.5 pl-3">{props.children}</div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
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
        hoverCard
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
