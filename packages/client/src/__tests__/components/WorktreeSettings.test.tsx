import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';
import { MemoryRouter } from 'react-router-dom';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { mockT } from '../helpers/mock-i18n';

const mockListWorktrees = (() => vi.fn())();
const mockListBranches = (() => vi.fn())();
const mockOpenDirectory = (() => vi.fn())();

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/lib/api', () => ({
  api: {
    listBranches: mockListBranches,
    openDirectory: mockOpenDirectory,
  },
}));

mock.module('@/lib/api/worktrees', () => ({
  worktreesApi: { listWorktrees: mockListWorktrees },
}));

// The list asks for the git status of the threads it shows.
const getGitStatuses = (() => vi.fn(() => okAsync({ statuses: [] })))();
const actualLibApiGit = { ...(await import('@/lib/api/git')) };
mock.module('@/lib/api/git', () => ({
  ...actualLibApiGit,
  gitApi: { ...actualLibApiGit.gitApi, getGitStatuses: getGitStatuses },
}));

import { TooltipProvider } from '@/components/ui/tooltip';
import { WorktreeSettings } from '@/components/WorktreeSettings';
import { seedGitStatus } from '@/data/git/testing';
import { seedProjects } from '@/data/projects/testing';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { useProjectStore } from '@/stores/project-store';

const main = { path: '/repo', branch: 'master', commit: 'aaaaaaa', isMain: true };
const feature = {
  path: '/repo/.worktrees/feature-x',
  branch: 'feature-x',
  commit: 'bbbbbbb',
  isMain: false,
};

