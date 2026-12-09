import type { Project, Thread, ThreadStatus } from '@funny/shared';
import { includesSearchText } from '@funny/shared/lib/text-search';
import {
  Trash2,
  Plus,
  AlertCircle,
  GitBranch,
  GitFork,
  House,
  ExternalLink,
  ChevronUp,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useState, useCallback, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ListRowMenu } from '@/components/ListRowMenu';
import { openThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { TabSearchRow, tabCountLabel } from '@/components/review-pane/TabToolbar';
import { ThreadItem } from '@/components/sidebar/ThreadItem';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { HighlightText } from '@/components/ui/highlight-text';
import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger, WithTooltip } from '@/components/ui/tooltip';
import { useGitStatusForThread } from '@/data/git-status/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useGridThreadDrag } from '@/hooks/use-grid-thread-drag';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { api } from '@/lib/api';
import { listRowClassName } from '@/lib/list-row-styles';
import { useThreadsForProject } from '@/lib/thread-selectors';
import { threadListTime, timeAgo } from '@/lib/thread-utils';
import { toastError } from '@/lib/toast-error';
import { cn } from '@/lib/utils';
import { withCleanup } from '@/lib/while-pending';
import { goToThread } from '@/navigation/go-to-thread';
import { buildThreadPath } from '@/navigation/thread-paths';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';

import { BranchPicker } from './SearchablePicker';

