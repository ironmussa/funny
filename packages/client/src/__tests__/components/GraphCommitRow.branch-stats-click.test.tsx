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
    branchActionInProgress: null,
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

  test('the commit title still selects the commit', () => {
    const onSelect = mock(() => {});
    renderRow({ onSelect });

    fireEvent.click(screen.getByText('feat: shared base'));

    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe('GraphCommitRow: what a branch changes against the default branch', () => {
  const total = { tip: entry.hash, filesChanged: 5, linesAdded: 138, linesDeleted: 75 };
  const testId = `graph-branch-diff-stats-${entry.hash}`;

  test('is said once for the branches of one commit, beside the uncommitted lines', () => {
    renderRow({ branchDiffStats: total });

    const chips = screen.getAllByTestId(testId);
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveTextContent('5·+138-75');
    // Chips are ordered by name: feat/8-gate is the first.
    expect(screen.getByTestId('graph-ref-line-feat/8-gate')).toContainElement(chips[0]);
    expect(
      screen.getByTestId('graph-branch-uncommitted-stats-feat/9-repeatable-turn'),
    ).toBeInTheDocument();
  });

  test('is not put on a tag', () => {
    renderRow({
      entry: { ...entry, refs: [{ name: 'v1.0.0', kind: 'tag' }] },
      branchDiffStats: total,
    });
    expect(screen.queryByTestId(testId)).toBeNull();
  });
});
