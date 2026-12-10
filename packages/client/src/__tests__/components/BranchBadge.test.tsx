import { describe, expect, test, setDefaultTimeout } from 'bun:test';

/**
 * BranchBadge — a branch has one color everywhere: the badge in the PRs,
 * Worktrees and Stash tabs takes the color the History graph gives the branch.
 */
import { screen } from '@testing-library/react';

import { BRANCH_CHIP_HEIGHT_PX, BranchBadge } from '@/components/BranchBadge';
import { GRAPH_REF_CHIP_HEIGHT_PX } from '@/components/commit-graph/GraphRefChips';
import { computeGraphRows } from '@/lib/git-graph-lanes';
import { branchColor, graphColorKey, graphLanePastel } from '@/lib/graph-colors';

import { renderWithProviders } from '../helpers/render';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

describe('BranchBadge color', () => {
  test('matches the color of the branch tip in the History graph', () => {
    const branch = 'feat/settings-filter';
    // The History graph keys a branch tip's color on the branch name.
    const { rows } = computeGraphRows([{ hash: 'tip', parentHashes: [] }], {
      colorKeyOf: () => graphColorKey(branch),
    });
    const graphColor = graphLanePastel(rows[0].nodeColor);

    expect(branchColor(branch)).toBe(graphColor);

    renderWithProviders(<BranchBadge branch={branch} data-testid="badge" />);
    const badge = screen.getByTestId('badge');
    expect(badge.style.getPropertyValue('--branch-badge-bg')).toBe(graphColor);
    expect(badge).toHaveClass('bg-[color:var(--branch-badge-bg)]');
  });

  test('the same name gets the same color, different names can differ', () => {
    expect(branchColor('master')).toBe(branchColor('master'));
    const colors = new Set(['master', 'develop', 'feat/a', 'feat/b', 'fix/c'].map(branchColor));
    expect(colors.size).toBeGreaterThan(1);
  });

  test('the default branch is the same blue in every repository, and no other branch takes it', () => {
    const blue = graphLanePastel(0);
    expect(branchColor('main')).toBe(blue);
    expect(branchColor('master')).toBe(blue);
    // In the History graph too: the lane of `main` is that blue.
    const { rows } = computeGraphRows([{ hash: 'tip', parentHashes: [] }], {
      colorKeyOf: () => graphColorKey('main'),
    });
    expect(graphLanePastel(rows[0].nodeColor)).toBe(blue);

    const others = Array.from({ length: 200 }, (_, i) => `feat/branch-${i}`);
    expect(others.some((name) => branchColor(name) === blue)).toBe(false);
  });
});

describe('BranchBadge xs chip', () => {
  test('is the shadcn badge at the chip size, the same chip as the History graph', () => {
    expect(BRANCH_CHIP_HEIGHT_PX).toBe(GRAPH_REF_CHIP_HEIGHT_PX);

    renderWithProviders(<BranchBadge branch="feat/x" size="xs" highlighted data-testid="badge" />);
    const badge = screen.getByTestId('badge');
    expect(badge.style.getPropertyValue('--branch-chip-height')).toBe(
      `${GRAPH_REF_CHIP_HEIGHT_PX}px`,
    );
    expect(badge).toHaveClass(
      // shadcn badge shape and proportions
      'rounded-full',
      'font-medium',
      'gap-1',
      'px-1.5',
      'chip-text',
      'h-[var(--branch-chip-height)]',
      // a branch chip shrinks and truncates, unlike a plain badge
      'min-w-0',
      'shrink',
      'font-mono',
      '[box-shadow:inset_0_0_0_1.5px_var(--branch-badge-outline)]',
    );
    // A border would show the fill outside the inset outline.
    expect(badge).toHaveClass('border-0');
    expect(badge).not.toHaveClass('border');
    expect(badge).not.toHaveClass('shrink-0');
    expect(badge).not.toHaveClass('w-fit');
  });
});
