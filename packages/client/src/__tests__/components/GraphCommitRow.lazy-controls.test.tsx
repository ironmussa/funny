import { describe, expect, setDefaultTimeout, test, vi } from 'bun:test';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { GraphCommitRow, type GraphCommitRowProps } from '@/components/commit-graph/GraphCommitRow';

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
  refs: [{ name: 'feat/a', kind: 'local' }],
  headBranch: null,
};

const row = () => screen.getByTestId('graph-commit-abc1234');
const commitMenu = () => screen.queryByTestId('graph-commit-more-abc1234');
const branchMenu = () => screen.queryByTestId('graph-branch-more-feat/a');

function renderRow(threadBranch: string | null = null) {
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
    projectModeId: 'p1',
    onCreateThreadFromBranch: null,
    branchSummaryByName: new Map(),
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
    threadBranch,
    defaultBranch: null,
    transform: 0,
    rowHeight: 60,
    onSelect: vi.fn(),
  };
  renderWithProviders(<GraphCommitRow row={props} shared={props} />);
}

// Regression: every row that scrolled into view mounted its menus, their
// dialogs and the node's tooltip, which made the History scroll stutter.
describe('GraphCommitRow: menus mount on the first hover or focus', () => {
  test('a row that only scrolls into view mounts no menu', () => {
    renderRow();
    expect(commitMenu()).toBeNull();
    expect(branchMenu()).toBeNull();
  });

  test('hovering the row mounts them, and they stay after the pointer leaves', () => {
    renderRow();
    fireEvent.pointerEnter(row());
    expect(commitMenu()).not.toBeNull();
    expect(branchMenu()).not.toBeNull();
    fireEvent.pointerLeave(row());
    expect(commitMenu()).not.toBeNull();
  });

  test('focusing the row mounts them', () => {
    renderRow();
    act(() => row().focus());
    expect(commitMenu()).not.toBeNull();
    expect(branchMenu()).not.toBeNull();
  });

  test('a confirm dialog opened from the menu outlives the hover', async () => {
    renderRow();
    fireEvent.pointerEnter(row());
    fireEvent.click(commitMenu()!);
    fireEvent.click(await screen.findByTestId('graph-commit-menu-revert-abc1234'));
    fireEvent.pointerLeave(row());
    await waitFor(() => expect(screen.getByRole('alertdialog')).toBeInTheDocument());
  });
});

// Regression: drawn inside the row, the thread's line went under the lanes and
// the rebase links that cross it.
test("the open thread's line is painted over the row, not inside it", () => {
  renderRow('feat/a');
  const line = screen.getByTestId('graph-thread-branch-line');
  expect(row().contains(line)).toBe(false);
  expect(row().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(line).toHaveClass('z-20', 'pointer-events-none');
});
