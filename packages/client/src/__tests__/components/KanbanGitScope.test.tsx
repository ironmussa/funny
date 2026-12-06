// Regression: the kanban asked every project for the git status of all its
// threads on entry. The whole project is needed only to filter by git state
// and for the counts in that filter's menu.
import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { mockT } from '../helpers/mock-i18n';

const scope = ((): { projectIds: string[] } => ({ projectIds: [] }))();
mock.module('@/data/git-status/hooks', () => ({
  useGitStatusMaps: (wholeProjects: string[]) => {
    scope.projectIds = [...wholeProjects];
    return { statusByBranch: {}, threadToBranchKey: {} };
  },
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
// The Automation filter's options are not what this test reads.
mock.module('@/components/all-threads/use-automation-filter-options', () => ({
  useAutomationFilterOptions: () => [],
}));
mock.module('@/hooks/use-thread-content-search', () => ({
  useThreadContentSearch: () => undefined,
}));

import { useKanbanFilters } from '@/components/kanban/use-kanban-filters';
import { TooltipProvider } from '@/components/ui/tooltip';
import { buildThread } from '@/data/threads/testing';

import { installTestDataLayer } from '../helpers/data-layer-harness';

const threads = [
  buildThread({ id: 't1', projectId: 'p1' }),
  buildThread({ id: 't2', projectId: 'p2' }),
];

function Board() {
  const { toolbar } = useKanbanFilters({
    threads,
    projects: [],
    projectId: null,
    setProjectId: () => {},
  });
  return toolbar;
}

const renderBoard = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <TooltipProvider>
        <Board />
      </TooltipProvider>
    </MemoryRouter>,
  );

describe('kanban git status scope', () => {
  beforeEach(() => {
    installTestDataLayer();
    scope.projectIds = ['stale'];
  });

  test('entering the board asks no project whole', () => {
    renderBoard('/kanban');
    expect(scope.projectIds).toEqual([]);
  });

  test("opening the Git filter's menu asks every project of the board", () => {
    renderBoard('/kanban');
    fireEvent.click(screen.getByTestId('all-threads-git-filter'));
    expect(scope.projectIds.toSorted()).toEqual(['p1', 'p2']);
  });
});
