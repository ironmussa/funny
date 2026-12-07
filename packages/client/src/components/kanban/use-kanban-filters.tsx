import type { Project, Thread } from '@funny/shared';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';

import { AllThreadsToolbar } from '@/components/all-threads/AllThreadsToolbar';
import { buildAllThreadsSearchParams } from '@/components/all-threads/search-params';
import {
  filterAndSortThreads,
  GIT_STATES,
  THREAD_STATUSES,
  useThreadFilterCounts,
} from '@/components/all-threads/thread-filters';
import { useAllThreadsFilters } from '@/components/all-threads/use-all-threads-filters';
import { useAutomationFilterOptions } from '@/components/all-threads/use-automation-filter-options';
import { useGitStatusMaps } from '@/data/git-status/hooks';
import { useThreadContentSearch } from '@/hooks/use-thread-content-search';

interface KanbanFiltersInput {
  threads: Thread[];
  projects: Project[];
  /** The one project of the project scope, which the project filter changes. */
  projectId: string | null;
  setProjectId: (projectId: string | null, opts?: { search?: URLSearchParams }) => void;
}

const NO_PROJECTS: string[] = [];

/**
 * Every git status of the board's projects, asked only once it is needed: the
 * columns ask for the cards they show, and only filtering by git state, or
 * the counts in that filter's menu, need every thread's status.
 */
function useBoardGitStatusMaps(threads: Thread[], projectId: string | null, filtering: boolean) {
  const [gitMenuOpened, setGitMenuOpened] = useState(false);
  const wholeProjects = useMemo(
    () => (projectId ? [projectId] : [...new Set(threads.map((thread) => thread.projectId))]),
    [projectId, threads],
  );
  const needed = filtering || gitMenuOpened;
  const maps = useGitStatusMaps(needed ? wholeProjects : NO_PROJECTS);
  const openGitMenu = useCallback(() => setGitMenuOpened(true), []);
  return { ...maps, openGitMenu };
}

/**
 * The kanban board's search and filters (the same ones as the thread list,
 * without its order and archived toggle: the board has an Archived column),
 * the threads they keep, and the toolbar that edits them.
 */
export function useKanbanFilters({
  threads,
  projects,
  projectId,
  setProjectId,
}: KanbanFiltersInput) {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useAllThreadsFilters(searchParams, setSearchParams, 'board', {
    id: projectId,
    set: setProjectId,
  });
  const { search, caseSensitive, statusFilter, gitFilter, modeFilter } = filters;
  const { typeFilter, originFilter, automationFilter, sortField, sortDir } = filters;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const { statusByBranch, threadToBranchKey, openGitMenu } = useBoardGitStatusMaps(
    threads,
    projectId,
    gitFilter.size > 0,
  );
  const contentMatches = useThreadContentSearch(search, projectId, caseSensitive);

  const projectNameById = useMemo(
    (): Record<string, string> => Object.fromEntries(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const filtered = useMemo(
    () =>
      filterAndSortThreads({
        allThreads: threads,
        search,
        caseSensitive,
        statusFilter,
        gitFilter,
        modeFilter,
        typeFilter,
        originFilter,
        automationFilter,
        statusByBranch,
        threadToBranchKey,
        projectFilter: projectId,
        projectNameById,
        sortField,
        sortDir,
        contentMatches,
      }),
    [
      threads,
      search,
      caseSensitive,
      statusFilter,
      gitFilter,
      modeFilter,
      typeFilter,
      originFilter,
      automationFilter,
      statusByBranch,
      threadToBranchKey,
      projectId,
      projectNameById,
      sortField,
      sortDir,
      contentMatches,
    ],
  );

  const counts = useThreadFilterCounts(threads, statusByBranch, threadToBranchKey);
  const automationOptions = useAutomationFilterOptions(
    counts.automationCounts,
    automationFilter,
    projectNameById,
  );

  const buildParams = (overrides: Parameters<typeof buildAllThreadsSearchParams>[2]) =>
    buildAllThreadsSearchParams(
      searchParams,
      { projectFilter: projectId, search, caseSensitive },
      overrides,
    );

  const onSearchChange = (value: string) => {
    filters.setSearch(value);
    setSearchParams(buildParams({ search: value }), { replace: true });
  };
  const onCaseSensitiveChange = (value: boolean) => {
    filters.setCaseSensitive(value);
    setSearchParams(buildParams({ cs: value }), { replace: true });
  };
  const onProjectFilterChange = (id: string | null) =>
    setProjectId(id, { search: buildParams({ project: id }) });
  const onResetFilters = () => {
    filters.setSearch('');
    filters.setStatusFilter(new Set());
    filters.setGitFilter(new Set());
    filters.setModeFilter(new Set());
    filters.setTypeFilter(new Set());
    filters.setOriginFilter(new Set());
    filters.setAutomationFilter(new Set());
    const cleared = buildParams({ project: null, search: '', cs: false });
    if (projectId) setProjectId(null, { search: cleared });
    else setSearchParams(cleared, { replace: true });
  };

  const hasActiveFilters =
    [statusFilter, gitFilter, modeFilter, typeFilter, originFilter, automationFilter].some(
      (set) => set.size > 0,
    ) || !!projectId;

  const toolbar = (
    <AllThreadsToolbar
      board
      searchInputRef={searchInputRef}
      search={search}
      onSearchChange={onSearchChange}
      caseSensitive={caseSensitive}
      onCaseSensitiveChange={onCaseSensitiveChange}
      searchKeyDown={() => {}}
      filteredCount={filtered.length}
      totalCount={threads.length}
      searchPlaceholder={
        projectId ? t('allThreads.searchPlaceholder') : t('allThreads.globalSearchPlaceholder')
      }
      projects={projects}
      projectFilter={projectId}
      filteredProjectName={projectId ? projectNameById[projectId] : undefined}
      projectFilterOpen={filters.projectFilterOpen}
      setProjectFilterOpen={filters.setProjectFilterOpen}
      onProjectFilterChange={onProjectFilterChange}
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
      automationOptions={automationOptions}
      automationFilter={automationFilter}
      onAutomationToggle={filters.handleAutomationToggle}
      automationCounts={counts.automationCounts}
      statusCounts={counts.statusCounts}
      gitCounts={counts.gitCounts}
      onGitFilterOpen={openGitMenu}
      threadStatuses={THREAD_STATUSES}
      gitStates={GIT_STATES}
      sortField={sortField}
      setSortField={filters.setSortField}
      sortDir={sortDir}
      setSortDir={filters.setSortDir}
      showArchived={filters.showArchived}
      setShowArchived={filters.setShowArchived}
      hasActiveFilters={hasActiveFilters}
      onResetFilters={onResetFilters}
    />
  );

  return { filtered, toolbar, search, caseSensitive, contentMatches };
}
