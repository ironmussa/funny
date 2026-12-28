import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { DiffSummaryResponse } from '@funny/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';

import { ReviewPane } from '@/components/ReviewPane';
import { buildThread, buildThreadWithMessages, withThreadIndex } from '@/data/threads/testing';
import { clientComposition } from '@/platform/client-composition';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { mockT } from '../helpers/mock-i18n';
import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

// The assembled pane, from the server's answers to what is on screen. Its parts
// have their own tests (`ChangesFilesPanel.rows`, `CommitDraftDialog`,
// `use-diff-data`, `use-review-state`), so only the network is replaced here.

// One object for every render: callbacks of the pane depend on `t`.
const translation = { t: mockT, i18n: { language: 'en' } };
mock.module('react-i18next', () => ({
  useTranslation: () => translation,
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

// jsdom has no layout, so the real virtualizer would render no row.
mock.module('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 28,
        size: 28,
      })),
    getTotalSize: () => count * 28,
    measureElement: () => {},
    measure: () => {},
    scrollToIndex: () => {},
  }),
}));

const NO_CHANGES: DiffSummaryResponse = { files: [], total: 0, truncated: false };
const TWO_FILES: DiffSummaryResponse = {
  files: [
    { path: 'src/index.ts', status: 'modified', staged: false },
    { path: 'src/utils.ts', status: 'added', staged: false },
  ],
  total: 2,
  truncated: false,
};

/** Answers the summary of thread `t1`, and 404 for the rest the pane asks for. */
function serveSummary(summary: DiffSummaryResponse) {
  vi.spyOn(clientComposition.platform.transport, 'request').mockImplementation(async ({ url }) => {
    const found = url.includes('/git/t1/diff/summary');
    return {
      status: found ? 200 : 404,
      ok: found,
      headers: { 'content-type': 'application/json' },
      text: async () => JSON.stringify(found ? summary : { error: 'not served by this test' }),
    };
  });
}

/** The pane follows the thread the URL names, not the store's last opened one. */
function renderPane() {
  return renderWithProviders(<ReviewPane />, { route: '/projects/p1/threads/t1' });
}

beforeEach(() => {
  installTestDataLayer();
  const thread = {
    id: 't1',
    projectId: 'p1',
    status: 'completed',
    branch: 'feature/test',
    mode: 'worktree',
    baseBranch: 'main',
    worktreePath: '/tmp/worktrees/feature-test',
  } as const;
  useProjectStore.setState({ selectedProjectId: 'p1' });
  useThreadStore.setState(
    withThreadIndex({
      selectedThreadId: 't1',
      activeThread: buildThreadWithMessages(thread),
      threadsById: { t1: buildThread(thread) },
      threadIdsByProject: { p1: ['t1'] },
    }),
  );
  useUIStore.setState({ openPanels: { right: 'review' }, reviewSubTab: 'changes' });
});

afterEach(async () => {
  await flushAsyncUpdates();
  vi.restoreAllMocks();
  resetTestDataLayer();
});

describe('ReviewPane', () => {
  test('says there are no changes when the summary is empty', async () => {
    serveSummary(NO_CHANGES);
    renderPane();

    expect(await screen.findByText('review.noChanges')).toBeInTheDocument();
    expect(screen.queryByTestId('review-commit-open')).toBeNull();
  });

  test('lists the files of the summary, all selected, and counts a deselected one out', async () => {
    serveSummary(TWO_FILES);
    renderPane();

    const modified = await screen.findByRole('button', { name: 'Open diff for src/index.ts' });
    expect(modified).toHaveTextContent(/index\.ts.*M$/);
    const added = screen.getByRole('button', { name: 'Open diff for src/utils.ts' });
    expect(added).toHaveTextContent(/utils\.ts.*A$/);
    expect(screen.getByText(/2\/2 selected/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('review-file-checkbox-src/index.ts'));

    expect(await screen.findByText(/1\/2 selected/)).toBeInTheDocument();
  });

  test('opens the commit draft with its title, body and actions', async () => {
    serveSummary(TWO_FILES);
    renderPane();

    fireEvent.click(await screen.findByTestId('review-commit-open'));

    expect(await screen.findByTestId('review-commit-title')).toBeInTheDocument();
    expect(screen.getByTestId('review-commit-body')).toBeInTheDocument();
    expect(screen.getByTestId('review-action-commit')).toHaveTextContent('Commit');
    expect(screen.getByTestId('review-action-commit-push')).toHaveTextContent('Commit & Push');
  });

  test('switches tabs from its header', async () => {
    serveSummary(NO_CHANGES);
    renderPane();
    await screen.findByText('review.noChanges');
    expect(screen.getByTestId('review-tab-changes')).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByTestId('review-tab-stash'));

    await waitFor(() =>
      expect(screen.getByTestId('review-tab-stash')).toHaveAttribute('aria-selected', 'true'),
    );
    expect(screen.getByTestId('review-tab-changes')).toHaveAttribute('aria-selected', 'false');
  });

  test('closes from its header', async () => {
    serveSummary(NO_CHANGES);
    renderPane();
    await screen.findByText('review.noChanges');

    fireEvent.click(screen.getByTestId('review-close'));

    expect(useUIStore.getState().openPanels.right).toBeUndefined();
  });
});
