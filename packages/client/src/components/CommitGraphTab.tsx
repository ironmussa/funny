import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  GRAPH_BASE_ROW_H,
  GRAPH_REFS_ROW_H,
  graphRowHeight,
} from '@/components/commit-graph/graph-entry';
import { GraphCommitList } from '@/components/commit-graph/GraphCommitList';
import type { GraphCommitRowSharedProps } from '@/components/commit-graph/GraphCommitRow';
import { GraphGutterHorizontalScroller } from '@/components/commit-graph/GraphGutterHorizontalScroller';
import { graphListStatus } from '@/components/commit-graph/GraphListStatus';
import { GraphToolbar } from '@/components/commit-graph/GraphToolbar';
import { GraphWipRow } from '@/components/commit-graph/GraphWipRow';
import { RebaseEventDialog } from '@/components/commit-graph/RebaseEventDialog';
import { useBranchActions } from '@/components/commit-graph/use-branch-actions';
import { useCommitGraphLog } from '@/components/commit-graph/use-commit-graph-log';
import { useEmailAvatars } from '@/components/commit-graph/use-email-avatars';
import { type GraphFilters, useGraphFilters } from '@/components/commit-graph/use-graph-filters';
import { useGraphGitContext } from '@/components/commit-graph/use-graph-git-context';
import { useGraphHorizontalScroll } from '@/components/commit-graph/use-graph-horizontal-scroll';
import {
  useGithubBrowseBaseUrl,
  useGithubCommitAvatars,
  useRebaseEvents,
} from '@/components/commit-graph/use-graph-remote-data';
import { useGraphView } from '@/components/commit-graph/use-graph-view';
import { useGraphVirtualizer } from '@/components/commit-graph/use-graph-virtualizer';
import { useScrollToThreadBranch } from '@/components/commit-graph/use-scroll-to-thread-branch';
import { useBranchCheckouts } from '@/components/commit-graph/use-worktree-branches';
import { CommitDetailDialog } from '@/components/commit-history/CommitDetailDialog';
import {
  TabSearchRow,
  TabToolbarRefresh,
  tabCountLabel,
} from '@/components/review-pane/TabToolbar';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useStartThreadOnBranch } from '@/hooks/use-start-thread-on-branch';
import { useWorkingTreeStatus } from '@/hooks/use-working-tree-status';
import { graphHeadHash } from '@/lib/graph-refs';

// The graph's pieces live in `commit-graph/`; these are re-exported for the
// callers and tests that import them from here.
export { findThreadBranchRowIndex, titleYForRow } from '@/components/commit-graph/graph-entry';
export {
  GraphCommitSyncMarkers,
  GraphCommitTime,
} from '@/components/commit-graph/GraphCommitMarkers';
export { GraphGutterHorizontalScroller } from '@/components/commit-graph/GraphGutterHorizontalScroller';
export { GraphWipRow } from '@/components/commit-graph/GraphWipRow';
export { RebaseCopyLinksOverlay } from '@/components/commit-graph/RebaseCopyLinksOverlay';

interface CommitGraphTabProps {
  visible?: boolean;
}

/** The search line over the graph: the query, the commit count and the Aa (match case) toggle. */
function GraphSearchRow({
  filters,
  onQueryChange,
  onClear,
  matchCount,
  total,
  loading,
}: {
  filters: GraphFilters;
  onQueryChange: (query: string) => void;
  onClear: () => void;
  /** Commits shown (after the search and filters). */
  matchCount: number;
  /** Commits loaded. */
  total: number;
  loading: boolean;
}) {
  const { t } = useTranslation();
  const { searchQuery, caseSensitive, setCaseSensitive } = filters;
  return (
    <TabSearchRow
      query={searchQuery}
      onQueryChange={onQueryChange}
      caseSensitive={caseSensitive}
      onCaseSensitiveChange={setCaseSensitive}
      totalMatches={matchCount}
      loading={loading}
      onClose={searchQuery.trim() ? onClear : undefined}
      placeholder={t('graph.searchPlaceholder', 'Search branches & commits')}
      testIdPrefix="graph-search"
      resultLabel={tabCountLabel(matchCount, total, (count) =>
        t('graph.commitCount', { count, defaultValue: `${count} commits` }),
      )}
    />
  );
}

/**
 * Whether the graph may ask for history. A thread whose checkout is gone has
 * none to read: asking would only bring back the runner's refusal as a
 * "Failed to load log" toast.
 */
function readsHistory(context: { hasGitContext: boolean; worktreeMissing?: boolean }): boolean {
  return context.hasGitContext && !context.worktreeMissing;
}

/**
 * Branch-graph view of git history: a GitKraken-style lane graph on the left
 * of each commit, from `git log --all --date-order` data (parents + refs).
 * Each commit shows GitHub avatar(s), copy-hash, a remote commit link when
 * available, and an unpushed marker. Click a commit to open the
 * {@link CommitDetailDialog}.
 */
