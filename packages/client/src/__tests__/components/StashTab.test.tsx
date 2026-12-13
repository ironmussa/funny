import { describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { StashTab } from '@/components/review-pane/StashTab';
import { stashBranch, type UseStashStateResult } from '@/hooks/use-stash-state';
import { listRowClassName } from '@/lib/list-row-styles';

import { mockT } from '../helpers/mock-i18n';
import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

function stashState(overrides: Partial<UseStashStateResult> = {}): UseStashStateResult {
  const entries = [{ index: 'stash@{0}', message: 'On main: wip', createdAt: Date.now() }];
  return {
    stashEntries: entries,
    filteredStashEntries: entries,
    otherBranchStashGroups: [],
    selectedStashIndex: null,
    setSelectedStashIndex: vi.fn(),
    selectedStashEntry: null,
    stashFiles: [],
    stashTreeFiles: [],
    stashFilesLoading: false,
    stashListLoading: false,
    stashDialogFile: null,
    stashDialogDiff: null,
    stashDialogDiffLoading: false,
    stashDialogDiffCache: new Map(),
    stashFileSearch: '',
    setStashFileSearch: vi.fn(),
    stashFileSearchCaseSensitive: false,
    setStashFileSearchCaseSensitive: vi.fn(),
    stashPopInProgress: false,
    stashDropInProgress: null,
    handleStashPop: vi.fn(async () => {}),
    executeStashDrop: vi.fn(async () => {}),
    loadStashFileDiff: vi.fn(async () => {}),
    refreshStashList: vi.fn(async () => {}),
    ...overrides,
  };
}

async function renderStash(overrides?: Partial<UseStashStateResult>) {
  const view = renderWithProviders(
    <StashTab
      stash={stashState(overrides)}
      currentBranch="main"
      isAgentRunning={false}
      onRequestDrop={vi.fn()}
    />,
  );
  await flushAsyncUpdates();
  return view;
}

async function openStashMenu(idx: string) {
  fireEvent.click(screen.getByTestId(`stash-menu-${idx}`));
  return screen.findByTestId(`stash-pop-${idx}`);
}

describe('StashTab rows', () => {
  test("use the shared list row; the ⋮ menu takes the date's place on hover", async () => {
    await renderStash();

    const row = screen.getByTestId('stash-entry-0');
    for (const cls of listRowClassName.split(' ')) expect(row).toHaveClass(cls);
    // An icon leads the row; the branch chip follows the title, not pushed to the right.
    const content = screen.getByTestId('stash-icon-0').closest('div') as HTMLElement;
    expect(content).toContainElement(screen.getByTestId('stash-branch-0'));
    expect(screen.getByTestId('stash-branch-0').parentElement).not.toHaveClass('ml-auto');

    // As in the sidebar's thread rows: the date and the ⋮ share one cell, and
    // hovering the row fades the date out and the ⋮ in.
    const trigger = screen.getByTestId('stash-menu-0');
    const cell = trigger.closest('.group\\/swap') as HTMLElement;
    expect(cell).not.toBeNull();
    const time = cell.firstElementChild as HTMLElement;
    expect(time).toHaveClass('group-hover:opacity-0');
    expect(time.textContent?.trim()).toBeTruthy();
    expect(trigger.parentElement).toHaveClass('opacity-0', 'group-hover:opacity-100');
    expect(screen.queryByTestId('stash-pop-0')).not.toBeInTheDocument();

    await openStashMenu('0');
    expect(screen.getByTestId('stash-drop-0')).toBeInTheDocument();
  });

  test('keeps the ⋮ on screen with a spinner while an action works', async () => {
    await renderStash({ stashDropInProgress: '0' });

    const trigger = screen.getByTestId('stash-menu-0');
    expect(trigger.querySelector('.animate-spin')).not.toBeNull();
    expect(trigger.parentElement).toHaveClass('opacity-100!');
  });

  test('pops the latest stash and asks to discard from the menu', async () => {
    const onPop = vi.fn(async () => {});
    const onRequestDrop = vi.fn();
    const stash = stashState({ handleStashPop: onPop });
    renderWithProviders(
      <StashTab
        stash={stash}
        currentBranch="main"
        isAgentRunning={false}
        onRequestDrop={onRequestDrop}
      />,
    );
    await flushAsyncUpdates();

    fireEvent.click(await openStashMenu('0'));
    expect(onPop).toHaveBeenCalledTimes(1);

    await openStashMenu('0');
    fireEvent.click(screen.getByTestId('stash-drop-0'));
    expect(onRequestDrop).toHaveBeenCalledWith('0');
    // A click in the menu does not open the stash's detail.
    expect(stash.setSelectedStashIndex).not.toHaveBeenCalled();
  });

  test('disables both actions while an agent runs', async () => {
    renderWithProviders(
      <StashTab stash={stashState()} currentBranch="main" isAgentRunning onRequestDrop={vi.fn()} />,
    );
    await flushAsyncUpdates();

    const pop = await openStashMenu('0');
    expect(pop).toHaveAttribute('data-disabled');
    expect(screen.getByTestId('stash-drop-0')).toHaveAttribute('data-disabled');
  });
});

describe('StashTab other branches', () => {
  const other = {
    index: 'stash@{0}',
    message: 'WIP on feat/x: abc123 work',
    createdAt: Date.now(),
  };

  test('lists every stash in one list, marking the current branch with a chip', async () => {
    const mine = { index: 'stash@{0}', message: 'On main: wip', createdAt: Date.now() };
    const theirs = { ...other, index: 'stash@{1}' };
    await renderStash({
      stashEntries: [mine, theirs],
      filteredStashEntries: [mine],
      otherBranchStashGroups: [{ branch: 'feat/x', entries: [theirs] }],
    });

    const list = screen.getByTestId('stash-list');
    expect(list).toContainElement(screen.getByTestId('stash-entry-0'));
    expect(list).toContainElement(screen.getByTestId('stash-entry-1'));
    // Each row names its branch; only the checked-out one's chip is outlined.
    expect(screen.getByTestId('stash-branch-0')).toHaveTextContent('main');
    expect(screen.getByTestId('stash-branch-0')).toHaveAttribute('data-highlighted', 'true');
    expect(screen.getByTestId('stash-branch-0')).toHaveTextContent('Current');
    expect(screen.getByTestId('stash-branch-1')).toHaveTextContent('feat/x');
    expect(screen.getByTestId('stash-branch-1')).not.toHaveAttribute('data-highlighted');
    // git's "On <branch>:" prefix is dropped from the title, since the row shows the branch.
    expect(screen.getByTestId('stash-entry-0')).toHaveTextContent('wip');
    expect(screen.getByTestId('stash-entry-0')).not.toHaveTextContent('On main:');
    expect(screen.queryByText('Other branches')).not.toBeInTheDocument();
  });

  test('cannot pop a stash made on another branch, even the latest', async () => {
    const onPop = vi.fn(async () => {});
    await renderStash({
      handleStashPop: onPop,
      stashEntries: [other],
      filteredStashEntries: [],
      otherBranchStashGroups: [{ branch: 'feat/x', entries: [other] }],
    });

    const pop = await openStashMenu('0');
    // The item stays in the menu, disabled, and says why.
    expect(pop).toHaveAttribute('data-disabled');
    expect(pop).toHaveTextContent('Made on feat/x: switch to that branch to pop it');
    fireEvent.click(pop);
    expect(onPop).not.toHaveBeenCalled();
    expect(screen.getByTestId('stash-drop-0')).not.toHaveAttribute('data-disabled');
  });

  test('shows the plain empty state when there are no stashes at all', async () => {
    await renderStash({ stashEntries: [], filteredStashEntries: [] });

    expect(screen.queryByTestId('stash-list')).not.toBeInTheDocument();
    expect(screen.getByText('No stashed changes on main')).toBeInTheDocument();
  });
});

describe('stashBranch', () => {
  test('reads the branch from both stash message forms', async () => {
    expect(stashBranch('On main: wip')).toBe('main');
    expect(stashBranch('WIP on feat/x: abc123 msg')).toBe('feat/x');
    expect(stashBranch('autostash')).toBeNull();
  });
});

describe('StashTab toolbar', () => {
  test('refresh re-reads the stash list and the count shows every stash', async () => {
    const refreshStashList = vi.fn(async () => {});
    await renderStash({ refreshStashList });

    expect(screen.getByTestId('stash-search-count')).toHaveTextContent(
      'review.toolbarCount.stashes:1',
    );
    fireEvent.click(screen.getByTestId('stash-refresh'));
    expect(refreshStashList).toHaveBeenCalledTimes(1);
  });

  test('keeps the toolbar and the search row when there are no stashes', async () => {
    await renderStash({ stashEntries: [], filteredStashEntries: [] });

    // Every tab is toolbar, then search, then content (unified-tool-workbench).
    expect(screen.getByTestId('stash-refresh')).toBeInTheDocument();
    expect(screen.getByTestId('stash-search-input')).toBeInTheDocument();
  });

  test('disables refresh while the list loads', async () => {
    await renderStash({ stashListLoading: true });
    expect(screen.getByTestId('stash-refresh')).toBeDisabled();
  });
});

describe('StashTab filter', () => {
  const here = { index: 'stash@{0}', message: 'On main: fix login', createdAt: Date.now() };
  const other = { index: 'stash@{1}', message: 'On dev: tidy docs', createdAt: Date.now() };
  const filterState = {
    stashEntries: [here, other],
    filteredStashEntries: [here],
    otherBranchStashGroups: [{ branch: 'dev', entries: [other] }],
  };

  test('keeps the stashes whose message or branch matches and marks the match', async () => {
    await renderStash(filterState);
    const input = screen.getByTestId('stash-search-input');

    fireEvent.change(input, { target: { value: 'LOGIN' } });
    expect(screen.getByTestId('stash-entry-0').querySelector('mark')).toHaveTextContent('login');
    expect(screen.queryByTestId('stash-entry-1')).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'dev' } });
    expect(screen.queryByTestId('stash-entry-0')).not.toBeInTheDocument();
    expect(screen.getByTestId('stash-branch-1').querySelector('mark')).toHaveTextContent('dev');

    fireEvent.change(input, { target: { value: 'nothing-like-this' } });
    expect(screen.getByTestId('stash-no-match')).toBeInTheDocument();
  });
});
