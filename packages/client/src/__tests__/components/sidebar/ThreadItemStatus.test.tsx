/**
 * A thread row's status takes the place of its time at the right end of the
 * title line; a thread with nothing to attend to shows the time alone.
 */
import { afterEach, describe, expect, mock, test, vi } from 'bun:test';

import type { Thread } from '@funny/shared';
import { fireEvent, screen, within } from '@testing-library/react';

import { ThreadItem, type ThreadItemProps } from '@/components/sidebar/ThreadItem';
import { seedHeldThreadIds } from '@/data/thread-messages/testing';
import { buildThread } from '@/data/threads/testing';
import { useThreadReadStore } from '@/stores/thread-read-store';

import { mockT } from '../../helpers/mock-i18n';
import { renderWithProviders } from '../../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const DONE_AT = '2026-01-02T00:00:00.000Z';
const READ = { t1: '2026-01-03T00:00:00.000Z' };

function renderRow(
  thread: Partial<Thread>,
  { read = true, ...props }: Partial<ThreadItemProps> & { read?: boolean } = {},
) {
  useThreadReadStore.setState({ readAt: read ? READ : {} });
  return renderWithProviders(
    <ThreadItem
      thread={buildThread({ id: 't1', projectId: 'p1', title: 'A thread', ...thread })}
      projectPath="/repo"
      isSelected={false}
      onSelect={vi.fn()}
      onArchive={vi.fn()}
      onPin={vi.fn()}
      timeValue="2d"
      compact="without-project"
      hoverCard
      {...props}
    />,
  );
}

const row = () => screen.getByTestId('thread-item-t1');
const slot = () => screen.getByTestId('thread-rest-t1');

afterEach(() => {
  useThreadReadStore.setState({ readAt: {} });
  seedHeldThreadIds([]);
});

describe('the status of a thread row', () => {
  test.each([
    ['completed and read', { status: 'completed', completedAt: DONE_AT }],
    ['idle', { status: 'idle' }],
  ] as const)('a thread %s shows its time and no glyph', (_, thread) => {
    renderRow(thread);
    expect(slot()).toHaveTextContent(/^2d$/);
    expect(slot().querySelector('svg')).toBeNull();
    expect(screen.queryByTestId('thread-unread-dot-t1')).toBeNull();
    expect(row()).not.toHaveAttribute('aria-describedby');
  });

  test('an unread thread shows a small dot in place of its time', () => {
    renderRow({ status: 'completed', completedAt: DONE_AT }, { read: false });
    const dot = within(slot()).getByTestId('thread-unread-dot-t1').firstElementChild;
    expect(dot).toHaveClass('size-1.5');
    // The time is only in the words for assistive technology.
    expect(screen.queryByText('2d')).toBeNull();
    expect(slot().querySelector('.sr-only')).toHaveTextContent('Unread · 2d');
  });

  test('a running thread shows its spinner in place of its time', () => {
    renderRow({ status: 'running' });
    expect(slot().querySelector('[data-slot="spinner"]')).not.toBeNull();
    expect(screen.queryByText('2d')).toBeNull();
  });

  test.each(['failed', 'interrupted', 'stopped', 'waiting'] as const)(
    'a %s thread shows its status, also once read',
    (status) => {
      renderRow({ status, completedAt: DONE_AT });
      expect(slot().querySelector('svg, [data-testid="thread-stopped-dot-t1"]')).not.toBeNull();
      expect(screen.queryByText('2d')).toBeNull();
    },
  );

  test('the status describes the row in words, with the time it hides', () => {
    renderRow({ status: 'failed', completedAt: DONE_AT });
    const description = document.getElementById(row().getAttribute('aria-describedby')!);
    expect(description).toHaveTextContent('· 2d');
    expect(description).toHaveClass('sr-only');
  });

  test.each([
    ['compact', { compact: 'without-project' as const }],
    ['full', { compact: undefined }],
  ])('the card of a %s row has the status and the time', async (_, props) => {
    renderRow({ status: 'failed', completedAt: DONE_AT }, props);
    fireEvent.mouseEnter(screen.getByTestId('thread-item-t1'));
    fireEvent.mouseMove(screen.getByTestId('thread-item-t1'));
    const status = await screen.findByTestId('thread-row-status-t1');
    expect(status).toHaveTextContent('· 2d');
    // The card's last line, after everything else it holds.
    expect(status.parentElement?.firstElementChild).toBe(
      screen.getByTestId('thread-row-details-t1'),
    );
    expect(status.parentElement?.lastElementChild).toBe(status);
  });

  test('the card of an unread row leaves out what its dot says', async () => {
    renderRow({ status: 'completed', completedAt: DONE_AT }, { read: false });
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    expect(await screen.findByTestId('thread-row-details-t1')).toBeInTheDocument();
    expect(screen.queryByTestId('thread-row-status-t1')).toBeNull();
  });

  test('regression: a row outside the sidebar opens no card', async () => {
    renderRow(
      { status: 'failed', completedAt: DONE_AT },
      { compact: undefined, hoverCard: undefined },
    );
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    // Longer than the card's opening delay.
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(screen.queryByTestId('thread-row-details-t1')).toBeNull();
    // Assistive technology still gets the status in words.
    expect(row()).toHaveAttribute('aria-describedby');
  });

  test('nothing sits before the title, and the slot keeps one width', () => {
    const { container, unmount } = renderRow({ status: 'running' });
    expect(container.querySelector('.group\\/thread')!.firstElementChild).toBe(row());
    expect(slot()).toHaveClass('min-w-10');
    unmount();
    renderRow({ status: 'idle' });
    expect(slot()).toHaveClass('min-w-10');
  });

  test('hover and keyboard focus put the actions in place of the status', () => {
    renderRow({ status: 'failed', completedAt: DONE_AT });
    // The test DOM has no stylesheet: the swap is checked by its classes.
    const rest = slot().parentElement!;
    const actions = rest.nextElementSibling!;
    expect(rest).toHaveClass(
      'group-hover/thread:opacity-0',
      'group-has-[:focus-visible]/thread:opacity-0',
    );
    expect(actions).toHaveClass(
      'group-hover/thread:opacity-100',
      'group-has-[:focus-visible]/thread:opacity-100',
    );
    for (const id of ['thread-pin-toggle-t1', 'thread-item-done-t1', 'thread-item-more-t1']) {
      expect(actions).toContainElement(screen.getByTestId(id));
    }
  });

  test.each([
    ['compact', 'without-project' as const],
    ['full', undefined],
  ])('regression: the held-message icon of a %s row is among its icons', async (_, compact) => {
    seedHeldThreadIds(['t1']);
    renderRow({ status: 'failed', completedAt: DONE_AT }, { compact });
    // Beside the commands and watchers, not in the slot the hover actions cover.
    const envelope = screen.getByTestId('thread-held-message-t1');
    expect(row()).toContainElement(envelope);
    expect(slot()).not.toContainElement(envelope);
    // The slot keeps the thread's own status.
    expect(slot().querySelector('svg')).not.toBeNull();
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    expect(await screen.findByTestId('thread-row-held-t1')).toBeInTheDocument();
  });

  test('a row without actions (mobile) shows the status in the same slot', () => {
    renderRow({ status: 'failed', completedAt: DONE_AT }, { hideActions: true });
    expect(slot().querySelector('svg')).not.toBeNull();
    expect(screen.queryByTestId('thread-item-more-t1')).toBeNull();
  });
});
