import { useEffect, useMemo, useRef } from 'react';
import type { SetURLSearchParams } from 'react-router-dom';

import {
  buildAllThreadsSearchParams,
  type SearchParamOverrides,
} from '@/components/all-threads/search-params';
import {
  filterAndSortThreads,
  useThreadFilterCounts,
} from '@/components/all-threads/thread-filters';
import { useAllThreadsFilters } from '@/components/all-threads/use-all-threads-filters';
import { useAutomationFilterOptions } from '@/components/all-threads/use-automation-filter-options';
import { useLoadMoreServerThreads } from '@/components/all-threads/use-load-more-server-threads';
import { useGitStatusMaps } from '@/data/git-status/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useLoadedThreadsIn, useProjectListTotals } from '@/data/threads/hooks';
import { useGitStatusScope } from '@/hooks/use-git-status-scope';
import { useThreadContentSearch } from '@/hooks/use-thread-content-search';
import { useThreadsByProject } from '@/lib/thread-selectors';
import { useThreadStore } from '@/stores/thread-store';

/** The projects the thread search is narrowed to, and how to change the one picked. */
export interface ThreadSearchScope {
  projectId: string | null;
  projectIds: readonly string[];
  setProjectId: (projectId: string | null, options?: { search?: URLSearchParams }) => void;
}

interface ThreadSearchInput {
  /** Where the search and the filters are kept: the page URL (`/list`) or a dialog's own state. */
  searchParams: URLSearchParams;
  setSearchParams: SetURLSearchParams;
  viewMode: 'list' | 'board';
  scope: ThreadSearchScope;
}

/**
 * The state of the thread search (text, filters, sort, the filtered rows):
 * the one behind the `/list` page and the Ctrl+Shift+L popup.
 */
export function useThreadSearch({
  searchParams,
  setSearchParams,
  viewMode,
  scope,
}: ThreadSearchInput) {
  const threadsByProject = useThreadsByProject();
  const threadTotalByProject = useProjectListTotals();
  const loadMoreThreads = useThreadStore((s) => s.loadMoreThreads);
  const projects = useProjects();
  const { statusByBranch, threadToBranchKey } = useGitStatusMaps();
  // Filters and sorts by git state across every loaded thread.
  useGitStatusScope({ all: true, projectIds: Object.keys(threadsByProject) });

  const filters = useAllThreadsFilters(searchParams, setSearchParams, viewMode, {
    id: scope.projectId,
    set: scope.setProjectId,
  });
  const { projectFilter, search, caseSensitive, statusFilter, gitFilter, modeFilter } = filters;
  const { typeFilter, originFilter, automationFilter, showArchived, sortField, sortDir } = filters;

  const buildSearchParams = (overrides?: SearchParamOverrides) =>
    buildAllThreadsSearchParams(searchParams, { projectFilter, search, caseSensitive }, overrides);

  const filteredProject = projectFilter ? projects.find((p) => p.id === projectFilter) : null;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchKeyDownRef = useRef<((e: React.KeyboardEvent) => void) | null>(null);

  // Fetch threads including archived when either the archived toggle is on OR
  // we're in board view (the Kanban "Archived" column needs them loaded to be
  // populated). Initial loads elsewhere use includeArchived=false; this tops
  // the buckets up, and replaceProjectThreads keeps archived resident across
  // later non-archived refreshes.
  useEffect(() => {
    if (!showArchived && viewMode !== 'board') return;
    const targets = projectFilter ? [projectFilter] : projects.map((p) => p.id);
    for (const pid of targets) {
      useThreadStore.getState().loadThreadsForProject(pid, true);
    }
  }, [showArchived, viewMode, projectFilter, projects]);

  const contentMatches = useThreadContentSearch(search, projectFilter, caseSensitive);
  const { projectInfoById, projectNameById } = useProjectMaps(projects);

  // Rows come from a live query over the threads collection: one project's
  // list, or every loaded project plus scratch.
  // Several picked projects narrow the list too; the filter above shows one or none.
  const storeThreads = useLoadedThreadsIn(scope.projectIds);

  // Check if any relevant project has more threads on the server than loaded
  const scratchOnlyFilter = typeFilter.size === 1 && typeFilter.has('scratch');
  const loadMore = useLoadMoreServerThreads({
    scratchOnlyFilter,
    projectFilter,
    projects,
    threadsByProject,
    totalsByProject: threadTotalByProject,
    loadMoreThreads,
    showArchived,
  });

  const allThreads = useMemo(() => {
    // Board view always includes archived (they appear in the archived column)
    if (viewMode === 'board') return storeThreads;
    // List view: filter out archived unless showArchived is toggled on
    if (showArchived) return storeThreads;
    return storeThreads.filter((t) => !t.archived);
  }, [storeThreads, showArchived, viewMode]);

  const filtered = useMemo(
    () =>
      filterAndSortThreads({
        allThreads,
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
        projectFilter,
        projectNameById,
        sortField,
        sortDir,
        contentMatches,
      }),
    [
      allThreads,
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
      projectFilter,
      projectNameById,
      sortField,
      sortDir,
      contentMatches,
    ],
  );

  const counts = useThreadFilterCounts(allThreads, statusByBranch, threadToBranchKey);
  const automationOptions = useAutomationFilterOptions(
    counts.automationCounts,
    automationFilter,
    projectNameById,
  );

  return {
    filters,
    projects,
    filteredProject,
    projectInfoById,
    searchInputRef,
    searchKeyDownRef,
    contentMatches,
    scratchOnlyFilter,
    loadMore,
    allThreads,
    filtered,
    counts,
    automationOptions,
    viewMode,
    scope,
    buildSearchParams,
    setSearchParams,
  };
}

export type ThreadSearchModel = ReturnType<typeof useThreadSearch>;

function useProjectMaps(projects: ReturnType<typeof useProjects>) {
  const projectInfoById = useMemo(() => {
    const map: Record<string, { name: string; path: string; color?: string }> = {};
    for (const p of projects) map[p.id] = { name: p.name, path: p.path, color: p.color };
    return map;
  }, [projects]);
  const projectNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of projects) map[p.id] = p.name;
    return map;
  }, [projects]);
  return { projectInfoById, projectNameById };
}
