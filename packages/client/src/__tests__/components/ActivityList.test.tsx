/**
 * Activity tab rows: one status icon, the title and the time; a finished
 * row's effects are in the title's hover text, not on the row.
 */
import { describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';

import { ACTIVITY_PAGE_SIZE, ActivityList } from '@/components/sidebar/ActivityList';
import { TooltipProvider } from '@/components/ui/tooltip';
import { buildActivity } from '@/data/activities/testing';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: string | { defaultValue?: string }) =>
      typeof opts === 'string' ? opts : (opts?.defaultValue ?? key),
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

function renderList(
  activities: ReturnType<typeof buildActivity>[],
  props: Partial<ComponentProps<typeof ActivityList>> = {},
) {
  return render(
    <TooltipProvider delay={0}>
      <ActivityList
        {...props}
        activities={activities}
        progress={{}}
        runnerOffline={false}
        now={Date.parse('2026-11-20T10:10:00.000Z')}
        canRetry={() => false}
        onRetry={() => {}}
        onDismiss={() => {}}
        onClearFinished={() => {}}
      />
    </TooltipProvider>,
  );
}

describe('ActivityList', () => {
  // Regression: drawing every row (up to 500) made the panel take seconds to open.
  test('draws the first page of rows only, and offers more on scroll', () => {
    const many = Array.from({ length: ACTIVITY_PAGE_SIZE + 5 }, (_, i) =>
      buildActivity({ id: `a${i}`, status: 'succeeded', endedAt: '2026-11-20T10:05:00.000Z' }),
    );
    renderList(many);
    expect(screen.getAllByTestId(/^activity-item-a\d+$/)).toHaveLength(ACTIVITY_PAGE_SIZE);
    expect(screen.getByTestId('activity-panel-load-more')).toBeInTheDocument();
  });

  test('an automatic destructive cleanup shows one icon and its title only; effects are on hover', async () => {
    renderList([
      buildActivity({
        id: 'c1',
        kind: 'workspace.cleanup',
        title: 'Clean up worktree feature',
        status: 'succeeded',
        origin: 'implicit',
        endedAt: '2026-11-20T10:05:00.000Z',
        effects: [
          { effect: 'worktree-removed', target: '/wt/feature' },
          { effect: 'branch-deleted', target: 'feature' },
        ],
      }),
    ]);
    const row = screen.getByTestId('activity-item-c1');
    // The status icon only: no destructive triangle beside it.
    expect(row.querySelector('.lucide-check')).not.toBeNull();
    expect(row.querySelector('.lucide-triangle-alert, .lucide-alert-triangle')).toBeNull();
    expect(row).not.toHaveTextContent(/Automatic|activity\.automatic/);
    expect(row).not.toHaveTextContent('/wt/feature');
    const trigger = screen.getByTestId('activity-item-title-c1');
    fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
    fireEvent.mouseEnter(trigger);
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
    fireEvent.focus(trigger);
    const hover =
      (await screen.findByText(/Clean up worktree feature/, { ignore: '[data-testid]' }))
        .textContent ?? '';
    expect(hover).toContain('Clean up worktree feature');
    expect(hover).toMatch(/(Worktree removed|activity\.effects\.worktree-removed): \/wt\/feature/);
    expect(hover).toMatch(/(Branch deleted|activity\.effects\.branch-deleted): feature/);
  });

  test('Restore is shown only where the panel allows it, and calls back', () => {
    const onRestore = vi.fn();
    renderList(
      [
        buildActivity({ id: 'd1', kind: 'git.destructive', status: 'succeeded', input: {} }),
        buildActivity({ id: 'd2', kind: 'git.destructive', status: 'succeeded', input: {} }),
      ],
      { canRestore: (a) => a.id === 'd1', onRestore },
    );
    expect(screen.queryByTestId('activity-item-restore-d2')).toBeNull();
    fireEvent.click(screen.getByTestId('activity-item-restore-d1'));
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  test('a row with something to open is a button that opens it; another is not', () => {
    const onOpen = vi.fn();
    const target = { to: 'pr', projectId: 'p1', number: 7 } as const;
    renderList(
      [
        buildActivity({ id: 'm1', status: 'succeeded' }),
        buildActivity({ id: 'm2', status: 'succeeded' }),
      ],
      { targetOf: (a) => (a.id === 'm1' ? target : null), onOpen },
    );
    expect(screen.queryByTestId('activity-item-open-m2')).toBeNull();
    fireEvent.click(screen.getByTestId('activity-item-open-m1'));
    expect(onOpen).toHaveBeenCalledWith(target);
  });
});
