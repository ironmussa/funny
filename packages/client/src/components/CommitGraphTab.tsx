import { memo, useDeferredValue, useMemo, useRef, useState } from 'react';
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
  useGraphCommitAvatars,
  useRebaseEvents,
} from '@/components/commit-graph/use-graph-remote-data';
import { useGraphView } from '@/components/commit-graph/use-graph-view';
import { useGraphVirtualizer } from '@/components/commit-graph/use-graph-virtualizer';
import { useScrollToThreadBranch } from '@/components/commit-graph/use-scroll-to-thread-branch';
import { useBranchCheckouts } from '@/components/commit-graph/use-worktree-branches';
import { BranchUncommittedDialog } from '@/components/commit-history/BranchUncommittedDialog';
import { CommitDetailDialog } from '@/components/commit-history/CommitDetailDialog';
import { LoadingMoreBar } from '@/components/LoadingMoreBar';
import {
  TabSearchRow,
  TabToolbarRefresh,
  tabCountLabel,
} from '@/components/review-pane/TabToolbar';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useRenderCause } from '@/hooks/use-render-cause';
import { useStartThreadOnBranch } from '@/hooks/use-start-thread-on-branch';
import { useWorkingTreeStatus } from '@/hooks/use-working-tree-status';
import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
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
 * The git context the graph shows. Deferred: moving the graph to another thread
 * renders every row of it (60-80 ms), and the thread's own column, picked with
 * the same click, comes first. The whole graph reads this one, so an action on
 * it is always for the thread it shows.
 */
function useShownGitContext() {
  const context = useDeferredValue(useGraphGitContext());
  const { effectiveThreadId, projectModeId, gitThread } = context;
  return {
    ...context,
    canReadHistory: readsHistory(context),
    // The project whose remote resolves commit links and GitHub avatars.
    remoteProjectId: projectModeId ?? (effectiveThreadId ? gitThread?.projectId : null),
  };
}

/**
 * Working-tree status driving the WIP "Uncommitted changes" node above the list
 * and the dashed stub that ties the HEAD row up to it.
 */
function useGraphWipState({
  effectiveThreadId,
  projectModeId,
  enabled,
  isFiltering,
  displayEntries,
}: {
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  enabled: boolean;
  isFiltering: boolean;
  displayEntries: Parameters<typeof graphHeadHash>[0];
}) {
  const { status: wipRawStatus, dirty: wipDirty } = useWorkingTreeStatus(
    effectiveThreadId,
    projectModeId,
    enabled,
  );
  const wipStatus = !isFiltering && wipDirty ? wipRawStatus : undefined;
  const headIndex = useMemo(() => {
    const headHash = graphHeadHash(displayEntries);
    return headHash ? displayEntries.findIndex((entry) => entry.hash === headHash) : -1;
  }, [displayEntries]);
  return {
    wipRawStatus,
    wipStatus,
    headIndex,
    lastWipRowIndex: wipStatus ? Math.max(headIndex, 0) : -1,
  };
}

/** Starts a thread on a branch of the project; null while no project is known. */
function useCreateThreadFromBranch(projectId: string | null | undefined) {
  const startThreadOnBranch = useStartThreadOnBranch();
  return useMemo(
    () => (projectId ? (branch: string) => startThreadOnBranch(projectId, branch) : null),
    [projectId, startThreadOnBranch],
  );
}

/** Under a filtered graph: reads older commits, which may hold more matches. */
function FilterLoadMore({ loading, onLoadMore }: { loading: boolean; onLoadMore: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onLoadMore}
      disabled={loading}
      className="shrink-0"
      data-testid="graph-filter-load-more"
    >
      {t('history.loadMore', 'Load more commits')}
    </Button>
  );
}