interface WorktreeInfo {
  path: string;
  /** Absent for a worktree with a detached HEAD. */
  branch?: string;
  commit: string;
  isMain: boolean;
  /** When a linked worktree was created; absent for the main checkout. */
  createdAtMs?: number;
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Threads working in each worktree, keyed by worktree path. A thread matches
 * by its recorded worktree path; a linked (non-main) worktree also claims a
 * worktree-mode thread on its branch whose path was not recorded.
 */
export function groupThreadsByWorktree(
  worktrees: WorktreeInfo[],
  threads: Thread[],
): Map<string, Thread[]> {
  const byPath = new Map<string, Thread[]>();
  const pathKeys = new Map(worktrees.map((wt) => [normalizePath(wt.path), wt.path]));
  const linkedByBranch = new Map(
    worktrees.flatMap((wt): [string, string][] =>
      !wt.isMain && wt.branch ? [[wt.branch, wt.path]] : [],
    ),
  );
  for (const thread of threads) {
    if (thread.archived) continue;
    const key = thread.worktreePath
      ? pathKeys.get(normalizePath(thread.worktreePath))
      : thread.mode === 'worktree' && thread.branch
        ? linkedByBranch.get(thread.branch)
        : undefined;
    if (!key) continue;
    const list = byPath.get(key);
    if (list) list.push(thread);
    else byPath.set(key, [thread]);
  }
  return byPath;
}

/** A thread whose agent is working, or about to. */
const BUSY_STATUSES: ReadonlySet<ThreadStatus> = new Set([
  'setting_up',
  'pending',
  'running',
  'waiting',
]);

/** When a worktree's threads were last active (ISO), or '' when it has none. */
function lastActivity(threads: Thread[]): string {
  return threads.reduce((latest, thread) => {
    return thread.updatedAt > latest ? thread.updatedAt : latest;
  }, '');
}

/**
 * The order the list shows worktrees in: the main checkout, then those whose
 * agent is working, then the rest with threads by latest activity, then the
 * ones no thread works in, newest first (by creation). Stable within each rank.
 */
function orderWorktrees(
  worktrees: WorktreeInfo[],
  threadsByWorktree: Map<string, Thread[]>,
): WorktreeInfo[] {
  const rank = (wt: WorktreeInfo) => {
    if (wt.isMain) return 0;
    const threads = threadsByWorktree.get(wt.path) ?? [];
    if (threads.some((thread) => BUSY_STATUSES.has(thread.status))) return 1;
    return threads.length > 0 ? 2 : 3;
  };
  return worktrees
    .map((wt, index) => ({
      wt,
      index,
      rank: rank(wt),
      at: lastActivity(threadsByWorktree.get(wt.path) ?? []),
      created: wt.createdAtMs ?? 0,
    }))
    .sort(
      (a, b) =>
        a.rank - b.rank || b.at.localeCompare(a.at) || b.created - a.created || a.index - b.index,
    )
    .map(({ wt }) => wt);
}

/**
 * Whether a worktree matches the list's filter: its branch, its commit, its
 * path on disk, or the title or branch of a thread working in it.
 */
function worktreeMatchesSearch(
  worktree: WorktreeInfo,
  threads: readonly Thread[],
  query: string,
  caseSensitive = false,
): boolean {
  const needle = query.trim();
  if (!needle) return true;
  const fields = [
    worktree.branch,
    worktree.commit,
    worktree.path,
    ...threads.flatMap((thread) => [thread.title, thread.branch]),
  ];
  return fields.some((field) => !!field && includesSearchText(field, needle, caseSensitive));
}

/** What a thread row shows of its project: its path, and its name and color in the powerline. */
type WorktreeProject = Pick<Project, 'path' | 'name' | 'color'>;

/** A worktree's own actions: open its directory and, for a linked one, delete it. */
function WorktreeMenuItems({
  worktree,
  removing,
  onRemove,
}: {
  worktree: WorktreeInfo;
  removing: boolean;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const rowKey = worktreeLabel(worktree);
  return (
    <>
      <DropdownMenuItem
        onClick={async (e) => {
          e.stopPropagation();
          const result = await api.openDirectory({ path: worktree.path });
          if (result.isErr()) toastError(result.error);
        }}
        data-testid={`worktree-open-directory-${rowKey}`}
      >
        <ExternalLink />
        {t('sidebar.openDirectory')}
      </DropdownMenuItem>
      {!worktree.isMain && (
        <DropdownMenuItem
          variant="destructive"
          disabled={removing}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          data-testid={`worktree-delete-${rowKey}`}
        >
          <Trash2 />
          {t('dialog.deleteWorktree')}
        </DropdownMenuItem>
      )}
    </>
  );
}

/**
 * One thread working in a worktree, drawn as the left sidebar draws it
 * (`ThreadItem`: status, title, PR and git-state chips, branch powerline,
 * snippet, and the time that swaps with its ⋮ on hover), so the two lists read
 * the same. The thread's ⋮ also holds the worktree's actions (`menuItems`), and
 * the row drags into a grid column like a sidebar row.
 */
function WorktreeThreadItem({
  thread,
  project,
  query,
  menuItems,
}: {
  thread: Thread;
  project: WorktreeProject;
  query: string;
  /** The worktree's actions; absent when the list is read-only (no menu then). */
  menuItems?: ReactNode;
}) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const navigate = useStableNavigate();
  const gitStatus = useGitStatusForThread(thread);
  const isSelected = useThreadStore((s) => s.selectedThreadId === thread.id);
  const { dragRef, isDragging } = useGridThreadDrag(thread.id, thread.projectId);
  const onSelect = useCallback(() => {
    // In the grid view the thread opens in the grid, as from the sidebar.
    if (openThreadInGrid(thread.id)) return;
    goToThread(navigate, thread);
  }, [navigate, thread]);
  return (
    <div ref={dragRef} className={cn(isDragging && 'opacity-50')}>
      <ThreadItem
        thread={thread}
        projectPath={project.path}
        isSelected={isSelected}
        onSelect={onSelect}
        subtitle={project.name}
        projectColor={project.color}
        timeValue={threadListTime(thread, t, now)}
        gitStatus={gitStatus}
        href={buildThreadPath(thread)}
        search={query.trim() || undefined}
        hideActions={!menuItems}
        extraMenuItems={menuItems}
      />
    </div>
  );
}

/**
 * The glyph a row without a thread shows in the column where a thread row
 * shows its status, so every row's text starts at the same place: a house for
 * the repository's original checkout, a branch for a worktree no thread works
 * in (one made outside funny, or whose thread was deleted).
 */
function WorktreeRowGlyph({ isMain }: { isMain: boolean }) {
  const { t } = useTranslation();
  const GlyphIcon = isMain ? House : GitBranch;
  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center">
      <GlyphIcon
        className="icon-xs text-muted-foreground"
        role="img"
        aria-label={isMain ? t('worktreeSettings.main') : t('worktreeSettings.noThread')}
        data-testid={isMain ? 'worktree-main-icon' : 'worktree-no-thread-icon'}
      />
    </span>
  );
}

