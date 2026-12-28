import { describe, expect, mock, setDefaultTimeout, test, vi } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { GraphCommitRow, type GraphCommitRowProps } from '@/components/commit-graph/GraphCommitRow';
import type { BranchUncommittedStatsDTO } from '@/lib/api/git';

import { renderWithProviders } from '../helpers/render';

// A first render loads the commit graph's modules cold; on a loaded machine it ran past 5 s.
setDefaultTimeout(60_000);

const entry: GraphEntry = {
  hash: 'abc1234567',
  shortHash: 'abc1234',
  author: 'Dev',
  authorEmail: 'dev@example.com',
  authoredAt: 0,
  committer: 'Dev',
  committerEmail: 'dev@example.com',
  committedAt: '2026-12-17T00:00:00.000Z',
  message: 'feat: shared base',
  body: '',
  parentHashes: [],
  refs: [
    { name: 'feat/9-repeatable-turn', kind: 'local' },
    { name: 'feat/8-gate', kind: 'local' },
  ],
  headBranch: null,
};

const stats = (branch: string, files: number): BranchUncommittedStatsDTO => ({
  branch,
  worktreePath: `/worktrees/${branch}`,
  isCurrent: false,
  filesChanged: files,
  linesAdded: 10 * files,
  linesDeleted: files,
});

function renderRow(over: Partial<GraphCommitRowProps>) {
  const props: GraphCommitRowProps = {
    entry,
    graphRow: { commitLane: 0, nodeColor: 0, segments: [] },
    laneCount: 1,
    gutterWidth: 20,
    graphViewportWidth: 20,
    graphScrollLeft: 0,
    selected: false,
    avatarUrl: undefined,
    committerAvatarUrl: undefined,
    githubBrowseBaseUrl: null,
    effectiveThreadId: undefined,
    projectModeId: null,
    onAfterAction: vi.fn(),
    onCreateThreadFromBranch: null,
    branchSummaryByName: new Map(),
    branchUncommittedStats: new Map([
      ['feat/9-repeatable-turn', stats('feat/9-repeatable-turn', 11)],
      ['feat/8-gate', stats('feat/8-gate', 12)],
    ]),
    onPushBranch: vi.fn(),
    onPullCurrentBranch: vi.fn(),
    rebaseEvents: [],
    onSelectRebaseEvent: vi.fn(),
    forkedFromRefLabel: null,
    parentLabel: null,
    branchColorByLabel: new Map(),
    unpushed: false,
    unpulled: false,
    searchQuery: '',
    threadBranch: null,
    defaultBranch: null,
    transform: 0,
    rowHeight: 60,
    onSelect: vi.fn(),
    ...over,
  };
  // The row merges its own and the shared props; the full set covers both.
  renderWithProviders(<GraphCommitRow row={props} shared={props} />);
  return props;
}

