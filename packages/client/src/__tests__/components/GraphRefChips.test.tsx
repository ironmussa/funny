import { describe, expect, test, vi, setDefaultTimeout } from 'bun:test';

/**
 * GraphRefChips — a branch whose PR is merged reads as merged, not as pending
 * work (after a squash merge its lane never joins the base branch).
 */
import { fireEvent, screen } from '@testing-library/react';

import {
  GRAPH_REF_CHIP_GAP_PX,
  GRAPH_REF_CHIP_HEIGHT_PX,
  GraphRefChips,
} from '@/components/commit-graph/GraphRefChips';
import { findThreadBranchRowIndex } from '@/components/CommitGraphTab';
import { darkenHex } from '@/components/ui/project-chip';
import { branchColor } from '@/lib/graph-colors';
import type { FoldedRef } from '@/lib/graph-refs';

import { renderWithProviders } from '../helpers/render';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

function renderChips(ref: FoldedRef) {
  renderWithProviders(
    <GraphRefChips
      refs={[ref]}
      branchSummaryByName={new Map()}
      actionInProgress={null}
      color="#a5b4fc"
      searchQuery=""
      onPushBranch={vi.fn()}
      onPullCurrentBranch={vi.fn()}
    />,
  );
  return screen.getByTestId(`graph-ref-chip-${ref.kind}:${ref.name}`);
}

const pr = (state: 'OPEN' | 'MERGED') => ({
  number: 141,
  url: 'https://github.com/o/r/pull/141',
  state,
});