function renderSettings(props: { visible?: boolean } = {}) {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <WorktreeSettings projectId="p1" {...props} />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

describe('WorktreeSettings refresh', () => {
  afterEach(() => resetTestDataLayer());
  beforeEach(() => {
    installTestDataLayer();
    useProjectStore.setState({ selectedProjectId: 'p1' });
    // SAFETY: WorktreeSettings reads only `id` from the project row; the rest of
    // the row is irrelevant to the worktree list under test.
    seedProjects([{ id: 'p1', path: '/repo' } as never]);
    seedProjectThreads({ p1: [] });
    mockListWorktrees.mockReset();
    mockListBranches.mockReset();
    mockListBranches.mockReturnValue(okAsync({ branches: ['master'], defaultBranch: 'master' }));
  });

  test('asks for nothing while its tab is hidden, and loads once shown (unified-tool-workbench)', async () => {
    mockListWorktrees.mockReturnValue(okAsync([]));
    const { rerender } = renderSettings({ visible: false });
    await act(async () => {});
    expect(mockListWorktrees).not.toHaveBeenCalled();
    rerender(
      <MemoryRouter>
        <TooltipProvider>
          <WorktreeSettings projectId="p1" visible />
        </TooltipProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(mockListWorktrees).toHaveBeenCalledTimes(1));
  });

  test('re-reads the worktrees and branches and shows one created outside funny', async () => {
    mockListWorktrees.mockReturnValueOnce(okAsync([main]));
    renderSettings();
    await waitFor(() => expect(screen.getByText('master')).toBeInTheDocument());
    expect(screen.queryByText('feature-x')).not.toBeInTheDocument();

    mockListWorktrees.mockReturnValueOnce(okAsync([main, feature]));
    fireEvent.click(screen.getByTestId('worktree-settings-refresh'));

    await waitFor(() => expect(screen.getByText('feature-x')).toBeInTheDocument());
    expect(mockListWorktrees).toHaveBeenCalledTimes(2);
    expect(mockListBranches).toHaveBeenCalledTimes(2);
  });

  test('a worktree with no thread shows when it was created, swapping with its ⋮ on hover', async () => {
    mockListWorktrees.mockReturnValueOnce(
      okAsync([main, { ...feature, createdAtMs: Date.now() - 3 * 24 * 60 * 60 * 1000 }]),
    );
    renderSettings();

    const trigger = await screen.findByTestId('worktree-menu-feature-x');
    const cell = trigger.closest('.group\\/swap') as HTMLElement;
    expect(cell).not.toBeNull();
    expect(cell.firstElementChild).toHaveClass('group-hover:opacity-0');
    expect(cell.firstElementChild?.textContent?.trim()).toBeTruthy();
    // The main checkout has no creation date: its ⋮ only shows on hover.
    expect(screen.getByTestId('worktree-menu-master').closest('.group\\/swap')).toBeNull();
  });

  test("a worktree with a thread shows when it ended, and not the thread's title", async () => {
    seedProjects([{ id: 'p1', path: '/repo', name: 'funny', color: '#3b82f6' } as never]);
    const hour = 60 * 60 * 1000;
    seedProjectThreads({
      p1: [
        buildThread({
          id: 'wt-thread',
          title: 'Work on feature x',
          mode: 'worktree',
          branch: 'feature-x',
          worktreePath: feature.path,
          createdAt: new Date(Date.now() - 72 * hour).toISOString(),
          completedAt: new Date(Date.now() - 2 * hour).toISOString(),
        }),
      ],
    });
    mockListWorktrees.mockReturnValueOnce(okAsync([main, feature]));
    renderSettings();

    const row = await screen.findByTestId('worktree-row-feature-x');
    expect(row).toContainElement(screen.getByTestId('worktree-thread-wt-thread'));
    expect(row).not.toHaveTextContent('Work on feature x');
    // The date is when the thread ended (hours ago), not when it was created
    // (days ago). The exact hour is not asserted: the shared minute tick may lag.
    expect(row).toHaveTextContent(/time\.hours:/);
    expect(row).not.toHaveTextContent(/time\.days:/);
  });

  test('several threads show as one count, whose menu lists them, and commits to push are not shown', async () => {
    const thread = (id: string) =>
      buildThread({
        id,
        title: `Work of ${id}`,
        mode: 'worktree',
        branch: 'feature-x',
        worktreePath: feature.path,
      });
    const [one, two] = [thread('wt-one'), thread('wt-two')];
    seedProjectThreads({ p1: [one, two] });
    seedGitStatus([
      [
        one,
        {
          state: 'unpushed',
          dirtyFileCount: 0,
          unpushedCommitCount: 5,
          unpulledCommitCount: 0,
          hasRemoteBranch: true,
          isMergedIntoBase: false,
          linesAdded: 0,
          linesDeleted: 0,
        },
      ],
    ]);
    mockListWorktrees.mockReturnValueOnce(okAsync([main, feature]));
    renderSettings();

    const widget = await screen.findByTestId('worktree-threads-feature-x');
    expect(widget).toHaveTextContent('2');
    expect(screen.getByTestId('worktree-row-feature-x')).not.toHaveTextContent('5');
    expect(screen.queryByTestId('thread-git-sync-wt-one')).not.toBeInTheDocument();

    fireEvent.click(widget);
    expect(await screen.findByTestId('worktree-thread-wt-one')).toHaveTextContent('Work of wt-one');
    expect(screen.getByTestId('worktree-thread-wt-two')).toHaveTextContent('Work of wt-two');
  });

  test('a failed load shows the error in place of the list, not as a banner', async () => {
    mockListWorktrees.mockReturnValueOnce(
      errAsync({ message: 'No runner connected. Check that your runner is online.' }),
    );
    mockListBranches.mockReturnValueOnce(errAsync({ message: 'No runner connected.' }));
    renderSettings();

    const state = await screen.findByTestId('worktree-settings-load-error');
    expect(state).toHaveTextContent('Could not load worktrees');
    expect(state).toHaveTextContent('No runner connected. Check that your runner is online.');
    expect(screen.queryByTestId('worktree-settings-empty')).not.toBeInTheDocument();
    // The branch list failing too does not add a second message.
    expect(screen.getAllByText(/No runner connected/)).toHaveLength(1);
  });

  test('the ⋮ menu opens a worktree in the system file manager', async () => {
    mockListWorktrees.mockReturnValueOnce(okAsync([main, feature]));
    mockOpenDirectory.mockReturnValue(okAsync({ ok: true }));
    renderSettings();

    fireEvent.click(await screen.findByTestId('worktree-menu-feature-x'));
    const open = await screen.findByTestId('worktree-open-directory-feature-x');
    expect(screen.getByTestId('worktree-delete-feature-x')).toBeInTheDocument();
    // The path is in neither the row nor the menu (the row's tooltip carries it).
    expect(screen.queryByText('/repo/.worktrees/feature-x')).not.toBeInTheDocument();
    fireEvent.click(open);

    expect(mockOpenDirectory).toHaveBeenCalledWith({ path: '/repo/.worktrees/feature-x' });
  });

  test('keeps the list on screen while refreshing', async () => {
    mockListWorktrees.mockReturnValueOnce(okAsync([main]));
    renderSettings();
    await waitFor(() => expect(screen.getByText('master')).toBeInTheDocument());

    // A refresh that never answers: the list stays, no full-pane loading state.
    mockListWorktrees.mockReturnValueOnce(new Promise(() => {}));
    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-settings-refresh'));
    });

    expect(screen.getByText('master')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-settings-loading')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-settings-refresh')).toBeDisabled();
  });

  test('puts refresh then create on the toolbar, and the count beside the search', async () => {
    mockListWorktrees.mockReturnValueOnce(okAsync([main, feature]));
    renderSettings();
    await waitFor(() =>
      expect(screen.getByTestId('worktree-settings-search-count')).toHaveTextContent(
        'review.toolbarCount.worktrees:2',
      ),
    );

    const toolbar = screen.getByTestId('worktree-settings-create').parentElement!;
    expect([...toolbar.children].map((el) => el.getAttribute('data-testid'))).toEqual([
      'worktree-settings-refresh',
      'worktree-settings-create',
    ]);
    expect(toolbar).not.toContainElement(screen.getByTestId('worktree-settings-search-count'));
  });

  test('the filter keeps the worktrees whose branch matches, and says when none does', async () => {
    mockListWorktrees.mockReturnValueOnce(okAsync([main, feature]));
    renderSettings();
    const input = await screen.findByTestId('worktree-settings-search-input');

    fireEvent.change(input, { target: { value: 'FEATURE' } });
    expect(screen.getByTestId('worktree-row-feature-x')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-branch-feature-x').querySelector('mark')).toHaveTextContent(
      'feature',
    );
    expect(screen.queryByTestId('worktree-row-master')).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'nothing-like-this' } });
    expect(screen.getByTestId('worktree-settings-no-match')).toBeInTheDocument();
  });
});
