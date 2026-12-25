import type { Thread } from '@funny/shared';
import { useTranslation } from 'react-i18next';

import { AllThreadsContent } from '@/components/all-threads/AllThreadsContent';
import { AllThreadsToolbar } from '@/components/all-threads/AllThreadsToolbar';
import { GIT_STATES, THREAD_STATUSES } from '@/components/all-threads/thread-filters';
import type { ThreadSearchModel } from '@/components/all-threads/use-thread-search';

interface Props {
  model: ThreadSearchModel;
  highlightThreadId?: string;
  /** Replaces opening the thread on the page (the popup closes, the grid adds a column). */
  onThreadSelect?: (thread: Thread) => void;
  /** False shows the toolbar alone: the popup draws its rows one frame later. */
  showThreads?: boolean;
}

/**
 * The thread search: the toolbar (text, project, filters, sort) and the
 * matching threads. Shown by the `/list` page and the Ctrl+Shift+L popup.
 */
export function ThreadSearchPanel({
  model,
  highlightThreadId,
  onThreadSelect,
  showThreads = true,
}: Props) {
  const { t } = useTranslation();
  const { filters, scope, buildSearchParams, setSearchParams, counts } = model;
  const { projectFilter, statusFilter, gitFilter, modeFilter } = filters;
  const { typeFilter, originFilter, automationFilter, showArchived } = filters;

  const handleProjectFilterChange = (projectId: string | null) => {
    // One navigation: the path takes the project, and the query drops `returnThread`.
    scope.setProjectId(projectId, { search: buildSearchParams({ project: projectId }) });
  };

  const resetFilters = () => {
    filters.setSearch('');
    filters.setStatusFilter(new Set());
    filters.setGitFilter(new Set());
    filters.setModeFilter(new Set());
    filters.setTypeFilter(new Set());
    filters.setOriginFilter(new Set());
    filters.setAutomationFilter(new Set());
    filters.setShowArchived(false);
    const cleared = buildSearchParams({ project: null, search: '', cs: false });
    if (projectFilter) scope.setProjectId(null, { search: cleared });
    else setSearchParams(cleared, { replace: true });
  };

  const handleSearchChange = (value: string) => {
    filters.setSearch(value);
    // Mirror the query into the URL (replace — no history churn per keystroke)
    // so leaving the view and coming back restores the search.
    setSearchParams(buildSearchParams({ search: value }), { replace: true });
  };

  const handleCaseSensitiveChange = (value: boolean) => {
    filters.setCaseSensitive(value);
    setSearchParams(buildSearchParams({ cs: value }), { replace: true });
  };

  const hasActiveFilters =
    statusFilter.size > 0 ||
    gitFilter.size > 0 ||
    modeFilter.size > 0 ||
    typeFilter.size > 0 ||
    originFilter.size > 0 ||
    automationFilter.size > 0 ||
    showArchived ||
    !!projectFilter;

  return (
    <>
      <AllThreadsToolbar
        searchInputRef={model.searchInputRef}
        search={filters.search}
        onSearchChange={handleSearchChange}
        caseSensitive={filters.caseSensitive}
        onCaseSensitiveChange={handleCaseSensitiveChange}
        searchKeyDown={(e) => model.searchKeyDownRef.current?.(e)}
        filteredCount={model.filtered.length}
        totalCount={model.allThreads.length}
        searching={model.searching}
        searchPlaceholder={
          projectFilter
            ? t('allThreads.searchPlaceholder')
            : t('allThreads.globalSearchPlaceholder')
        }
        projects={model.projects}
        projectFilter={projectFilter}
        filteredProjectName={model.filteredProject?.name}
        projectFilterOpen={filters.projectFilterOpen}
        setProjectFilterOpen={filters.setProjectFilterOpen}
        onProjectFilterChange={handleProjectFilterChange}
        statusFilter={statusFilter}
        setStatusFilter={filters.setStatusFilter}
        gitFilter={gitFilter}
        setGitFilter={filters.setGitFilter}
        modeFilter={modeFilter}
        setModeFilter={filters.setModeFilter}
        typeFilter={typeFilter}
        onTypeToggle={filters.handleTypeToggle}
        typeCounts={counts.typeCounts}
        originFilter={originFilter}
        onOriginToggle={filters.handleOriginToggle}
        originCounts={counts.originCounts}
        automationOptions={model.automationOptions}
        automationFilter={automationFilter}
        onAutomationToggle={filters.handleAutomationToggle}
        automationCounts={counts.automationCounts}
        statusCounts={counts.statusCounts}
        gitCounts={counts.gitCounts}
        onGitFilterOpen={model.openGitMenu}
        threadStatuses={THREAD_STATUSES}
        gitStates={GIT_STATES}
        sortField={filters.sortField}
        setSortField={filters.setSortField}
        sortDir={filters.sortDir}
        setSortDir={filters.setSortDir}
        showArchived={showArchived}
        setShowArchived={filters.setShowArchived}
        hasActiveFilters={hasActiveFilters}
        onResetFilters={resetFilters}
      />

      <div className="flex min-h-0 flex-1 flex-col">
        {showThreads && (
          <AllThreadsContent
            viewMode={model.viewMode}
            threads={model.filtered}
            search={filters.search}
            caseSensitive={filters.caseSensitive}
            contentMatches={model.contentMatches}
            searching={model.searching}
            highlightThreadId={highlightThreadId}
            projectFilter={projectFilter}
            projectInfoById={model.projectInfoById}
            hasMoreServerThreads={model.loadMore.hasMoreServerThreads}
            loadingMore={model.loadMore.loadingMore}
            onLoadMore={model.loadMore.handleLoadMore}
            searchKeyDownRef={model.searchKeyDownRef}
            onThreadSelect={onThreadSelect}
          />
        )}
      </div>
    </>
  );
}
