import { describe, expect, mock, test } from 'bun:test';

import { render } from '@testing-library/react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { TooltipProvider } from '@/components/ui/tooltip';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const { GraphCommitKindChip, graphCommitTitle } =
  await import('@/components/commit-graph/GraphCommitKindChip');

function entry(overrides: Partial<GraphEntry>): GraphEntry {
  return {
    hash: 'abc1234def',
    shortHash: 'abc1234',
    author: 'a',
    authorEmail: 'a@x',
    authoredAt: 0,
    committer: 'a',
    committerEmail: 'a@x',
    committedAt: '2026-01-01T00:00:00Z',
    message: 'feat: thing (#12)',
    body: '',
    parentHashes: ['p1'],
    refs: [],
    headBranch: null,
    ...overrides,
  };
}

function renderChip(e: GraphEntry, base: string | null = 'https://github.com/o/r') {
  return render(
    <TooltipProvider>
      <GraphCommitKindChip entry={e} githubBrowseBaseUrl={base} />
    </TooltipProvider>,
  );
}

describe('GraphCommitKindChip', () => {
  const squash = { pullRequest: 12, title: 'feat: thing', commits: ['one', 'two', 'three'] };

  test('a squash merge shows its pull request and commit count, linked to the PR', () => {
    const { getByTestId } = renderChip(entry({ squash }));
    expect(getByTestId('graph-commit-squash-abc1234').textContent).toBe('#12· 3');
    // Gray on a light theme, so it does not compete with the branch chips.
    expect(getByTestId('graph-commit-squash-abc1234').className).toContain(
      'light-theme:bg-transparent',
    );
    expect(getByTestId('graph-commit-squash-link-abc1234').getAttribute('href')).toBe(
      'https://github.com/o/r/pull/12',
    );
  });

  test('a one-commit squash shows no count, and no link without a GitHub remote', () => {
    const { getByTestId, queryByTestId } = renderChip(
      entry({ squash: { ...squash, commits: [] } }),
      null,
    );
    expect(getByTestId('graph-commit-squash-abc1234').textContent).toBe('#12');
    expect(queryByTestId('graph-commit-squash-link-abc1234')).toBeNull();
  });

  test('a commit with two parents shows the merge chip', () => {
    const { getByTestId } = renderChip(entry({ message: 'merge x', parentHashes: ['p1', 'p2'] }));
    expect(getByTestId('graph-commit-merge-abc1234').textContent).toBe('merge');
  });

  test('a plain commit shows nothing', () => {
    const { container } = renderChip(entry({ message: 'fix: x' }));
    expect(container.textContent).toBe('');
  });

  test('the title drops the (#N) suffix only for a squash merge', () => {
    expect(graphCommitTitle(entry({ squash }))).toBe('feat: thing');
    expect(graphCommitTitle(entry({}))).toBe('feat: thing (#12)');
  });
});