describe('GraphRefChips', () => {
  // Regression: every chip of a commit took the commit's lane color, which
  // follows the checked-out branch, so they were alike and changed with the thread.
  test('each branch on a commit has its own color, whatever the lane color', () => {
    const refs: FoldedRef[] = [
      { kind: 'local', name: 'feat/one', isCurrent: false },
      { kind: 'remote', name: 'origin/feat/two', isCurrent: false },
      { kind: 'tag', name: 'v1.0.0', isCurrent: false },
    ];
    const chipBg = (ref: FoldedRef) =>
      screen
        .getByTestId(`graph-ref-chip-${ref.kind}:${ref.name}`)
        .style.getPropertyValue('--graph-ref-chip-bg');
    const { unmount } = renderWithProviders(
      <GraphRefChips
        refs={refs}
        branchSummaryByName={new Map()}
        actionInProgress={null}
        color="#123456"
        searchQuery=""
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );

    expect(chipBg(refs[0])).toBe(branchColor('feat/one'));
    // A remote branch shares its local branch's color.
    expect(chipBg(refs[1])).toBe(branchColor('feat/two'));
    // A tag has no branch color: it takes the lane's.
    expect(chipBg(refs[2])).toBe('#123456');
    unmount();
  });

  test('a branch with a merged PR keeps a solid chip and says its code is already in the base branch', () => {
    const chip = renderChips({
      kind: 'remote',
      name: 'origin/feat/rewind',
      isCurrent: false,
      pullRequest: pr('MERGED'),
    });

    expect(chip).toHaveAttribute('data-merged', 'true');
    expect(chip).not.toHaveClass('opacity-60');
    expect(screen.getByTestId('graph-branch-info-origin/feat/rewind')).toHaveAttribute(
      'aria-label',
      expect.stringContaining('PR #141 merged — its code is already in the base branch'),
    );
  });

  test('the branch name is monospace, like every other branch chip (BranchBadge)', () => {
    renderChips({ kind: 'local', name: 'feat/mono', isCurrent: false });

    expect(screen.getByText('feat/mono')).toHaveClass('font-mono');
  });

  test('a branch with an open PR keeps its normal look', () => {
    const chip = renderChips({
      kind: 'local',
      name: 'feat/wip',
      isCurrent: false,
      pullRequest: pr('OPEN'),
    });

    expect(chip).not.toHaveAttribute('data-merged');
    expect(chip).not.toHaveClass('opacity-60');
    fireEvent.pointerMove(chip);
    expect(screen.getByTestId('graph-branch-info-feat/wip')).toHaveAttribute(
      'aria-label',
      expect.stringContaining('PR #141 (OPEN)'),
    );
  });

  test('clicking a branch chip focuses the graph on that branch, without opening its details', () => {
    const onFocusBranch = vi.fn();
    renderWithProviders(
      <GraphRefChips
        refs={[
          { kind: 'remote', name: 'origin/feat/a', isCurrent: false },
          { kind: 'tag', name: 'v1.0.0', isCurrent: false },
        ]}
        branchSummaryByName={new Map()}
        actionInProgress={null}
        color="#a5b4fc"
        searchQuery=""
        onFocusBranch={onFocusBranch}
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('graph-branch-info-origin/feat/a'));
    // The remote chip focuses the branch name; the server walks local + origin.
    expect(onFocusBranch).toHaveBeenCalledWith('feat/a');
    expect(screen.queryByTestId('graph-branch-detail-origin/feat/a')).not.toBeInTheDocument();

    // A tag is not a branch: nothing to focus.
    fireEvent.click(screen.getByTestId('graph-branch-info-v1.0.0'));
    expect(onFocusBranch).toHaveBeenCalledTimes(1);
  });

  test("each ref's trailing content (its PR) sits on that ref's own line", () => {
    const refs: FoldedRef[] = [
      { kind: 'remote', name: 'origin/feat/a', isCurrent: false, pullRequest: pr('OPEN') },
      { kind: 'remote', name: 'origin/feat/b', isCurrent: false },
      {
        kind: 'remote',
        name: 'origin/feat/c',
        isCurrent: false,
        pullRequest: { number: 142, url: 'https://github.com/o/r/pull/142', state: 'OPEN' },
      },
    ];
    renderWithProviders(
      <GraphRefChips
        refs={refs}
        branchSummaryByName={new Map()}
        actionInProgress={null}
        color="#a5b4fc"
        searchQuery=""
        trailing={(ref) =>
          ref.pullRequest ? <span data-testid={`pr-${ref.pullRequest.number}`} /> : null
        }
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );
    const lineOf = (testId: string) => screen.getByTestId(testId).parentElement;
    expect(lineOf('pr-141')).toBe(lineOf('graph-ref-chip-remote:origin/feat/a'));
    expect(lineOf('pr-142')).toBe(lineOf('graph-ref-chip-remote:origin/feat/c'));
    // Every line is exactly one chip tall, which the row's node arithmetic relies on.
    const lines = screen.getByTestId('graph-ref-chips').children;
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect((line as HTMLElement).style.getPropertyValue('--graph-ref-chip-height')).toBe(
        `${GRAPH_REF_CHIP_HEIGHT_PX}px`,
      );
    }
  });

  // Regression: the diff, sync and PR badges beside a chip are `h-4.5` (rem),
  // taller than the px line, which clipped their top and bottom.
  test('sizes the badges beside a chip to the line, not their own rem height', () => {
    renderWithProviders(
      <GraphRefChips
        refs={[{ kind: 'local', name: 'master', isCurrent: true }]}
        branchSummaryByName={new Map()}
        actionInProgress={null}
        color="#a5b4fc"
        searchQuery=""
        trailing={() => <span data-slot="badge" data-testid="stat" />}
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );
    expect(screen.getByTestId('stat').parentElement).toHaveClass(
      '[&_[data-slot=badge]]:h-[var(--graph-ref-chip-height)]',
    );
  });

  test('points an arrow at the branch the open thread works on', () => {
    renderWithProviders(
      <GraphRefChips
        refs={[
          { kind: 'local', name: 'master', isCurrent: false },
          {
            kind: 'local',
            name: 'funny/fix-issues',
            isCurrent: false,
            syncedRemote: 'origin/funny/fix-issues',
          },
          { kind: 'remote', name: 'origin/master', isCurrent: false },
        ]}
        branchSummaryByName={new Map()}
        actionInProgress={null}
        color="#a5b4fc"
        searchQuery=""
        threadBranch="funny/fix-issues"
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );

    expect(screen.getAllByTestId('graph-thread-branch-marker')).toHaveLength(1);
    expect(screen.getByTestId('graph-thread-branch-marker')).toHaveAttribute(
      'aria-label',
      'This thread works on funny/fix-issues',
    );
    expect(screen.getByTestId('graph-ref-chip-local:funny/fix-issues')).toHaveAttribute(
      'data-thread-branch',
      'true',
    );
    expect(screen.getByTestId('graph-ref-chip-local:master')).not.toHaveAttribute(
      'data-thread-branch',
    );
    // The arrow takes the chip's color, and the chip's outline is a darker
    // shade of that same color (not the theme's primary).
    const marker = screen.getByTestId('graph-thread-branch-marker');
    const ownColor = branchColor('funny/fix-issues');
    expect(marker.style.getPropertyValue('--graph-thread-marker-color')).toBe(ownColor);
    expect(marker).toHaveClass('text-[color:var(--graph-thread-marker-color)]');
    const threadChip = screen.getByTestId('graph-ref-chip-local:funny/fix-issues');
    expect(threadChip.style.getPropertyValue('--graph-ref-chip-outline')).toBe(
      darkenHex(ownColor, 0.35),
    );
    // Inset: the refs line clips at the chip's height, so an outer ring is cut.
    expect(threadChip).toHaveClass('[box-shadow:inset_0_0_0_1.5px_var(--graph-ref-chip-outline)]');
    // No border: a transparent one shows a rim of fill outside the outline.
    expect(threadChip).toHaveClass('border-0');
    expect(threadChip).not.toHaveClass('border');
    const masterChip = screen.getByTestId('graph-ref-chip-local:master');
    expect(masterChip.style.getPropertyValue('--graph-ref-chip-outline')).toBe('');
    expect(masterChip).not.toHaveClass(
      '[box-shadow:inset_0_0_0_1.5px_var(--graph-ref-chip-outline)]',
    );
  });

  test('stacks chips at the px height and gap the graph places its node with', () => {
    // CommitGraphTab puts the node at the first chip's center with px math. Rem
    // sizes shrink with the root font, and the centered stack of several chips
    // then sits below the node.
    renderWithProviders(
      <GraphRefChips
        refs={[
          { kind: 'local', name: 'a', isCurrent: false },
          { kind: 'local', name: 'b', isCurrent: false },
          { kind: 'local', name: 'c', isCurrent: false },
        ]}
        branchSummaryByName={new Map()}
        actionInProgress={null}
        color="#a5b4fc"
        searchQuery=""
        onPushBranch={vi.fn()}
        onPullCurrentBranch={vi.fn()}
      />,
    );

    const stack = screen.getByTestId('graph-ref-chips');
    expect(stack.style.getPropertyValue('--graph-ref-chips-gap')).toBe(
      `${GRAPH_REF_CHIP_GAP_PX}px`,
    );
    expect(stack).toHaveClass('gap-[var(--graph-ref-chips-gap)]');
    for (const name of ['a', 'b', 'c']) {
      const chip = screen.getByTestId(`graph-ref-chip-local:${name}`);
      // The chip is BranchBadge's chip, at the height the graph places its node with.
      expect(chip.style.getPropertyValue('--branch-chip-height')).toBe(
        `${GRAPH_REF_CHIP_HEIGHT_PX}px`,
      );
      expect(chip).toHaveClass('h-[var(--branch-chip-height)]');
    }
  });

  test('shows no arrow without an open thread branch', () => {
    renderChips({ kind: 'local', name: 'master', isCurrent: true });
    expect(screen.queryByTestId('graph-thread-branch-marker')).toBeNull();
  });
});

describe('findThreadBranchRowIndex', () => {
  const entry = (refs: string[]) => ({
    refs: refs.map((name) => ({
      name,
      kind: name.startsWith('origin/') ? ('remote' as const) : ('local' as const),
    })),
    headBranch: null,
  });

  test('finds the row carrying the thread branch tip, ignoring a same-named remote ref', () => {
    const entries = [
      entry(['master']),
      entry(['origin/funny/fix']),
      entry([]),
      entry(['funny/fix']),
    ];
    expect(findThreadBranchRowIndex(entries, 'funny/fix')).toBe(3);
    expect(findThreadBranchRowIndex(entries, 'missing')).toBe(-1);
    expect(findThreadBranchRowIndex(entries, null)).toBe(-1);
  });
});
