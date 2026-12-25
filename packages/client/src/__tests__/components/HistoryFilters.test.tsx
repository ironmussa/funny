import { beforeAll, afterAll, describe, expect, test, vi } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';

import { HistoryFilters } from '@/components/commit-graph/HistoryFilters';
import { seedProjectCurrentBranches } from '@/data/projects/testing';
import type { GraphBranchScope, GraphFocusQuery, GraphRefFilter } from '@/lib/api/git';

import { renderWithProviders } from '../helpers/render';

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterAll(() => {
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

const onOpen = vi.fn();
function FilterHarness() {
  const [authors, setAuthors] = useState<string[]>([]);
  return (
    <HistoryFilters
      branchScope="unmerged"
      onBranchScopeChange={() => {}}
      syncFilter="all"
      onToggleSyncFilter={() => {}}
      authors={authors}
      onAuthorsChange={setAuthors}
      onAuthorOpenChange={onOpen}
      authorOptions={[
        { value: 'alice@example.com', label: 'Alice <alice@example.com>' },
        { value: 'bob@example.com', label: 'Bob <bob@example.com>' },
      ]}
    />
  );
}

describe('HistoryFilters', () => {
  test('loads the author list on open, searches options, supports multiple selections and clears', async () => {
    renderWithProviders(<FilterHarness />);
    fireEvent.click(screen.getByTestId('graph-filters'));
    fireEvent.click(await screen.findByTestId('graph-filter-author'));
    expect(onOpen).toHaveBeenCalledWith(true);
    expect(screen.getByTestId('graph-filter-author-value')).toHaveTextContent('Anyone');
    const alice = await screen.findByTestId('graph-filter-author-option-alice@example.com');
    fireEvent.click(alice);
    fireEvent.click(screen.getByTestId('graph-filter-author-option-bob@example.com'));
    expect(screen.getByTestId('graph-filter-author-value')).toHaveTextContent('2');
    expect(screen.getByTestId('graph-filters-count')).toHaveTextContent('1');
    fireEvent.change(screen.getByTestId('graph-filter-author-search'), {
      target: { value: 'bob@' },
    });
    expect(
      screen.queryByTestId('graph-filter-author-option-alice@example.com'),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('graph-filter-author-option-bob@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('graph-filter-clear'));
    expect(screen.queryByTestId('graph-filters-count')).not.toBeInTheDocument();
    expect(screen.getByTestId('graph-filter-author-value')).toHaveTextContent('Anyone');
  });

  test('opens on unmerged branches and offers all / current, clearing back to unmerged', async () => {
    const onScope = vi.fn();
    function ScopeHarness({ initial }: { initial: GraphBranchScope }) {
      const [scope, setScope] = useState<GraphBranchScope>(initial);
      return (
        <HistoryFilters
          branchScope={scope}
          onBranchScopeChange={(next) => {
            onScope(next);
            setScope(next);
          }}
          syncFilter="all"
          onToggleSyncFilter={() => {}}
          authors={[]}
          onAuthorsChange={() => {}}
          onAuthorOpenChange={() => {}}
          authorOptions={[]}
        />
      );
    }
    renderWithProviders(<ScopeHarness initial="all" />);
    expect(screen.getByTestId('graph-filters-count')).toHaveTextContent('1');
    fireEvent.click(screen.getByTestId('graph-filters'));
    expect(await screen.findByTestId('graph-toggle-all-branches-value')).toHaveTextContent('All');
    // Not the default scope: Clear resets it to unmerged branches.
    fireEvent.click(screen.getByTestId('graph-filter-clear'));
    expect(onScope).toHaveBeenCalledWith('unmerged');
    expect(screen.getByTestId('graph-toggle-all-branches-value')).toHaveTextContent('Unmerged');
    expect(screen.queryByTestId('graph-filter-clear')).not.toBeInTheDocument();

    // Picking a scope in its panel closes the menu.
    fireEvent.click(screen.getByTestId('graph-toggle-all-branches'));
    fireEvent.click(await screen.findByTestId('graph-branch-scope-current'));
    expect(onScope).toHaveBeenLastCalledWith('current');
    expect(screen.getByTestId('graph-filters-count')).toHaveTextContent('1');
  });

  test('focuses on a branch picked from the project, which replaces the branch scope until cleared', async () => {
    seedProjectCurrentBranches({ p1: 'lane/posthog' });
    const onFocus = vi.fn();
    function FocusHarness() {
      const [focus, setFocus] = useState<GraphFocusQuery | null>(null);
      return (
        <HistoryFilters
          branchScope="unmerged"
          onBranchScopeChange={() => {}}
          syncFilter="all"
          onToggleSyncFilter={() => {}}
          authors={[]}
          onAuthorsChange={() => {}}
          onAuthorOpenChange={() => {}}
          authorOptions={[]}
          projectId="p1"
          focus={focus}
          onFocusChange={(next) => {
            onFocus(next);
            setFocus(next);
          }}
        />
      );
    }
    renderWithProviders(<FocusHarness />);
    fireEvent.click(screen.getByTestId('graph-focus-branch'));
    const option = await screen.findByTestId('graph-focus-branch-option-lane/posthog');
    // It completes a picked branch, so there is nothing to offer before one is.
    expect(screen.queryByTestId('graph-focus-include-pending')).not.toBeInTheDocument();
    fireEvent.click(option);
    expect(onFocus).toHaveBeenLastCalledWith({ branch: 'lane/posthog', includePending: false });
    // The menu stays open and now offers it.
    fireEvent.click(screen.getByTestId('graph-focus-include-pending'));
    expect(onFocus).toHaveBeenLastCalledWith({ branch: 'lane/posthog', includePending: true });
    expect(screen.getByTestId('graph-focus-branch')).toHaveTextContent('lane/posthog');
    fireEvent.click(screen.getByTestId('graph-filters'));
    // A menu item, disabled the ARIA way.
    expect(await screen.findByTestId('graph-toggle-all-branches')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByTestId('graph-focus-clear'));
    expect(onFocus).toHaveBeenLastCalledWith(null);
    expect(screen.queryByTestId('graph-focus-include-pending')).not.toBeInTheDocument();
    expect(screen.getByTestId('graph-toggle-all-branches')).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  test('walks local or remote refs, and with several remotes only the chosen ones', async () => {
    const onRefs = vi.fn();
    function RefsHarness({ remotes }: { remotes: string[] }) {
      const [filter, setFilter] = useState<GraphRefFilter>({ side: 'both', remotes: [] });
      return (
        <HistoryFilters
          branchScope="unmerged"
          onBranchScopeChange={() => {}}
          syncFilter="all"
          onToggleSyncFilter={() => {}}
          authors={[]}
          onAuthorsChange={() => {}}
          onAuthorOpenChange={() => {}}
          authorOptions={[]}
          refs={{
            filter,
            remotes,
            change: (next) => {
              onRefs(next);
              setFilter(next);
            },
          }}
        />
      );
    }
    renderWithProviders(<RefsHarness remotes={['origin', 'upstream']} />);
    fireEvent.click(screen.getByTestId('graph-filters'));
    expect(await screen.findByTestId('graph-filter-refs-value')).toHaveTextContent(
      'Local and remote',
    );

    fireEvent.click(screen.getByTestId('graph-filter-refs'));
    fireEvent.click(await screen.findByTestId('graph-refs-remote'));
    expect(onRefs).toHaveBeenLastCalledWith({ side: 'remote', remotes: [] });

    fireEvent.click(screen.getByTestId('graph-filters'));
    fireEvent.click(await screen.findByTestId('graph-filter-remotes'));
    fireEvent.click(await screen.findByTestId('graph-filter-remotes-option-upstream'));
    expect(onRefs).toHaveBeenLastCalledWith({ side: 'remote', remotes: ['upstream'] });

    // Clear goes back to every ref.
    fireEvent.click(screen.getByTestId('graph-filter-clear'));
    expect(onRefs).toHaveBeenLastCalledWith({ side: 'both', remotes: [] });
  });

  test('a repository with one remote is not offered a remote choice', async () => {
    renderWithProviders(
      <HistoryFilters
        branchScope="unmerged"
        onBranchScopeChange={() => {}}
        syncFilter="all"
        onToggleSyncFilter={() => {}}
        authors={[]}
        onAuthorsChange={() => {}}
        onAuthorOpenChange={() => {}}
        authorOptions={[]}
        refs={{ filter: { side: 'both', remotes: [] }, remotes: ['origin'], change: () => {} }}
      />,
    );
    fireEvent.click(screen.getByTestId('graph-filters'));
    expect(await screen.findByTestId('graph-filter-refs')).toBeInTheDocument();
    expect(screen.queryByTestId('graph-filter-remotes')).not.toBeInTheDocument();
  });
});