/** What names a worktree: its branch, or its short commit when HEAD is detached. */
function worktreeLabel(worktree: WorktreeInfo): string;
function worktreeLabel(worktree: WorktreeInfo | null): string | undefined;
function worktreeLabel(worktree: WorktreeInfo | null): string | undefined {
  if (!worktree) return undefined;
  return worktree.branch ?? worktree.commit.slice(0, 7);
}

/** A worktree label's tooltip: its branch (or commit) and where it is on disk. */
function WorktreeLabelTip({ name, path }: { name: string; path: string }) {
  return (
    <span className="flex flex-col">
      <span>{name}</span>
      <span className="text-muted-foreground">{path}</span>
    </span>
  );
}

/**
 * The name of a worktree no thread works in: its branch, or "detached at
 * <commit>" when it has none. A worktree with threads is named by their rows.
 */
function WorktreeBranchLabel({ worktree, query }: { worktree: WorktreeInfo; query: string }) {
  const { t } = useTranslation();
  const className = 'text-foreground min-w-0 truncate font-mono text-xs leading-5';
  if (worktree.branch) {
    return (
      <WithTooltip
        variant="mono"
        label={<WorktreeLabelTip name={worktree.branch} path={worktree.path} />}
      >
        <span className={className} data-testid={`worktree-branch-${worktree.branch}`}>
          <HighlightText text={worktree.branch} query={query} />
        </span>
      </WithTooltip>
    );
  }
  const shortCommit = worktreeLabel(worktree);
  return (
    <WithTooltip
      variant="mono"
      label={<WorktreeLabelTip name={worktree.commit} path={worktree.path} />}
    >
      <span className={className} data-testid={`worktree-detached-${shortCommit}`}>
        <HighlightText
          text={t('worktreeSettings.detached', { commit: shortCommit })}
          query={query}
        />
      </span>
    </WithTooltip>
  );
}

/**
 * What names a worktree's row: the rows of the threads working in it, or its
 * glyph and branch when no thread does.
 */
function WorktreeRowName({
  worktree,
  threads,
  project,
  query,
  menuItems,
}: {
  worktree: WorktreeInfo;
  threads: Thread[];
  project: WorktreeProject;
  query: string;
  menuItems?: ReactNode;
}) {
  const { t } = useTranslation();
  return threads.length > 0 ? (
    // The thread is what a worktree is for: its sidebar row, branch included, names it.
    <div className="flex min-w-0 flex-1 flex-col" data-testid="worktree-threads">
      {threads.map((thread) => (
        <WorktreeThreadItem
          key={thread.id}
          thread={thread}
          project={project}
          query={query}
          menuItems={menuItems}
        />
      ))}
    </div>
  ) : (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <WorktreeRowGlyph isMain={worktree.isMain} />
      <WorktreeBranchLabel worktree={worktree} query={query} />
      {!worktree.isMain && (
        <span className="text-muted-foreground text-2xs shrink-0">
          {t('worktreeSettings.noThread')}
        </span>
      )}
    </div>
  );
}

