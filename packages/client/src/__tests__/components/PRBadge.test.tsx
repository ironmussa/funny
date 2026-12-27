import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { MergeQueueEntry } from '@funny/shared';
import { act, fireEvent, screen } from '@testing-library/react';

import { GitStatsChip } from '@/components/git/GitStatsChip';
import { PRBadge } from '@/components/PRBadge';
import { mergeQueueQuery } from '@/data/merge-queue/queries';
import { getDataLayer } from '@/data/runtime';
import { githubRepoOfUrl, useGitHubItemViewerStore } from '@/stores/github-item-viewer-store';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { renderWithProviders } from '../helpers/render';

describe('PRBadge', () => {
  test.each([
    ['OPEN', 'text-git-icon-pushed'],
    ['MERGED', 'text-git-icon-merged'],
    ['CLOSED', 'text-status-error'],
  ] as const)(
    'is one chip everywhere: the state color and glyph for %s, inside the git stat badge',
    (state, textClass) => {
      renderWithProviders(<PRBadge prNumber={9} prState={state} data-testid="pr" />);

      const inner = screen.getByTestId('pr');
      expect(inner).toHaveClass(textClass, 'chip-text');
      expect(inner.querySelector('.font-mono')).toHaveTextContent('#9');
      expect(screen.getByTestId(`pr-icon-${state}`)).toHaveClass('icon-chip');
      const badge = inner.closest('[data-slot="badge"]');
      expect(badge).toHaveClass(
        'border-border',
        'bg-transparent',
        'rounded-full',
        'h-chip',
        'px-1.5',
        'chip-text',
      );
    },
  );

  test('plain drops the badge, for a chip group that draws it', () => {
    renderWithProviders(<PRBadge prNumber={9} prState="MERGED" variant="plain" data-testid="pr" />);

    const inner = screen.getByTestId('pr');
    expect(inner).toHaveClass('text-git-icon-merged');
    expect(inner.closest('[data-slot="badge"]')).toBeNull();
  });

  describe('with a project', () => {
    afterEach(() => useGitHubItemViewerStore.getState().close());

    const url = 'https://github.com/acme/app/pull/12';

    test("a click opens funny's PR view, not GitHub", () => {
      renderWithProviders(<PRBadge prNumber={12} prUrl={url} projectId="p-1" data-testid="pr" />);

      const badge = screen.getByTestId('pr');
      expect(badge.tagName).toBe('BUTTON');
      expect(badge).not.toHaveAttribute('href');
      fireEvent.click(badge);

      expect(useGitHubItemViewerStore.getState().target).toEqual({
        kind: 'pr',
        projectId: 'p-1',
        number: 12,
        url,
      });
    });

    test('the external link icon beside it goes to GitHub', () => {
      renderWithProviders(<PRBadge prNumber={12} prUrl={url} projectId="p-1" data-testid="pr" />);

      const external = screen.getByTestId('pr-external');
      expect(external).toHaveAttribute('href', url);
      expect(external).toHaveAttribute('target', '_blank');
      fireEvent.click(external);
      expect(useGitHubItemViewerStore.getState().target).toBeNull();
    });

    test('without a project the chip stays the GitHub link', () => {
      renderWithProviders(<PRBadge prNumber={12} prUrl={url} data-testid="pr" />);

      expect(screen.getByTestId('pr')).toHaveAttribute('href', url);
      expect(screen.queryByTestId('pr-external')).toBeNull();
    });
  });
});

describe("a PR in GitHub's merge queue", () => {
  const url = 'https://github.com/acme/app/pull/12';
  const entry = (over: Partial<MergeQueueEntry> = {}): MergeQueueEntry => ({
    position: 2,
    state: 'awaiting_checks',
    enqueuedAt: '2026-12-27T00:00:00.000Z',
    estimatedSecondsToMerge: 360,
    solo: false,
    enqueuer: null,
    pr: { number: 12, title: 'Fix it', url, author: null, headRefName: 'fix' },
    headSha: null,
    checksState: 'pending',
    checks: [],
    ...over,
  });
  const seedQueue = (entries: MergeQueueEntry[]) =>
    getDataLayer().queryClient.setQueryData(mergeQueueQuery('p-1', null).queryKey, {
      branch: 'master',
      enabled: true,
      url: null,
      entries,
    });

  beforeEach(() => {
    installTestDataLayer();
  });
  afterEach(() => resetTestDataLayer());

  test('shows as queued, and as open again once it leaves the queue', async () => {
    seedQueue([entry()]);
    renderWithProviders(<PRBadge prNumber={12} prUrl={url} projectId="p-1" data-testid="pr" />);

    expect(screen.getByTestId('pr-icon-QUEUED')).toBeInTheDocument();
    expect(screen.getByTestId('pr')).toHaveClass('text-status-warning');
    expect(screen.getByTestId('pr').getAttribute('aria-label')).toMatch(/12.*2.*~6m/);

    await act(async () => {
      seedQueue([]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByTestId('pr-icon-OPEN')).toBeInTheDocument();
  });

  test('one GitHub cannot merge is in the error color', () => {
    seedQueue([entry({ state: 'unmergeable' })]);
    renderWithProviders(<PRBadge prNumber={12} prUrl={url} projectId="p-1" data-testid="pr" />);
    expect(screen.getByTestId('pr')).toHaveClass('text-status-error');
  });

  test.each([
    ['a merged PR', { prState: 'MERGED' as const, prUrl: url }, 'MERGED'],
    [
      "another repository's PR with the same number",
      { prUrl: 'https://github.com/other/app/pull/12' },
      'OPEN',
    ],
  ])('%s keeps its own state', (_name, props, state) => {
    seedQueue([entry()]);
    renderWithProviders(<PRBadge prNumber={12} projectId="p-1" data-testid="pr" {...props} />);
    expect(screen.getByTestId(`pr-icon-${state}`)).toBeInTheDocument();
  });

  test('the compact row icon says it too', () => {
    seedQueue([entry()]);
    renderWithProviders(
      <GitStatsChip
        iconsOnly
        id="t1"
        testIdPrefix="row"
        prTestId="row-pr"
        projectId="p-1"
        gitStatus={{
          threadId: 't1',
          branchKey: 'p-1:fix',
          state: 'pushed',
          dirtyFileCount: 0,
          unpushedCommitCount: 0,
          unpulledCommitCount: 0,
          hasRemoteBranch: true,
          isMergedIntoBase: false,
          linesAdded: 0,
          linesDeleted: 0,
          prNumber: 12,
          prState: 'OPEN',
          prUrl: url,
        }}
      />,
    );
    expect(screen.getByTestId('row-pr')).toHaveClass('text-status-warning');
  });
});

describe('githubRepoOfUrl', () => {
  test('reads owner/repo of a GitHub URL, case-insensitively', () => {
    expect(githubRepoOfUrl('https://github.com/Acme/App/pull/3')).toBe('acme/app');
    expect(githubRepoOfUrl('https://github.com/acme/app/issues/3#c')).toBe('acme/app');
    expect(githubRepoOfUrl('https://example.com/acme/app')).toBeNull();
    expect(githubRepoOfUrl(undefined)).toBeNull();
  });
});
