// Regression: "Search all" of the thread list, which shows no factory or
// automation threads, opened the search popup on all of them.
import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { Thread } from '@funny/shared';
import { screen } from '@testing-library/react';

// The rows are virtualized, and without a layout none is drawn.
mock.module('@/components/all-threads/AllThreadsContent', () => ({
  AllThreadsContent: ({ threads }: { threads: Thread[] }) => (
    <ul>
      {threads.map((thread) => (
        <li key={thread.id}>{thread.title}</li>
      ))}
    </ul>
  ),
}));
mock.module('@/components/all-threads/use-automation-filter-options', () => ({
  useAutomationFilterOptions: () => [],
}));

import { ThreadSearchDialog } from '@/components/ThreadSearchDialog';
import { setSourceMembers } from '@/data/threads/list-meta';
import { getThreadsData } from '@/data/threads/store';
import { buildThread } from '@/data/threads/testing';
import { useUIStore } from '@/stores/ui-store';

import { installTestDataLayer } from '../helpers/data-layer-harness';
import { renderWithProviders } from '../helpers/render';

const renderDialog = () => renderWithProviders(<ThreadSearchDialog open onOpenChange={() => {}} />);

describe('ThreadSearchDialog origin filter', () => {
  beforeEach(() => {
    const data = getThreadsData(installTestDataLayer());
    data.importRows([
      buildThread({ id: 'mine', projectId: 'p1', title: 'Mine' }),
      buildThread({ id: 'factory', projectId: 'p1', title: 'Factory run', source: 'factory' }),
      buildThread({ id: 'auto', projectId: 'p1', title: 'Automation run', source: 'automation' }),
    ]);
    setSourceMembers(data.meta, 'project:p1', ['mine', 'factory', 'auto'], 3);
  });

  test("opened from the thread list, it shows only the user's threads", async () => {
    useUIStore.getState().searchThreadsIn('p1');
    renderDialog();
    expect(await screen.findByText('Mine')).toBeInTheDocument();
    expect(screen.queryByText('Factory run')).not.toBeInTheDocument();
    expect(screen.queryByText('Automation run')).not.toBeInTheDocument();
  });

  test('opened with the shortcut after that, it shows every thread', async () => {
    useUIStore.getState().searchThreadsIn('p1');
    useUIStore.getState().setThreadSearchOpen(false);
    // Closed, it forgets the project, also for the grid's own popup.
    expect(useUIStore.getState().threadSearchProjectId).toBeUndefined();
    useUIStore.getState().setThreadSearchOpen(true);
    renderDialog();
    expect(await screen.findByText('Mine')).toBeInTheDocument();
    expect(screen.getByText('Factory run')).toBeInTheDocument();
    expect(screen.getByText('Automation run')).toBeInTheDocument();
  });
});