function WorktreeCard({
  worktree,
  threads,
  project,
  onRemove,
  removing,
  active,
  readOnly,
  query,
}: {
  worktree: WorktreeInfo;
  threads: Thread[];
  /** The list's filter: the matching part of the branch and thread rows is marked. */
  query: string;
  project: WorktreeProject;
  onRemove: () => void;
  removing: boolean;
  active: boolean;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const rowKey = worktreeLabel(worktree);
  const hasThreads = threads.length > 0;
  // A thread row carries its own date; a worktree with no thread shows when it was created.
  const createdAgo =
    !hasThreads && worktree.createdAtMs ? timeAgo(worktree.createdAtMs, t, now) : undefined;
  const menuItems = readOnly ? undefined : (
    <WorktreeMenuItems worktree={worktree} removing={removing} onRemove={onRemove} />
  );
  return (
    <div
      // oxlint-disable-next-line shadcn/require-static-classes -- listRowClassName is a static constant from list-row-styles
      className={cn(
        listRowClassName,
        // Thread rows bring the sidebar's own padding; a worktree with no thread is one line.
        hasThreads && 'px-1 py-0.5',
        active && 'bg-sidebar-selected hover:bg-sidebar-selected',
      )}
      aria-current={active || undefined}
      data-active={active || undefined}
      data-testid={`worktree-row-${rowKey}`}
    >
      {/* A thread row carries the worktree's actions in its own ⋮, which swaps with its time. */}
      <WorktreeRowName
        worktree={worktree}
        threads={threads}
        project={project}
        query={query}
        menuItems={menuItems}
      />
      {readOnly && createdAgo && (
        <span
          className="text-muted-foreground shrink-0 text-xs tabular-nums"
          data-testid={`worktree-created-${rowKey}`}
        >
          {createdAgo}
        </span>
      )}
      {menuItems && !hasThreads && (
        <ListRowMenu testId={`worktree-menu-${rowKey}`} time={createdAgo} busy={removing}>
          {menuItems}
        </ListRowMenu>
      )}
    </div>
  );
}

function WorktreeCreateForm({
  branches,
  branchName,
  baseBranch,
  creating,
  onBranchNameChange,
  onBaseBranchChange,
  onCreate,
}: {
  branches: string[];
  branchName: string;
  baseBranch: string;
  creating: boolean;
  onBranchNameChange: (value: string) => void;
  onBaseBranchChange: (value: string) => void;
  onCreate: () => void;
}) {
  const { t } = useTranslation();
  return branches.length === 0 ? (
    <div className="bg-status-pending/10 text-status-pending/80 mb-3 flex items-center gap-2 rounded-md px-3 py-2 text-xs">
      <AlertCircle className="icon-sm shrink-0" />
      <span>No branches found. Make sure the project has at least one commit.</span>
    </div>
  ) : (
    <div className="border-sidebar-border bg-sidebar-accent/30 space-y-3 border-b p-3">
      <div>
        <label htmlFor="worktree-branch-name" className="text-muted-foreground mb-1 block text-xs">
          {t('worktreeSettings.branchName')}
        </label>
        <Input
          mono
          size="xs"
          id="worktree-branch-name"
          type="text"
          value={branchName}
          onChange={(e) => onBranchNameChange(e.target.value)}
          placeholder="feature/my-new-branch"
          className="h-8"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') onCreate();
          }}
        />
      </div>

      <fieldset>
        <legend className="text-muted-foreground mb-1 block text-xs">
          {t('worktreeSettings.baseBranch')}
        </legend>
        <BranchPicker
          branches={branches}
          selected={baseBranch}
          onChange={onBaseBranchChange}
          triggerClassName="flex h-8 w-full items-center gap-2 rounded-md border border-input bg-background px-3 text-xs transition-colors hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring/50"
          side="bottom"
          align="start"
          showCopy={false}
          placeholder="main (default)"
        />
      </fieldset>

      <Button
        size="sm"
        onClick={onCreate}
        disabled={!branchName.trim() || creating}
        className="w-full"
      >
        {creating ? <Spinner size="xs" className="mr-1" /> : <Plus className="icon-xs mr-1" />}
        {creating ? t('worktreeSettings.creating') : t('worktreeSettings.createWorktree')}
      </Button>
    </div>
  );
}

