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
import { useThreadContentSearchState } from '@/hooks/use-thread-content-search';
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
 * Fetch threads including archived when either the archived toggle is on OR
 * we're in board view (the Kanban "Archived" column needs them loaded to be
 * populated). Initial loads elsewhere use includeArchived=false; this tops the
 * buckets up, and replaceProjectThreads keeps archived resident across later
 * non-archived refreshes.
 */
function useLoadArchivedThreads({
  showArchived,
  viewMode,
  projectFilter,
  projects,
}: {
  showArchived: boolean;
  viewMode: 'list' | 'board';
  projectFilter: string | null;
  projects: ReadonlyArray<{ id: string }>;
}) {
  useEffect(() => {
    if (!showArchived && viewMode !== 'board') return;
    const targets = projectFilter ? [projectFilter] : projects.map((p) => p.id);
    for (const pid of targets) {
      useThreadStore.getState().loadThreadsForProject(pid, true);
    }
  }, [showArchived, viewMode, projectFilter, projects]);
}

/**
 * The threads the search runs over: the board always includes archived ones
 * (its archived column); the list only when "show archived" is on.
 */
function useVisibleThreads<T extends { archived?: boolean }>(
  threads: T[],
  showArchived: boolean,
  viewMode: 'list' | 'board',
): T[] {
  return useMemo(
    () => (viewMode === 'board' || showArchived ? threads : threads.filter((t) => !t.archived)),
    [threads, showArchived, viewMode],
  );
}

/** The loaded threads and projects the search reads, with git state for every loaded thread. */
function useThreadSearchSources() {
  const threadsByProject = useThreadsByProject();
  const threadTotalByProject = useProjectListTotals();
  const loadMoreThreads = useThreadStore((s) => s.loadMoreThreads);
  const projects = useProjects();
  // Filters and sorts by git state across every loaded thread.
  useGitStatusScope({ all: true, projectIds: Object.keys(threadsByProject) });
  return { threadsByProject, threadTotalByProject, loadMoreThreads, projects };
}

/** The project the filter names, or null when it names none. */
function findProject<P extends { id: string }>(projects: P[], id: string | null): P | null {
  return id ? (projects.find((p) => p.id === id) ?? null) : null;
}

/** Whether the type filter keeps only scratch threads. */
const isScratchOnly = (types: ReadonlySet<string>): boolean =>
  types.size === 1 && types.has('scratch');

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
  const { threadsByProject, threadTotalByProject, loadMoreThreads, projects } =
    useThreadSearchSources();
  const { statusByBranch, threadToBranchKey } = useGitStatusMaps();

  const filters = useAllThreadsFilters(searchParams, setSearchParams, viewMode, {
    id: scope.projectId,
    set: scope.setProjectId,
  });
  const { projectFilter, search, caseSensitive, statusFilter, gitFilter, modeFilter } = filters;
  const { typeFilter, originFilter, automationFilter, showArchived, sortField, sortDir } = filters;

  const buildSearchParams = (overrides?: SearchParamOverrides) =>
    buildAllThreadsSearchParams(searchParams, { projectFilter, search, caseSensitive }, overrides);

  const filteredProject = findProject(projects, projectFilter);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchKeyDownRef = useRef<((e: React.KeyboardEvent) => void) | null>(null);

  useLoadArchivedThreads({ showArchived, viewMode, projectFilter, projects });

  // The server answers a search with its matching rows too, so the list shows
  // them without paging in every thread (which made the list's Loading row blink).
  const searchActive = search.trim() !== '';
  const { contentMatches, searching } = useThreadContentSearchState(
    search,
    projectFilter,
    caseSensitive,
    { showRows: true },
  );
  const { projectInfoById, projectNameById } = useProjectMaps(projects);

  // Rows come from a live query over the threads collection: one project's
  // list, or every loaded project plus scratch.
  // Several picked projects narrow the list too; the filter above shows one or none.
  const storeThreads = useLoadedThreadsIn(scope.projectIds, { includeSearch: searchActive });

  // Check if any relevant project has more threads on the server than loaded
  const scratchOnlyFilter = isScratchOnly(typeFilter);
  const loadMore = useLoadMoreServerThreads({
    scratchOnlyFilter,
    projectFilter,
    projects,
    threadsByProject,
    totalsByProject: threadTotalByProject,
    loadMoreThreads,
    showArchived,
    searchActive,
  });

  const allThreads = useVisibleThreads(storeThreads, showArchived, viewMode);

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
    searching,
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
