// Regression: opening the thread search asked every project for the git status
// of all its threads. Only the Git filter and its menu's counts need them.
import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { act, renderHook } from '@testing-library/react';

const scope = ((): { projectIds: string[] } => ({ projectIds: [] }))();
mock.module('@/data/git-status/hooks', () => ({
  useGitStatusMaps: (wholeProjects: string[]) => {
    scope.projectIds = [...wholeProjects];
    return { statusByBranch: {}, threadToBranchKey: {} };
  },
}));
mock.module('@/components/all-threads/use-automation-filter-options', () => ({
  useAutomationFilterOptions: () => [],
}));
mock.module('@/hooks/use-thread-content-search', () => ({
  useThreadContentSearchState: () => ({ contentMatches: new Map(), searching: false }),
}));

import { useThreadSearch } from '@/components/all-threads/use-thread-search';
import { setSourceMembers } from '@/data/threads/list-meta';
import { getThreadsData } from '@/data/threads/store';
import { buildThread } from '@/data/threads/testing';

import { installTestDataLayer } from '../helpers/data-layer-harness';

/** One object for every render, as the page and the popup keep theirs. */
const input: Parameters<typeof useThreadSearch>[0] = {
  searchParams: new URLSearchParams(),
  setSearchParams: () => {},
  viewMode: 'list',
  scope: { projectId: null, projectIds: [], setProjectId: () => {} },
};
const renderSearch = () => renderHook(() => useThreadSearch(input));

describe('thread search git status scope', () => {
  beforeEach(() => {
    const data = getThreadsData(installTestDataLayer());
    data.importRows([
      buildThread({ id: 't1', projectId: 'p1' }),
      buildThread({ id: 't2', projectId: 'p2' }),
    ]);
    setSourceMembers(data.meta, 'project:p1', ['t1'], 1);
    setSourceMembers(data.meta, 'project:p2', ['t2'], 1);
    scope.projectIds = ['stale'];
  });

  test('opening the search asks no project whole', () => {
    renderSearch();
    expect(scope.projectIds).toEqual([]);
  });

  test("opening the Git filter's menu asks every loaded project", () => {
    const { result } = renderSearch();
    act(() => result.current.openGitMenu());
    expect(scope.projectIds.toSorted()).toEqual(['p1', 'p2']);
  });
});