/** A failed create, shown under the create form. */
function CreateError({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      className="text-destructive flex items-center gap-2 px-3 pb-2 text-xs"
      data-testid="worktree-settings-create-error"
    >
      <AlertCircle className="icon-sm shrink-0" />
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        className="shrink-0 underline"
        data-testid="worktree-settings-create-error-dismiss"
      >
        {t('worktreeSettings.dismiss')}
      </button>
    </div>
  );
}

/**
 * What the list shows while it has no worktrees: loading, a failed load in
 * place of the list, or that there are none. A refresh keeps a loaded list on
 * screen; the button's icon shows it is loading.
 */
function EmptyWorktreeList({ loading, loadError }: { loading: boolean; loadError: string | null }) {
  const { t } = useTranslation();
  if (loading) {
    return (
      <LoadingState
        testId="worktree-settings-loading"
        label={t('worktreeSettings.loadingWorktrees')}
      />
    );
  }
  if (loadError) {
    return (
      <EmptyState
        icon={GitFork}
        title={t('worktreeSettings.loadFailed', 'Could not load worktrees')}
        description={loadError}
        className="flex-1"
        testId="worktree-settings-load-error"
      />
    );
  }
  return (
    <EmptyState
      icon={GitFork}
      title={t('worktreeSettings.noWorktrees')}
      className="flex-1"
      testId="worktree-settings-empty"
    />
  );
}

type WorktreeSearch = ReturnType<typeof useWorktreeSearch>;

/** The list's filter: its query and the worktrees it keeps, in list order. */
function useWorktreeSearch(
  orderedWorktrees: WorktreeInfo[],
  threadsByWorktree: Map<string, Thread[]>,
) {
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const shown = useMemo(
    () =>
      orderedWorktrees.filter((wt) =>
        worktreeMatchesSearch(wt, threadsByWorktree.get(wt.path) ?? [], query, caseSensitive),
      ),
    [orderedWorktrees, threadsByWorktree, query, caseSensitive],
  );
  return { query, setQuery, caseSensitive, setCaseSensitive, shown };
}

/** The line under the toolbar that filters the worktrees, like the lanes dock's search. */
function WorktreeSearchBar({ search, total }: { search: WorktreeSearch; total: number }) {
  const { t } = useTranslation();
  const { query, setQuery, caseSensitive, setCaseSensitive, shown } = search;
  if (total === 0) return null;
  return (
    <TabSearchRow
      query={query}
      onQueryChange={setQuery}
      caseSensitive={caseSensitive}
      onCaseSensitiveChange={setCaseSensitive}
      placeholder={t('worktreeSettings.search', 'Filter worktrees…')}
      totalMatches={shown.length}
      resultLabel={tabCountLabel(shown.length, total, (count) =>
        t('review.toolbarCount.worktrees', { count }),
      )}
      onClose={query ? () => setQuery('') : undefined}
      testIdPrefix="worktree-settings-search"
    />
  );
}

/**
 * The list under the search: what `EmptyWorktreeList` says while there are no
 * worktrees, that none matches the search, or the rows.
 */
