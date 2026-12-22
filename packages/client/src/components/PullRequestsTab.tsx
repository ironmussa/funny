import type { GitHubPR, PRFilterOptions } from '@funny/shared';
import { MAX_PRS_PER_BULK } from '@funny/shared/contracts/github-prs';
import { GitPullRequest, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import { GitHubProjectGate } from '@/components/GitHubProjectGate';
import { LoadMoreSentinel } from '@/components/LoadMoreSentinel';
import { PRCompactIdentity } from '@/components/pull-requests/PRCompactIdentity';
import {
  PRFilterBar,
  EMPTY_PR_FILTERS,
  hasActivePRFilters,
  type PRFilterState,
} from '@/components/pull-requests/PRFilterBar';
import { PRRowMenu } from '@/components/pull-requests/PRRowMenu';
import { PRsSelectionBar } from '@/components/pull-requests/PRsSelectionBar';
import { PRStatusLine } from '@/components/pull-requests/PRStatusLine';
import {
  TabSearchRow,
  TabToolbar,
  TabToolbarExternalLink,
  TabToolbarRefresh,
  tabCountLabel,
} from '@/components/review-pane/TabToolbar';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { TriCheckbox } from '@/components/ui/tri-checkbox';
import { applyPRMetadata } from '@/data/git-status/actions';
import { useProjectCurrentBranch } from '@/data/projects/hooks';
import { usePRDetail, usePRPolling } from '@/data/pull-requests/hooks';
import { fetchPRDetail } from '@/data/pull-requests/queries';
import { useGitHubProjectId } from '@/hooks/use-github-project-id';
import { usePagedGitHubList, type FetchGitHubListPage } from '@/hooks/use-paged-github-list';
import { useResettableState } from '@/hooks/use-resettable-state';
import { useStartThreadOnBranch } from '@/hooks/use-start-thread-on-branch';
import { api } from '@/lib/api';
import { selectAllState, toggleCapped } from '@/lib/capped-selection';
import { createClientLogger } from '@/lib/client-logger';
import { listRowClassName } from '@/lib/list-row-styles';
import { fieldsMatchText } from '@/lib/list-text-match';
import { shortTimeAgo } from '@/lib/thread-utils';
import { cn, resolveThreadBranch } from '@/lib/utils';
import {
  useThreadId,
  useThreadBranch,
  useThreadProjectId,
  useThreadWorktreePath,
} from '@/stores/thread-context';

import { PRDetailDialog } from './PRDetailDialog';

const log = createClientLogger('pull-requests-tab');

// ── Helpers ──

type PRState = 'open' | 'closed' | 'all';

// ── Component ──

interface PullRequestsTabProps {
  visible?: boolean;
}

/** A list row's PR merged with its detail, fetched when shown and polled while its CI runs. */
function useRowPRDetail(projectId: string, pr: GitHubPR, visible: boolean | undefined) {
  const { detail } = usePRDetail(projectId, pr.number);
  useEffect(() => {
    if (!visible) return;
    void fetchPRDetail(projectId, pr.number);
  }, [projectId, pr.number, visible]);
  // While its CI still runs, keep the row's counts moving.
  usePRPolling(projectId, pr.number, !!visible && (detail?.checks_pending ?? 0) > 0);
  // The row says its review and merge state in its status line, not as chips.
  const compactPr = detail
    ? {
        ...pr,
        ...detail,
        review_decision: null,
        mergeable_state: undefined,
        head: { ...pr.head, ...detail.head },
        base: { ...pr.base, ...detail.base },
      }
    : pr;
  return { detail, compactPr };
}

function PullRequestRow({
  pr,
  projectId,
  visible,
  onOpen,
  onCreateThread,
  selected,
  onToggle,
}: {
  pr: GitHubPR;
  projectId: string;
  visible?: boolean;
  onOpen: (pr: GitHubPR) => void;
  onCreateThread: (branch: string) => void;
  selected: boolean;
  onToggle: (prNumber: number) => void;
}) {
  const { t } = useTranslation();
  const { detail, compactPr } = useRowPRDetail(projectId, pr, visible);

  return (
    <div
      // Multi-line row: the menu stays by the title line.
      // oxlint-disable-next-line shadcn/require-static-classes -- listRowClassName is a static constant from list-row-styles
      className={cn(listRowClassName, 'items-start py-2.5')}
      data-testid={`pr-item-${pr.number}`}
    >
      {/* Same slot as the select-all line's checkbox, so they line up. */}
      <span className="icon-sm mt-[3px] grid shrink-0 place-items-center">
        <TriCheckbox
          state={selected ? 'checked' : 'unchecked'}
          onToggle={() => onToggle(pr.number)}
          aria-label={t('review.pullRequests.bulk.selectPR', 'Select #{{number}}', {
            number: pr.number,
          })}
          data-testid={`pr-select-${pr.number}`}
        />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <PRCompactIdentity
          pr={compactPr}
          projectId={projectId}
          onTitleClick={() => onOpen(pr)}
          showMergeLine={false}
          showUpdated={false}
          showStats={false}
          numberTestId={`pr-number-link-${pr.number}`}
          titleTestId={`pr-item-open-${pr.number}`}
          metaTestId={`pr-meta-${pr.number}`}
        />
        <PRStatusLine pr={pr} detail={detail} data-testid={`pr-status-${pr.number}`} />
      </div>
      <PRRowMenu
        prNumber={pr.number}
        url={pr.html_url}
        branch={pr.head.ref}
        time={pr.updated_at ? shortTimeAgo(pr.updated_at) : undefined}
        onCreateThread={onCreateThread}
      />
    </div>
  );
}

function PullRequestsToolbar({
  projectId,
  selection,
  onBulkDone,
  filters,
  onFiltersChange,
  filterOptions,
  filterOptionsLoading,
  state,
  onStateChange,
  loading,
  onRefresh,
}: {
  projectId: string;
  /** While pull requests are selected, their actions take the filters' place. */
  selection: PRSelection;
  /** A bulk action was answered: clear the selection and read the list again. */
  onBulkDone: () => void;
  filters: PRFilterState;
  onFiltersChange: (filters: PRFilterState) => void;
  filterOptions: PRFilterOptions | null;
  filterOptionsLoading: boolean;
  state: PRState;
  onStateChange: (state: PRState) => void;
  loading: boolean;
  onRefresh: () => void;
}) {
  return (
    <TabToolbar data-testid="prs-toolbar">
      <TabToolbarRefresh loading={loading} onRefresh={onRefresh} data-testid="prs-refresh" />
      {selection.selected.length > 0 ? (
        <PRsSelectionBar
          projectId={projectId}
          selected={selection.selected}
          options={filterOptions}
          onDone={onBulkDone}
          onClear={selection.clear}
        />
      ) : (
        <PRFilterBar
          value={filters}
          onChange={onFiltersChange}
          options={filterOptions}
          optionsLoading={filterOptionsLoading}
          state={state}
          onStateChange={onStateChange}
          showState
          showBorder={false}
          className="min-w-0"
        />
      )}
    </TabToolbar>
  );
}

function PullRequestsContent({
  loading,
  prCount,
  error,
  searchMode,
  state,
  onRefresh,
  currentBranchPRs,
  otherPRs,
  currentBranch,
  renderPRRow,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  loading: boolean;
  prCount: number;
  error: string | null;
  searchMode: boolean;
  state: PRState;
  onRefresh: () => void;
  currentBranchPRs: GitHubPR[];
  otherPRs: GitHubPR[];
  currentBranch?: string;
  renderPRRow: (pr: GitHubPR) => ReactNode;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  const { t } = useTranslation();

  if (loading && prCount === 0) {
    return (
      <LoadingState
        testId="prs-loading"
        label={t('review.pullRequests.loading', 'Loading pull requests\u2026')}
      />
    );
  }

  if (error) {
    return (
      <EmptyState
        title={error}
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            gap="snug"
            data-testid="prs-retry"
          >
            <RefreshCw className="icon-xs" />
            {t('common.retry', 'Retry')}
          </Button>
        }
      />
    );
  }

  if (prCount === 0) {
    return (
      <EmptyState
        icon={GitPullRequest}
        title={
          searchMode
            ? t('review.pullRequests.noMatchingPRs', 'No pull requests match these filters')
            : state === 'open'
              ? t('review.pullRequests.noOpenPRs', 'No open pull requests')
              : state === 'closed'
                ? t('review.pullRequests.noClosedPRs', 'No closed pull requests')
                : t('review.pullRequests.noPRs', 'No pull requests')
        }
      />
    );
  }

  return (
    <ScrollArea className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col">
        {currentBranchPRs.length > 0 ? (
          <>
            <div
              className="border-sidebar-border bg-sidebar-accent/30 text-muted-foreground text-2xs flex items-center gap-1.5 border-b px-3 py-1 font-medium tracking-wide uppercase"
              data-testid="prs-current-branch-header"
            >
              <span className="shrink-0">
                {t('review.pullRequests.currentBranch', 'Current branch')}
              </span>
              {currentBranch ? (
                <BranchBadge
                  branch={currentBranch}
                  size="xs"
                  className="tracking-normal normal-case"
                />
              ) : null}
            </div>
            <div className="divide-sidebar-border flex flex-col divide-y">
              {currentBranchPRs.map(renderPRRow)}
            </div>
          </>
        ) : null}
        {otherPRs.length > 0 ? (
          <>
            {currentBranchPRs.length > 0 ? (
              <div
                className="border-sidebar-border bg-sidebar-accent/30 text-muted-foreground text-2xs border-b px-3 py-1 font-medium tracking-wide uppercase"
                data-testid="prs-other-header"
              >
                {t('review.pullRequests.otherPRs', 'Other pull requests')}
              </div>
            ) : null}
            <div className="divide-sidebar-border flex flex-col divide-y">
              {otherPRs.map(renderPRRow)}
            </div>
          </>
        ) : null}
        <LoadMoreSentinel
          hasMore={hasMore}
          loading={loading}
          loadingMore={loadingMore}
          itemCount={currentBranchPRs.length + otherPRs.length}
          onLoadMore={onLoadMore}
          testId="prs-load-more"
        />
      </div>
    </ScrollArea>
  );
}

export function PullRequestsTab({ visible }: PullRequestsTabProps) {
  return (
    <GitHubProjectGate visible={visible}>
      <PullRequestsProjectContent visible={visible} />
    </GitHubProjectGate>
  );
}

/** Branch of the current thread (or project when no thread is active). */
function useCurrentBranch(projectId: string | null): string | undefined {
  const activeThreadProjectId = useThreadProjectId();
  const activeThreadBranch = useThreadBranch();
  const activeThreadWorktreePath = useThreadWorktreePath();
  const threadBranch =
    activeThreadProjectId !== null
      ? resolveThreadBranch({
          branch: activeThreadBranch,
          worktreePath: activeThreadWorktreePath,
        })
      : undefined;
  const projectBranch = useProjectCurrentBranch(projectId);
  return threadBranch || projectBranch;
}

function useGitHubLogin(): string | undefined {
  const [login, setLogin] = useState<string | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    void api.githubStatus().then((res) => {
      if (!cancelled && res.isOk() && res.value.connected) setLogin(res.value.login);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return login;
}

/** Labels + assignable users for the filter dropdowns, loaded once per project. */
function usePRFilterOptions(visible: boolean | undefined, projectId: string | null) {
  const [loaded, setLoaded] = useState<{
    projectId: string;
    options: PRFilterOptions;
  } | null>(null);
  // Options belong to the project they were loaded for: a new project starts with none.
  const filterOptions = loaded && loaded.projectId === projectId ? loaded.options : null;
  const [filterOptionsLoading, setFilterOptionsLoading] = useState(false);

  // Show the loader each time the visible project changes; the effect below loads it.
  const loadKey = visible && projectId ? projectId : null;
  const [loadingForKey, setLoadingForKey] = useState<string | null>(null);
  if (loadKey !== loadingForKey) {
    setLoadingForKey(loadKey);
    if (loadKey !== null) setFilterOptionsLoading(true);
  }

  useEffect(() => {
    if (!visible || !projectId) return;
    const controller = new AbortController();
    void api.githubPRFilterOptions(projectId, controller.signal).then((res) => {
      if (controller.signal.aborted) return;
      if (res.isOk()) {
        setLoaded({ projectId, options: res.value });
      } else {
        log.error('failed to load PR filter options', {
          projectId,
          error: res.error.message,
        });
      }
      setFilterOptionsLoading(false);
    });
    return () => controller.abort();
  }, [visible, projectId]);

  return { filterOptions, filterOptionsLoading };
}

function prBadgeState(pr: GitHubPR): 'OPEN' | 'MERGED' | 'CLOSED' {
  if (pr.merged_at) return 'MERGED';
  return pr.state === 'closed' ? 'CLOSED' : 'OPEN';
}

/** Mirror the current branch's PR onto the thread's git status (powerline badge). */
function useSyncCurrentBranchPR(threadId: string | null | undefined, pr: GitHubPR | undefined) {
  const prNumber = pr?.number;
  const prUrl = pr?.html_url;
  const prState = pr ? prBadgeState(pr) : undefined;
  useEffect(() => {
    if (!threadId || !prNumber || !prUrl || !prState) return;
    applyPRMetadata(threadId, { prNumber, prUrl, prState });
  }, [threadId, prNumber, prUrl, prState]);
}

/**
 * True when every word of `text` is in the pull request's number, title,
 * branch, author or labels, as any part of a word. It filters the loaded pull
 * requests while the user types.
 */
function prMatchesText(pr: GitHubPR, text: string, caseSensitive: boolean): boolean {
  return fieldsMatchText(
    [
      String(pr.number),
      pr.title,
      pr.head.ref,
      pr.user?.login,
      ...pr.labels.map((label) => label.name),
    ],
    text,
    caseSensitive,
  );
}

function splitByBranch(prs: GitHubPR[], branch: string | undefined) {
  const currentBranchPRs: GitHubPR[] = [];
  if (!branch) return { currentBranchPRs, otherPRs: prs };
  const otherPRs: GitHubPR[] = [];
  for (const pr of prs) {
    if (pr.head.ref === branch) currentBranchPRs.push(pr);
    else otherPRs.push(pr);
  }
  return { currentBranchPRs, otherPRs };
}

/** Any active filter switches to the Search API; sort alone stays on the list endpoint. */
function prPageFetcher(
  projectId: string,
  state: PRState,
  filters: PRFilterState,
): FetchGitHubListPage<GitHubPR> {
  const searchMode = hasActivePRFilters(filters);
  return (page, signal, cursor) => {
    const params = { state, page, per_page: 30, sort: filters.sort };
    // The list pages by GraphQL cursor; the search endpoint by page number.
    const request = searchMode
      ? api.githubPRsSearch(projectId, { ...params, ...filters }, signal)
      : api.githubPRs(projectId, { ...params, cursor }, signal);
    return request
      .map((data) => ({ ...data, items: data.prs }))
      .mapErr((error) => {
        if (!signal.aborted) {
          log.error('failed to load pull requests', { projectId, state, error: error.message });
        }
        return error;
      });
  };
}

/**
 * PR list query: state + sort/label/author/assignee/reviewer filters, paginated.
 * Any active filter switches the fetch to the server-side Search API (search
 * mode); sort alone stays on the plain list endpoint.
 */
function usePRList(visible: boolean | undefined, projectId: string | null) {
  const { t } = useTranslation();
  const [state, setState] = useState<PRState>('open');
  // Filters reset when switching projects so stale selections don't leak across.
  const [filters, setFilters] = useResettableState<PRFilterState>(EMPTY_PR_FILTERS, [projectId]);
  const filterOptions = usePRFilterOptions(visible, projectId);

  const fetchPage = useMemo(
    () => (projectId ? prPageFetcher(projectId, state, filters) : null),
    [projectId, state, filters],
  );
  const list = usePagedGitHubList({
    visible,
    fetchPage,
    errorFallback: t('review.pullRequests.fetchError', 'Failed to load pull requests'),
  });

  return {
    ...list,
    ...filterOptions,
    state,
    setState,
    filters,
    setFilters,
    searchMode: hasActivePRFilters(filters),
  };
}

/** PRs whose head is the current branch are pinned on top and mirrored into git status. */
function useCurrentBranchPRs(prs: GitHubPR[], projectId: string | null) {
  const activeThreadId = useThreadId();
  const currentBranch = useCurrentBranch(projectId);
  const split = useMemo(() => splitByBranch(prs, currentBranch), [prs, currentBranch]);
  useSyncCurrentBranchPR(activeThreadId, split.currentBranchPRs[0]);
  return { ...split, currentBranch };
}

/** The search line: the search over the loaded pull requests, then "open on GitHub" at the right edge. */
function PullRequestsSearchRow({
  repoInfo,
  search,
  onSearchChange,
  caseSensitive,
  onCaseSensitiveChange,
  shown,
  total,
}: {
  repoInfo: { owner: string; repo: string } | null | undefined;
  search: string;
  onSearchChange: (query: string) => void;
  caseSensitive: boolean;
  onCaseSensitiveChange: (value: boolean) => void;
  shown: number;
  total: number;
}) {
  const { t } = useTranslation();
  return (
    <TabSearchRow
      trailing={
        repoInfo ? (
          <TabToolbarExternalLink
            href={`https://github.com/${repoInfo.owner}/${repoInfo.repo}/pulls`}
            label={t('review.pullRequests.openOnGithub', 'Open pull requests on GitHub')}
            data-testid="prs-open-github"
          />
        ) : null
      }
      query={search}
      onQueryChange={onSearchChange}
      caseSensitive={caseSensitive}
      onCaseSensitiveChange={onCaseSensitiveChange}
      placeholder={t('review.pullRequests.searchPlaceholder', 'Search pull requests…')}
      totalMatches={shown}
      resultLabel={tabCountLabel(shown, total, (count) =>
        t('review.toolbarCount.pullRequests', { count }),
      )}
      onClose={search ? () => onSearchChange('') : undefined}
      testIdPrefix="prs-search"
    />
  );
}

interface PRSelection {
  /** The selected pull requests that are still listed. */
  selected: number[];
  /** The listed pull requests (up to MAX_PRS_PER_BULK can be selected). */
  selectable: number[];
  toggle: (prNumber: number) => void;
  /** Select every listed pull request (up to MAX_PRS_PER_BULK), or none if all are. */
  toggleAll: () => void;
  clear: () => void;
}

/**
 * The pull requests a bulk action (mark as, label, assign) applies to. It
 * starts empty again when the project, the state or a filter changes, and a
 * pull request that leaves the list leaves it too.
 */
function usePRSelection(prs: GitHubPR[], resetKeys: readonly unknown[]): PRSelection {
  const [selected, setSelected] = useResettableState<number[]>([], resetKeys);
  const toggle = useCallback(
    (n: number) => setSelected((current) => toggleCapped(current, n, MAX_PRS_PER_BULK)),
    [setSelected],
  );
  const selectable = prs.map((pr) => pr.number);
  const listed = new Set(selectable);
  const kept = selected.filter((n) => listed.has(n));
  if (kept.length !== selected.length) setSelected(kept);
  const allSelected =
    selectAllState(kept.length, selectable.length, MAX_PRS_PER_BULK) === 'checked';
  return {
    selected: kept,
    selectable,
    toggle,
    toggleAll: () => setSelected(allSelected ? [] : selectable.slice(0, MAX_PRS_PER_BULK)),
    clear: () => setSelected([]),
  };
}

/** The line above the pull requests that selects every listed one, as in the Issues tab. */
function PRsSelectAll({ selection }: { selection: PRSelection }) {
  const { t } = useTranslation();
  if (selection.selectable.length === 0) return null;
  const count = selection.selected.length;
  const state = selectAllState(count, selection.selectable.length, MAX_PRS_PER_BULK);
  return (
    <div
      // Same padding, gap and checkbox slot as the rows, so the checkboxes line up.
      className="border-sidebar-border flex h-8 shrink-0 items-center gap-2 border-b px-3 py-1.5"
      data-testid="prs-select-all-row"
    >
      <span className="icon-sm grid shrink-0 place-items-center">
        <TriCheckbox
          state={state}
          onToggle={selection.toggleAll}
          aria-label={t('review.pullRequests.bulk.selectAll', 'Select all pull requests')}
          data-testid="prs-select-all"
        />
      </span>
      <span className="text-muted-foreground text-xs">
        {count}/{selection.selectable.length} {t('review.selected', 'selected')}
      </span>
    </div>
  );
}

function PullRequestsProjectContent({ visible }: PullRequestsTabProps) {
  const { t } = useTranslation();
  const projectId = useGitHubProjectId();
  const currentUserLogin = useGitHubLogin();
  const startThreadOnBranch = useStartThreadOnBranch();
  const [selectedPR, setSelectedPR] = useState<GitHubPR | null>(null);

  const list = usePRList(visible, projectId);
  const { state, filters, searchMode, loading, refresh } = list;
  // Filters the loaded pull requests while typing; resets with the project.
  const [search, setSearch] = useResettableState('', [projectId]);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const shownPRs = useMemo(
    () => list.items.filter((pr) => prMatchesText(pr, search, caseSensitive)),
    [list.items, search, caseSensitive],
  );
  const { currentBranchPRs, otherPRs, currentBranch } = useCurrentBranchPRs(shownPRs, projectId);
  const selection = usePRSelection(shownPRs, [projectId, state, filters]);
  const onBulkDone = () => {
    selection.clear();
    refresh();
  };

  const createThreadFromPRBranch = useCallback(
    (branch: string) => {
      if (!projectId) return;
      startThreadOnBranch(projectId, branch);
    },
    [projectId, startThreadOnBranch],
  );

  const renderPRRow = (pr: GitHubPR) => (
    <PullRequestRow
      key={pr.number}
      pr={pr}
      projectId={projectId!}
      visible={visible}
      onOpen={setSelectedPR}
      onCreateThread={createThreadFromPRBranch}
      selected={selection.selected.includes(pr.number)}
      onToggle={selection.toggle}
    />
  );

  if (!projectId) {
    return (
      <EmptyState
        icon={GitPullRequest}
        title={t('review.pullRequests.noProject', 'Select a project to view pull requests')}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="pull-requests-tab">
      <PullRequestsToolbar
        projectId={projectId}
        selection={selection}
        onBulkDone={onBulkDone}
        filters={filters}
        onFiltersChange={list.setFilters}
        filterOptions={list.filterOptions}
        filterOptionsLoading={list.filterOptionsLoading}
        state={state}
        onStateChange={list.setState}
        loading={loading}
        onRefresh={refresh}
      />

      <PullRequestsSearchRow
        repoInfo={list.repoInfo}
        search={search}
        onSearchChange={setSearch}
        caseSensitive={caseSensitive}
        onCaseSensitiveChange={setCaseSensitive}
        shown={shownPRs.length}
        total={list.items.length}
      />

      <PRsSelectAll selection={selection} />

      <PullRequestsContent
        loading={loading}
        prCount={shownPRs.length}
        error={list.error}
        searchMode={searchMode || search.trim() !== ''}
        state={state}
        onRefresh={refresh}
        currentBranchPRs={currentBranchPRs}
        otherPRs={otherPRs}
        currentBranch={currentBranch}
        renderPRRow={renderPRRow}
        hasMore={list.hasMore}
        loadingMore={list.loadingMore}
        onLoadMore={list.loadMore}
      />

      {/* PR Detail Dialog */}
      {selectedPR && projectId && (
        <PRDetailDialog
          open={!!selectedPR}
          onOpenChange={(open) => {
            if (!open) setSelectedPR(null);
          }}
          projectId={projectId}
          pr={selectedPR}
          currentUserLogin={currentUserLogin}
        />
      )}
    </div>
  );
}