function GraphDialogs({
  selectedCommit,
  selectedHash,
  selectedUncommittedBranch,
  selectedRebaseEvent,
  effectiveThreadId,
  projectModeId,
  remoteProjectId,
  githubAvatarBySha,
  onCloseCommit,
  onCloseUncommitted,
  onCloseRebase,
  onAfterAction,
}: {
  selectedCommit: Parameters<typeof CommitDetailDialog>[0]['selectedCommit'];
  selectedHash: string | null;
  selectedUncommittedBranch: BranchUncommittedStatsDTO | null;
  selectedRebaseEvent: Parameters<typeof RebaseEventDialog>[0]['event'];
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  remoteProjectId: string | null | undefined;
  githubAvatarBySha: ReadonlyMap<string, string>;
  onCloseCommit: () => void;
  onCloseUncommitted: () => void;
  onCloseRebase: () => void;
  onAfterAction: () => void;
}) {
  return (
    <>
      <CommitDetailDialog
        selectedCommit={selectedCommit}
        selectedHash={selectedHash}
        effectiveThreadId={effectiveThreadId}
        projectModeId={projectModeId}
        remoteProjectId={remoteProjectId}
        githubAvatarBySha={githubAvatarBySha}
        onClose={onCloseCommit}
        onAfterAction={onAfterAction}
      />
      <BranchUncommittedDialog
        stats={selectedUncommittedBranch}
        effectiveThreadId={effectiveThreadId}
        projectModeId={projectModeId}
        onClose={onCloseUncommitted}
      />
      <RebaseEventDialog event={selectedRebaseEvent} onClose={onCloseRebase} />
    </>
  );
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
  const graphContext = useShownGitContext();
  const { effectiveThreadId, projectModeId, threadBranchField, repositoryKey } = graphContext;
  const { canReadHistory, remoteProjectId } = graphContext;

  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [selectedUncommittedBranch, setSelectedUncommittedBranch] =
    useState<BranchUncommittedStatsDTO | null>(null);
  const filters = useGraphFilters();
  const { searchQuery, caseSensitive, syncFilter, authors } = filters;
  const { rebaseEvents, selectedRebaseEvent, setSelectedRebaseEvent, resetRebaseEvents } =
    useRebaseEvents({ visible, hasGitContext: canReadHistory, effectiveThreadId, projectModeId });
  const {
    entries,
    logLoading,
    loadingMore,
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
    contextProjectId: graphContext.gitThread?.projectId,
    repositoryKey,
    filters,
    onContextReset: resetRebaseEvents,
  });
  const avatarByEmail = useEmailAvatars(entries);

  const githubBrowseBaseUrl = useGithubBrowseBaseUrl(remoteProjectId);
  const createThreadFromBranch = useCreateThreadFromBranch(remoteProjectId);
  const githubAvatarBySha = useGraphCommitAvatars(remoteProjectId, entries, unpushed);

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

  const { wipRawStatus, wipStatus, headIndex, lastWipRowIndex } = useGraphWipState({
    effectiveThreadId,
    projectModeId,
    enabled: !!visible && canReadHistory && entries.length > 0,
    isFiltering,
    displayEntries,
  });

  const { scrollRef, virtualizer, virtualItems, totalSize } = useGraphVirtualizer({
    displayEntries,
    loadedCount: entries.length,
    // A filter pages eagerly in the background instead (see useCommitGraphLog).
    pageOnScroll: !isFiltering && hasMore,
    refsRowH: GRAPH_REFS_ROW_H,
    rowHeightFor: graphRowHeight,
    loadMore,
  });

  const selectedCommit = entries.find((e) => e.hash === selectedHash);
  const { branchSummaries, branchUncommittedStats, checkoutRowProps } = useBranchCheckouts({
    visible,
    hasGitContext: canReadHistory,
    effectiveThreadId,
    projectModeId,
    remoteProjectId,
    repositoryKey,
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
    onSelectUncommittedBranch: setSelectedUncommittedBranch,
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

  // What a `ui.react_commit` of `tool-history` says caused it: a row prop that
  // changes identity re-renders every row, so each one is named.
  useRenderCause('tool-history', {
    ...rowProps,
    visible,
    displayEntries,
    logLoading,
    unpushed,
    unpulled,
    rebaseEvents,
    wipRawStatus,
    branchUncommittedStats,
    avatarByEmail,
    githubAvatarBySha,
    virtualItems,
  });

  if (!graphContext.showsGraph) {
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
        onClear={() => updateSearchQuery('')}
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
          rowHeight={GRAPH_BASE_ROW_H}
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
          context: graphContext,
        }) ?? (
          <GraphCommitList
            totalSize={totalSize}
            virtualItems={virtualItems}
            view={view}
            rowProps={rowProps}
            rowHeightFor={graphRowHeight}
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
        <LoadingMoreBar loading={loadingMore} testId="graph-loading-more" />
      </div>

      {isFiltering && hasMore && !logErrorMessage && (
        <FilterLoadMore loading={logLoading} onLoadMore={loadMore} />
      )}

      {graphMaxScrollLeft > 0 && (
        <GraphGutterHorizontalScroller
          scrollbarRef={graphHorizontalScrollRef}
          graphViewportWidth={graphViewportWidth}
          gutterWidth={gutterWidth}
          onScrollLeftChange={updateGraphScrollLeft}
        />
      )}

      <GraphDialogs
        selectedCommit={selectedCommit}
        selectedHash={selectedHash}
        selectedUncommittedBranch={selectedUncommittedBranch}
        selectedRebaseEvent={selectedRebaseEvent}
        effectiveThreadId={effectiveThreadId}
        projectModeId={projectModeId}
        remoteProjectId={remoteProjectId}
        githubAvatarBySha={githubAvatarBySha}
        onCloseCommit={() => setSelectedHash(null)}
        onCloseUncommitted={() => setSelectedUncommittedBranch(null)}
        onCloseRebase={() => setSelectedRebaseEvent(null)}
        onAfterAction={refreshLog}
      />
    </div>
  );
});
