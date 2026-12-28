import type { Thread, ThreadStatus } from '@funny/shared';
import { includesSearchText } from '@funny/shared/lib/text-search';
import type { TFunction } from 'i18next';
import { Plus, AlertCircle, GitFork, ChevronUp } from 'lucide-react';
import { useEffect, useState, useCallback, useMemo, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ListRowMenu } from '@/components/ListRowMenu';
import { TabSearchRow, tabCountLabel } from '@/components/review-pane/TabToolbar';
import { TabToolbar, TabToolbarRefresh } from '@/components/review-pane/TabToolbar';
import { ThreadBranchState } from '@/components/sidebar/ThreadItemRows';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useGitStatusForThread } from '@/data/git-status/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { api } from '@/lib/api';
import { listRowClassName } from '@/lib/list-row-styles';
import { useThreadsForProject } from '@/lib/thread-selectors';
import { threadListTime, timeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';
import { withCleanup } from '@/lib/while-pending';
import { useProjectStore } from '@/stores/project-store';

import { BranchPicker } from './SearchablePicker';
import {
  WorktreeBranchLabel,
  WorktreeMenuItems,
  MainCheckoutGlyph,
  worktreeLabel,
  type WorktreeInfo,
} from './worktree-settings/WorktreeRowParts';
import { WorktreeThreadWidget } from './worktree-settings/WorktreeThreadWidget';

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

/** What there is to say about a worktree's branch besides its commits: its pull request, changes and Actions runs. */
function WorktreeBranchState({ thread }: { thread: Thread }) {
  // The threads of a worktree share its checkout: any of them reads its state.
  const gitStatus = useGitStatusForThread(thread);
  return <ThreadBranchState thread={thread} gitStatus={gitStatus} />;
}

/** The row's date: when its latest thread ended, or when a worktree with no thread was created. */
function worktreeTime(
  worktree: WorktreeInfo,
  threads: Thread[],
  t: TFunction,
  now: number,
): string | undefined {
  if (threads.length === 0) {
    return worktree.createdAtMs ? timeAgo(worktree.createdAtMs, t, now) : undefined;
  }
  const latest = threads.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
  return threadListTime(latest, t, now);
}

function WorktreeCard({
  worktree,
  threads,
  onRemove,
  removing,
  active,
  readOnly,
  query,
}: {
  worktree: WorktreeInfo;
  threads: Thread[];
  /** The list's filter: the matching part of the branch is marked. */
  query: string;
  onRemove: () => void;
  removing: boolean;
  active: boolean;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const rowKey = worktreeLabel(worktree);
  const time = worktreeTime(worktree, threads, t, now);
  return (
    <div
      // oxlint-disable-next-line shadcn/require-static-classes -- listRowClassName is a static constant from list-row-styles
      className={cn(listRowClassName, active && 'bg-sidebar-selected hover:bg-sidebar-selected')}
      aria-current={active || undefined}
      data-active={active || undefined}
      data-testid={`worktree-row-${rowKey}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {worktree.isMain && <MainCheckoutGlyph />}
        <WorktreeBranchLabel worktree={worktree} query={query} />
        <WorktreeThreadWidget threads={threads} rowKey={rowKey} />
        {threads.length > 0 && <WorktreeBranchState thread={threads[0]} />}
      </div>
      {readOnly ? (
        time && (
          <span
            className="text-muted-foreground shrink-0 text-xs tabular-nums"
            data-testid={`worktree-time-${rowKey}`}
          >
            {time}
          </span>
        )
      ) : (
        <ListRowMenu testId={`worktree-menu-${rowKey}`} time={time} busy={removing}>
          <WorktreeMenuItems worktree={worktree} removing={removing} onRemove={onRemove} />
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
          id="worktree-branch-name"
          type="text"
          value={branchName}
          onChange={(e) => onBranchNameChange(e.target.value)}
          placeholder="feature/my-new-branch"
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
          triggerClassName="flex h-8 w-full items-center gap-2 rounded-md border border-input bg-background px-3 text-sm transition-colors hover:bg-accent/50"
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
  visible = true,
}: {
  projectId?: string;
  activePath?: string;
  readOnly?: boolean;
  /** The tab is shown: the worktrees load the first time it is (openspec `unified-tool-workbench`). */
  visible?: boolean;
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

  // Load once per project, and only once the tab is visible: an open tab behind
  // another one asks the runner for nothing.
  const loadedProjectId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!visible || loadedProjectId.current === activeProjectId) return;
    loadedProjectId.current = activeProjectId;
    void fetchWorktrees();
    void loadBranches();
  }, [activeProjectId, fetchWorktrees, loadBranches, visible]);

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

  const createLabel = showCreate
    ? t('worktreeSettings.cancel')
    : t('worktreeSettings.createWorktree');

  return (
    <div className="flex h-full min-h-0 w-full flex-col text-xs">
      {/* Worktree list */}
      <div className="flex min-h-0 flex-1 flex-col">
        <TabToolbar data-testid="worktree-settings-toolbar">
          <TabToolbarRefresh
            loading={loading}
            onRefresh={handleRefresh}
            data-testid="worktree-settings-refresh"
          />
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
        </TabToolbar>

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