function WorktreeListBody({
  total,
  shown,
  loading,
  loadError,
  children,
}: {
  total: number;
  shown: number;
  loading: boolean;
  loadError: string | null;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (total === 0) return <EmptyWorktreeList loading={loading} loadError={loadError} />;
  if (shown === 0) {
    return (
      <EmptyState
        icon={GitFork}
        title={t('worktreeSettings.noMatch', 'No worktree matches the search')}
        className="flex-1"
        testId="worktree-settings-no-match"
      />
    );
  }
  return <div className="divide-sidebar-border flex flex-col divide-y">{children}</div>;
}

export function WorktreeSettings({
  projectId,
  activePath,
  readOnly = false,
}: {
  projectId?: string;
  activePath?: string;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const projects = useProjects();
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  /** The worktree list could not be read (e.g. the runner is offline). */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Creating a worktree failed; shown under the create form. */
  const [error, setError] = useState<string | null>(null);
  const [removingPath, setRemovingPath] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<WorktreeInfo | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [creating, setCreating] = useState(false);

  const targetProjectId = projectId ?? selectedProjectId;
  const project = targetProjectId
    ? projects.find((p) => p.id === targetProjectId)
    : projectId === undefined
      ? projects[0]
      : undefined;
  const projectThreads = useThreadsForProject(project?.id ?? '');
  const threadsByWorktree = useMemo(
    () => groupThreadsByWorktree(worktrees, projectThreads),
    [worktrees, projectThreads],
  );
  const orderedWorktrees = useMemo(
    () => orderWorktrees(worktrees, threadsByWorktree),
    [worktrees, threadsByWorktree],
  );
  const search = useWorktreeSearch(orderedWorktrees, threadsByWorktree);
  const shownWorktrees = search.shown;

  // The project object is derived on every render; its id is what the loaders follow.
  const activeProjectId = project?.id;
  /** Reads the worktrees and lowers `loading`; whoever calls it raised the flag. */
  const fetchWorktrees = useCallback(async () => {
    if (activeProjectId === undefined) return;
    await withCleanup(
      async () => {
        const result = await api.listWorktrees(activeProjectId);
        if (result.isOk()) setWorktrees(result.value);
        else setLoadError(result.error.message);
      },
      () => setLoading(false),
    );
  }, [activeProjectId]);

  const loadWorktrees = useCallback(async () => {
    if (activeProjectId === undefined) return;
    setLoadError(null);
    setLoading(true);
    await fetchWorktrees();
  }, [activeProjectId, fetchWorktrees]);

  // Clear the last error and show the loader each time the project changes; the effect below loads it.
  const [loadingForProjectId, setLoadingForProjectId] = useState<string | undefined>(undefined);
  if (loadingForProjectId !== activeProjectId) {
    setLoadingForProjectId(activeProjectId);
    if (activeProjectId !== undefined) {
      setLoadError(null);
      setLoading(true);
    }
  }

  const loadBranches = useCallback(async () => {
    if (activeProjectId === undefined) return;
    await api.listBranches(activeProjectId).then((result) => {
      if (result.isOk()) {
        const data = result.value;
        setBranches(data.branches);
        if (data.branches.length > 0) {
          setBaseBranch((prev) => prev || data.defaultBranch || data.branches[0]);
        }
      } else {
        // Only the create form uses the branches; the list's own load error
        // already says when the runner cannot be reached.
        console.error('Failed to load branches:', result.error);
      }
    });
  }, [activeProjectId]);

  useEffect(() => {
    void fetchWorktrees();
    void loadBranches();
  }, [fetchWorktrees, loadBranches]);

  /** Re-read worktrees and branches, e.g. after one was added or removed outside funny. */
  const handleRefresh = () => {
    void loadWorktrees();
    void loadBranches();
  };

  const handleCreate = async () => {
    const effectiveBase = baseBranch || branches[0];
    if (readOnly || !branchName.trim() || !project) return;
    if (!effectiveBase) {
      setError('No base branch available. Make sure the project has at least one commit.');
      return;
    }
    setCreating(true);
    setError(null);
    const result = await api.createWorktree({
      projectId: project.id,
      branchName: branchName.trim(),
      baseBranch: effectiveBase,
    });
    if (result.isErr()) {
      setError(result.error.message);
    } else {
      await loadWorktrees();
      setBranchName('');
      setShowCreate(false);
    }
    setCreating(false);
  };

  const handleRemoveConfirmed = async () => {
    if (readOnly || !project || !confirmRemove) return;
    const { path: worktreePath, branch } = confirmRemove;
    setConfirmRemove(null);
    setRemovingPath(worktreePath);
    const result = await api.removeWorktree(project.id, worktreePath);
    if (result.isOk()) {
      await loadWorktrees();
      toast.success(t('toast.worktreeDeleted', { branch }));
    } else {
      toast.error(t('toast.worktreeDeleteFailed', { message: result.error.message }));
    }
    setRemovingPath(null);
  };

  if (!project) {
    return <EmptyState icon={GitFork} title={t('worktreeSettings.noProject')} />;
  }

  const refreshButton = (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          onClick={handleRefresh}
          disabled={loading}
          aria-label={t('worktreeSettings.refresh')}
          className="shrink-0"
          data-testid="worktree-settings-refresh"
        >
          <Spinner icon={RefreshCw} size="base" spinning={loading} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{t('worktreeSettings.refresh')}</TooltipContent>
    </Tooltip>
  );

  const createLabel = showCreate
    ? t('worktreeSettings.cancel')
    : t('worktreeSettings.createWorktree');

  return (
    <div className="flex h-full min-h-0 w-full flex-col text-xs">
      {/* Worktree list */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="border-sidebar-border flex shrink-0 items-center gap-1 border-b px-2 py-1">
          {refreshButton}
          {!readOnly && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="muted"
                  size="icon-sm"
                  onClick={() => setShowCreate(!showCreate)}
                  aria-label={createLabel}
                  aria-expanded={showCreate}
                  className="shrink-0"
                  data-testid="worktree-settings-create"
                >
                  {showCreate ? (
                    <ChevronUp className="icon-base" />
                  ) : (
                    <Plus className="icon-base" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{createLabel}</TooltipContent>
            </Tooltip>
          )}
        </div>

        <WorktreeSearchBar search={search} total={worktrees.length} />

        <ScrollArea className="min-h-0 flex-1" viewportProps={{ className: '[&>div]:h-full' }}>
          <div className="flex min-h-full flex-col">
            {/* Create form */}
            {!readOnly && showCreate && (
              <WorktreeCreateForm
                branches={branches}
                branchName={branchName}
                baseBranch={baseBranch}
                creating={creating}
                onBranchNameChange={setBranchName}
                onBaseBranchChange={setBaseBranch}
                onCreate={handleCreate}
              />
            )}
            {!readOnly && showCreate && error && (
              <CreateError message={error} onDismiss={() => setError(null)} />
            )}

            <WorktreeListBody
              total={worktrees.length}
              shown={shownWorktrees.length}
              loading={loading}
              loadError={loadError}
            >
              {shownWorktrees.map((wt) => (
                <WorktreeCard
                  key={wt.path}
                  worktree={wt}
                  threads={threadsByWorktree.get(wt.path) ?? []}
                  project={project}
                  active={!!activePath && wt.path === activePath}
                  readOnly={readOnly}
                  onRemove={() => setConfirmRemove(wt)}
                  removing={removingPath === wt.path}
                  query={search.query}
                />
              ))}
            </WorktreeListBody>
          </div>
        </ScrollArea>
      </div>

      {/* Confirm remove dialog */}
      <ConfirmDialog
        open={!!confirmRemove}
        onOpenChange={(open) => {
          if (!open) setConfirmRemove(null);
        }}
        title={t('dialog.deleteWorktree')}
        description={t('dialog.deleteWorktreeDesc', {
          branch: worktreeLabel(confirmRemove),
        })}
        cancelLabel={t('common.cancel')}
        confirmLabel={t('common.delete')}
        onCancel={() => setConfirmRemove(null)}
        onConfirm={handleRemoveConfirmed}
      />
    </div>
  );
}