describe('GraphCommitRow: the uncommitted stats beside each branch of a commit', () => {
  // Regression: every ref line of a commit is inside its row, and the stats did
  // not stop the click, so each branch's stats opened the same commit.
  test('a click opens the uncommitted dialog for its own branch, not the commit', () => {
    const onSelect = mock(() => {});
    const onFocusBranch = mock((_branch: string) => {});
    const onSelectUncommittedBranch = mock((_stats: BranchUncommittedStatsDTO) => {});
    renderRow({ onSelect, onFocusBranch, onSelectUncommittedBranch });

    fireEvent.click(screen.getByTestId('graph-branch-uncommitted-stats-feat/8-gate'));
    fireEvent.click(screen.getByTestId('graph-branch-uncommitted-stats-feat/9-repeatable-turn'));

    expect(onSelect).not.toHaveBeenCalled();
    expect(onFocusBranch).not.toHaveBeenCalled();
    expect(onSelectUncommittedBranch.mock.calls.map(([s]) => s.branch)).toEqual([
      'feat/8-gate',
      'feat/9-repeatable-turn',
    ]);
  });

  test('clicking uncommitted stats on the current checkout opens the uncommitted dialog instead of the commit', () => {
    const onSelect = mock(() => {});
    const onFocusBranch = mock((_branch: string) => {});
    const onSelectUncommittedBranch = mock((_stats: BranchUncommittedStatsDTO) => {});
    const currentStats = { ...stats('feat/9-repeatable-turn', 7), isCurrent: true };
    renderRow({
      onSelect,
      onFocusBranch,
      onSelectUncommittedBranch,
      branchUncommittedStats: new Map([['feat/9-repeatable-turn', currentStats]]),
    });

    fireEvent.click(screen.getByTestId('graph-branch-uncommitted-stats-feat/9-repeatable-turn'));

    expect(onSelect).not.toHaveBeenCalled();
    expect(onFocusBranch).not.toHaveBeenCalled();
    expect(onSelectUncommittedBranch.mock.calls).toEqual([[currentStats]]);
  });

  test('clicking anywhere on the ref line of a dirty branch opens the uncommitted dialog instead of the commit', () => {
    const onSelect = mock(() => {});
    const onFocusBranch = mock((_branch: string) => {});
    const onSelectUncommittedBranch = mock((_stats: BranchUncommittedStatsDTO) => {});
    const currentStats = { ...stats('feat/9-repeatable-turn', 7), isCurrent: true };
    renderRow({
      onSelect,
      onFocusBranch,
      onSelectUncommittedBranch,
      branchUncommittedStats: new Map([['feat/9-repeatable-turn', currentStats]]),
    });

    fireEvent.click(screen.getByTestId('graph-ref-line-feat/9-repeatable-turn'));

    expect(onSelect).not.toHaveBeenCalled();
    expect(onFocusBranch).not.toHaveBeenCalled();
    expect(onSelectUncommittedBranch.mock.calls).toEqual([[currentStats]]);
  });

  test('the PR, uncommitted and not pushed stats of a branch share one chip', () => {
    const pullRequest = { number: 7, state: 'OPEN' as const, url: 'https://github.com/o/r/pull/7' };
    renderRow({
      entry: { ...entry, refs: [{ ...entry.refs[0]!, pullRequest }] },
      unpushed: true,
      unpushedCount: 3,
    });

    const chip = screen.getByTestId('graph-ref-stats-feat/9-repeatable-turn');
    expect(chip.textContent).toBe('#711·+110-113');
    expect(chip.querySelectorAll('[data-slot=badge]')).toHaveLength(0);
  });

  test('a squash merge and its not pushed count share one chip on the title line', () => {
    renderRow({
      entry: {
        ...entry,
        refs: [],
        squash: { pullRequest: 12, title: 'feat: shared base', commits: ['one', 'two'] },
      },
      unpushed: true,
    });

    expect(screen.getByTestId('graph-commit-stats-abc1234').textContent).toBe('#12· 21');
  });

  // The hover follows the click: a line that opens its own changes lights up by
  // itself, and the commit's highlight does not cover the branch lines.
  test('only a branch line with its own click is marked for its own hover', () => {
    renderRow({
      onSelectUncommittedBranch: mock((_stats: BranchUncommittedStatsDTO) => {}),
      branchUncommittedStats: new Map([['feat/8-gate', stats('feat/8-gate', 12)]]),
    });

    expect(screen.getByTestId('graph-ref-line-feat/8-gate').dataset.ownClick).toBe('true');
    expect(
      screen.getByTestId('graph-ref-line-feat/9-repeatable-turn').dataset.ownClick,
    ).toBeUndefined();
    expect(screen.getByTestId('graph-commit-line-highlight')).toBeTruthy();
  });

  // Regression: a branch without uncommitted changes had no click of its own, so
  // its line lit up and opened the commit under it.
  test('a branch line never selects the commit, by mouse or by keyboard', () => {
    const onSelect = mock(() => {});
    const onFocusBranch = mock((_branch: string) => {});
    renderRow({ onSelect, onFocusBranch, branchUncommittedStats: new Map() });

    fireEvent.click(screen.getByTestId('graph-ref-line-feat/8-gate'));
    const chip = screen.getByTestId('graph-branch-info-feat/8-gate');
    // Not prevented: the browser then turns Enter into the chip's click.
    expect(fireEvent.keyDown(chip, { key: 'Enter' })).toBe(true);
    expect(onFocusBranch).not.toHaveBeenCalled();
    fireEvent.click(chip);

    expect(onSelect).not.toHaveBeenCalled();
    expect(onFocusBranch.mock.calls).toEqual([['feat/8-gate']]);
  });

  test('the hover and the selection of a commit cover its own line, not its branches', () => {
    renderRow({ selected: true });

    expect(screen.getByTestId('graph-commit-line-highlight').dataset.selected).toBe('true');
    const row = screen.getByTestId('graph-commit-abc1234');
    expect(row).not.toHaveClass('bg-sidebar-accent');
    expect(row.className).not.toContain('hover:');
  });

  test('a row without branches lights up whole', () => {
    renderRow({ selected: true, entry: { ...entry, refs: [] } });

    expect(screen.queryByTestId('graph-commit-line-highlight')).toBeNull();
    expect(screen.getByTestId('graph-commit-abc1234')).toHaveClass('bg-sidebar-accent');
  });

  test('the commit title still selects the commit', () => {
    const onSelect = mock(() => {});
    renderRow({ onSelect });

    fireEvent.click(screen.getByText('feat: shared base'));

    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