// Memoized: its hosts (the review pane's panels) re-render on every change of
// the review pane's state, and a render of the graph costs 100-400 ms.
export const CommitGraphTab = memo(function CommitGraphTab({ visible }: CommitGraphTabProps) {
  const { t } = useTranslation();
  const baseRowH = GRAPH_BASE_ROW_H;
  const refsRowH = GRAPH_REFS_ROW_H;
  const rowHeightFor = graphRowHeight;
  const graphContext = useGraphGitContext();
  const { effectiveThreadId, projectModeId, gitThread, threadBranchField } = graphContext;
  const canReadHistory = readsHistory(graphContext);

  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const filters = useGraphFilters();
  const { searchQuery, caseSensitive, syncFilter, authors } = filters;
  const { rebaseEvents, selectedRebaseEvent, setSelectedRebaseEvent, resetRebaseEvents } =
    useRebaseEvents({ visible, hasGitContext: canReadHistory, effectiveThreadId, projectModeId });
  const {
    entries,
    logLoading,
    logErrorMessage,
    hasMore,
    branchScope,
    setBranchScope,
    focus,
    refs,
    unpushed,
    unpulled,
    gitContextKey,
    loadMore,
    refreshLog,
    invalidateHistory,
    updateSearchQuery,
  } = useCommitGraphLog({
    visible,
    hasGitContext: canReadHistory,
    effectiveThreadId,
    projectModeId,
    contextProjectId: gitThread?.projectId,
    filters,
    onContextReset: resetRebaseEvents,
  });
  const avatarByEmail = useEmailAvatars(entries);

  // The project whose remote resolves commit links and GitHub avatars.
  const remoteProjectId = projectModeId ?? (effectiveThreadId ? gitThread?.projectId : null);
  const githubBrowseBaseUrl = useGithubBrowseBaseUrl(remoteProjectId);
  const startThreadOnBranch = useStartThreadOnBranch();
  const createThreadFromBranch = useMemo(
    () =>
      remoteProjectId ? (branch: string) => startThreadOnBranch(remoteProjectId, branch) : null,
    [remoteProjectId, startThreadOnBranch],
  );
  const githubAvatarBySha = useGithubCommitAvatars(remoteProjectId, entries, gitContextKey);

  const view = useGraphView({
    entries,
    searchQuery,
    caseSensitive,
    syncFilter,
    authors,
    unpushed,
    unpulled,
    rebaseEvents,
    pinnedHash: focus.info?.tip ?? null,
  });
  const { isFiltering, displayEntries, layout, laneCount, gutterWidth } = view;
  const rootRef = useRef<HTMLDivElement>(null);
  const {
    graphHorizontalScrollRef,
    graphViewportWidth,
    graphMaxScrollLeft,
    clampedGraphScrollLeft,
    updateGraphScrollLeft,
  } = useGraphHorizontalScroll(rootRef, gutterWidth);

  // Working-tree status drives the WIP "Uncommitted changes" node above the list
  // and the dashed stub that ties the HEAD row up to it. Lifted here (rather than
  // inside GraphWipRow) so the HEAD commit row can also know whether to draw the
  // connector — `wipStatus` is non-null only when there are changes worth showing.
  const { status: wipRawStatus, dirty: wipDirty } = useWorkingTreeStatus(
    effectiveThreadId,
    projectModeId,
    !!visible && canReadHistory && entries.length > 0,
  );
  const wipStatus = !isFiltering && wipDirty ? wipRawStatus : undefined;
  // Rows from the top down to HEAD carry the dashed line to the WIP node. When
  // HEAD is not in the window, only the first row does (a stub to the top edge).
  const headIndex = useMemo(() => {
    const headHash = graphHeadHash(displayEntries);
    return headHash ? displayEntries.findIndex((entry) => entry.hash === headHash) : -1;
  }, [displayEntries]);
  const lastWipRowIndex = wipStatus ? Math.max(headIndex, 0) : -1;

  const { scrollRef, virtualizer, virtualItems, totalSize } = useGraphVirtualizer({
    displayEntries,
    loadedCount: entries.length,
    // The infinite-scroll sentinel only applies to the full (unfiltered) list;
    // while filtering we page eagerly in the background instead (see useCommitGraphLog).
    showSentinel: !isFiltering && hasMore,
    baseRowH,
    refsRowH,
    rowHeightFor,
    loadMore,
  });

  const clearSearch = useCallback(() => {
    updateSearchQuery('');
  }, [updateSearchQuery]);

  const selectedCommit = entries.find((e) => e.hash === selectedHash);
  const { branchSummaries, branchUncommittedStats, checkoutRowProps } = useBranchCheckouts({
    visible,
    hasGitContext: canReadHistory,
    effectiveThreadId,
    projectModeId,
    remoteProjectId,
    status: wipRawStatus,
    entries,
    refreshLog,
  });

  // The branch the open thread works on: its own branch, or (a local thread
  // with no recorded branch) the branch checked out where it runs.
  const threadBranch = effectiveThreadId
    ? threadBranchField || branchSummaries.find((b) => b.isCurrent)?.branch || null
    : null;
  useScrollToThreadBranch({
    threadId: effectiveThreadId,
    threadBranch,
    entries: displayEntries,
    visible: !!visible,
    virtualizer,
  });

  const { branchActionInProgress, pushBranch, pullCurrentBranch } = useBranchActions({
    hasGitContext: canReadHistory,
    effectiveThreadId,
    projectModeId,
    invalidateHistory,
  });

  // Shared by every commit row (the rows are memoized on it). Built on its own,
  // outside the list's JSX, so the compiler memoizes it on these values alone
  // and it keeps its identity while only the scroll position changes.
  const rowProps: GraphCommitRowSharedProps = {
    laneCount,
    gutterWidth,
    graphViewportWidth,
    graphScrollLeft: clampedGraphScrollLeft,
    githubBrowseBaseUrl,
    effectiveThreadId,
    projectModeId,
    prProjectId: remoteProjectId || undefined,
    onAfterAction: refreshLog,
    onCreateThreadFromBranch: createThreadFromBranch,
    onFocusBranch: focus.focusBranch,
    ...checkoutRowProps,
    branchActionInProgress,
    onPushBranch: pushBranch,
    onPullCurrentBranch: pullCurrentBranch,
    onSelectRebaseEvent: setSelectedRebaseEvent,
    branchColorByLabel: view.branchColorByLabel,
    searchQuery,
    searchCaseSensitive: caseSensitive,
    threadBranch,
  };

  if (!graphContext.hasGitContext) {
    return (
      <EmptyState fill={false} title={t('review.noProject', 'Select a project to view history')} />
    );
  }

  return (
    <div
      ref={rootRef}
      className="flex h-full w-full min-w-0 flex-col overflow-hidden"
      data-testid="commit-graph-tab"
    >
      <GraphToolbar
        branchScope={branchScope}
        syncFilter={syncFilter}
        authors={authors}
        onAuthorsChange={filters.updateAuthors}
        entries={entries}
        gitContextKey={gitContextKey}
        onToggleSyncFilter={filters.toggleSyncFilter}
        onBranchScopeChange={setBranchScope}
        projectId={remoteProjectId}
        focus={focus}
        refs={refs}
        refresh={
          <TabToolbarRefresh
            loading={logLoading}
            onRefresh={refreshLog}
            data-testid="graph-refresh"
          />
        }
      />

      <GraphSearchRow
        filters={filters}
        onQueryChange={updateSearchQuery}
        onClear={clearSearch}
        matchCount={displayEntries.length}
        total={entries.length}
        loading={isFiltering && logLoading}
      />

      {!isFiltering && wipStatus && (
        <GraphWipRow
          firstRow={layout.rows[Math.max(headIndex, 0)]}
          laneCount={laneCount}
          gutterWidth={gutterWidth}
          graphViewportWidth={graphViewportWidth}
          graphScrollLeft={clampedGraphScrollLeft}
          rowHeight={baseRowH}
        />
      )}

      <div className="flex flex-1 flex-col overflow-x-hidden overflow-y-auto" ref={scrollRef}>
        {graphListStatus({
          t,
          loadingFirstPage: logLoading && entries.length === 0,
          logErrorMessage,
          isEmpty: displayEntries.length === 0,
          isFiltering,
          onRetry: refreshLog,
          worktreeMissing: graphContext.worktreeMissing,
        }) ?? (
          <GraphCommitList
            totalSize={totalSize}
            virtualItems={virtualItems}
            view={view}
            rowProps={rowProps}
            baseRowH={baseRowH}
            rowHeightFor={rowHeightFor}
            selectedHash={selectedHash}
            onSelectHash={setSelectedHash}
            githubAvatarBySha={githubAvatarBySha}
            avatarByEmail={avatarByEmail}
            unpushed={unpushed}
            unpulled={unpulled}
            lastWipRowIndex={lastWipRowIndex}
            branchUncommittedStats={branchUncommittedStats}
          />
        )}
      </div>

      {isFiltering && hasMore && !logErrorMessage && (
        <Button
          variant="ghost"
          size="sm"
          onClick={loadMore}
          disabled={logLoading}
          className="shrink-0"
          data-testid="graph-filter-load-more"
        >
          {t('history.loadMore', 'Load more commits')}
        </Button>
      )}

      {graphMaxScrollLeft > 0 && (
        <GraphGutterHorizontalScroller
          scrollbarRef={graphHorizontalScrollRef}
          graphViewportWidth={graphViewportWidth}
          gutterWidth={gutterWidth}
          onScrollLeftChange={updateGraphScrollLeft}
        />
      )}

      <CommitDetailDialog
        selectedCommit={selectedCommit}
        selectedHash={selectedHash}
        effectiveThreadId={effectiveThreadId}
        projectModeId={projectModeId}
        githubAvatarBySha={githubAvatarBySha}
        onClose={() => setSelectedHash(null)}
        onAfterAction={refreshLog}
      />
      <RebaseEventDialog event={selectedRebaseEvent} onClose={() => setSelectedRebaseEvent(null)} />
    </div>
  );
});
